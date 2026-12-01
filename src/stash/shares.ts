import type { I18n } from "@grammyjs/i18n";
import type { Collection, Db } from "mongodb";
import { DEFAULT_SETTINGS } from "../services/chat.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";
import type { StashChats } from "./chats.ts";
import { UnconfirmedDelivery, sendSelection } from "./send.ts";

import { type ShareRequest, shareId } from "./selection.ts";

const MAX_ACTIVE_SHARES = 5;

type PostState = "queued" | "sending" | "sent" | "failed" | "unknown";
type Post = { url: string; state: PostState };
type Share = { _id: string; chatId: number; posts: Post[]; expiresAt: Date };
export class StashShares {
	private readonly shares: Collection<Share>;
	private readonly active = new Set<number>();

	constructor(
		db: Db,
		private readonly chats: StashChats,
		private readonly bot: Bot,
		private readonly i18n: I18n,
	) {
		this.shares = db.collection("stashShares");
	}

	async init() {
		await this.shares.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
		// After a restart a post in flight may already have reached Telegram.
		await this.shares.updateMany(
			{ "posts.state": { $in: ["queued", "sending"] } },
			[
				{
					$set: {
						posts: {
							$map: {
								input: "$posts",
								as: "post",
								in: {
									$mergeObjects: [
										"$$post",
										{
											state: {
												$cond: [
													{ $eq: ["$$post.state", "sending"] },
													"unknown",
													{
														$cond: [
															{ $eq: ["$$post.state", "queued"] },
															"failed",
															"$$post.state",
														],
													},
												],
											},
										},
									],
								},
							},
						},
					},
				},
			],
		);
	}

	async get(account: StashAccount, id: string) {
		if (!shareId.test(id)) return null;
		return await this.shares.findOne({ _id: `${account.id}:${id}` });
	}

	async start(account: StashAccount, request: ShareRequest) {
		const existing = await this.get(account, request.id);
		if (existing) return { posts: existing.posts, status: 200 };
		if (this.active.has(account.id) || this.active.size >= MAX_ACTIVE_SHARES) {
			return {
				status: 429,
				message: "Another share is in progress. Try again shortly.",
			};
		}
		this.active.add(account.id);
		let started = false;
		try {
			const destination = await this.chats.authorizedChat(
				request.chatId,
				account,
			);
			if (!destination) {
				this.chats.invalidate(account.id);
				return {
					status: 403,
					message: "You can no longer share to this chat.",
				};
			}
			const share: Share = {
				_id: `${account.id}:${request.id}`,
				chatId: request.chatId,
				posts: request.posts.map(({ url }) => ({ url, state: "queued" })),
				expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
			};
			await this.shares.insertOne(share);
			started = true;
			void this.deliver(account, share, request, destination)
				.catch((error) => console.error("[Stash] Share worker failed", error))
				.finally(() => this.active.delete(account.id));
			return { posts: share.posts, status: 202 };
		} finally {
			if (!started) this.active.delete(account.id);
		}
	}

	private async deliver(
		account: StashAccount,
		share: Share,
		request: ShareRequest,
		destination: NonNullable<Awaited<ReturnType<StashChats["authorizedChat"]>>>,
	) {
		const setState = (state: PostState) =>
			this.shares.updateOne(
				{ _id: share._id },
				{ $set: { "posts.$[].state": state } },
			);
		await setState("sending");
		let state: PostState;
		try {
			const record = destination.settings;
			const settings = { ...DEFAULT_SETTINGS, ...record.settings };
			await sendSelection(
				{
					api: this.bot.api,
					chat: destination.info,
					guestMessage: undefined,
					objects: {
						chat: "chatId" in record ? { ...record, settings } : null,
						user: "userId" in record ? { ...record, settings } : null,
						guestReceiverUser: null,
						guestSenderUser: null,
					},
					i18n: this.i18n.createContext("en", {}),
				},
				account,
				request,
			);

			state = "sent";
		} catch (error) {
			state = error instanceof UnconfirmedDelivery ? "unknown" : "failed";
			console.error("[Stash] Could not send selection", error);
		}
		await setState(state);
	}
}
