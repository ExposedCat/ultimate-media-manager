import type { I18n } from "@grammyjs/i18n";
import { GrammyError, HttpError } from "grammy";
import type { Collection, Db } from "mongodb";
import { DEFAULT_SETTINGS } from "../services/chat.ts";
import { downloadMatchedUrl } from "../services/url-download.ts";
import type { DownloadContext } from "../types/context.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";
import type { StashChats } from "./chats.ts";

const MAX_POSTS = 20;
const MAX_ACTIVE_SHARES = 5;

type PostState = "queued" | "sending" | "sent" | "failed" | "unknown";
type Post = { url: string; state: PostState };
type Share = { _id: string; chatId: number; posts: Post[]; expiresAt: Date };
type ShareRequest = { id: string; chatId: number; urls: string[] };

const shareId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const postUrl =
	/^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{1,20})$/;

export function parseShare(value: unknown): ShareRequest | null {
	if (!value || typeof value !== "object") return null;
	const { id, chatId, urls } = value as Partial<ShareRequest>;
	if (
		typeof id !== "string" ||
		!shareId.test(id) ||
		typeof chatId !== "number" ||
		!Number.isSafeInteger(chatId) ||
		chatId === 0 ||
		!Array.isArray(urls) ||
		urls.length === 0 ||
		urls.length > MAX_POSTS
	)
		return null;
	const posts = new Map<string, string>();
	for (const url of urls) {
		const match = typeof url === "string" && postUrl.exec(url);
		if (!match) return null;
		if (!posts.has(match[1])) posts.set(match[1], url);
	}
	return { id, chatId, urls: [...posts.values()] };
}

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
			if (!destination)
				return {
					status: 403,
					message: "You can no longer share to this chat.",
				};
			const share: Share = {
				_id: `${account.id}:${request.id}`,
				chatId: request.chatId,
				posts: request.urls.map((url) => ({ url, state: "queued" })),
				expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
			};
			await this.shares.insertOne(share);
			started = true;
			void this.deliver(account, share, destination)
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
		firstDestination: NonNullable<
			Awaited<ReturnType<StashChats["authorizedChat"]>>
		>,
	) {
		for (const [index, post] of share.posts.entries()) {
			post.state = "sending";
			await this.shares.updateOne(
				{ _id: share._id },
				{ $set: { posts: share.posts } },
			);
			let state: PostState = "failed";
			try {
				const destination =
					index === 0
						? firstDestination
						: await this.chats.authorizedChat(share.chatId, account);
				if (destination)
					state = await this.download(
						account,
						share.chatId,
						post.url,
						destination,
					);
			} catch (error) {
				console.error("[Stash] Could not process post", error);
			}
			post.state = state;
			await this.shares.updateOne(
				{ _id: share._id },
				{ $set: { posts: share.posts } },
			);
		}
	}

	private async download(
		account: StashAccount,
		chatId: number,
		url: string,
		destination: NonNullable<Awaited<ReturnType<StashChats["authorizedChat"]>>>,
	): Promise<PostState> {
		const api = this.bot.api;
		const record = destination.settings;
		const settings = { ...DEFAULT_SETTINGS, ...record.settings };
		let uncertain = false;
		const ctx: DownloadContext = {
			api,
			chat: destination.info,
			from: { id: account.id, first_name: account.name, is_bot: false },
			msg: undefined,
			guestMessage: undefined,
			i18n: this.i18n.createContext("en", {}),
			objects: {
				chat: "chatId" in record ? { ...record, settings } : null,
				user: "userId" in record ? { ...record, settings } : null,
				guestReceiverUser: null,
				guestSenderUser: null,
			},
			reply: (text, extra, signal) =>
				api.sendMessage(chatId, text, extra, signal),
			replyWithRichMessage: async (message, extra, signal) => {
				try {
					return await api.sendRichMessage(chatId, message, extra, signal);
				} catch (error) {
					uncertain ||=
						error instanceof HttpError ||
						(error instanceof GrammyError && error.error_code >= 500);
					throw error;
				}
			},
			answerGuestQuery: () =>
				Promise.reject(new Error("Stash shares have no guest query")),
		};
		const delivered = await downloadMatchedUrl(ctx, url);
		return delivered ? "sent" : uncertain ? "unknown" : "failed";
	}
}
