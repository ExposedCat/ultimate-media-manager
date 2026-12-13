import type { I18n } from "@grammyjs/i18n";
import { logs } from "@opentelemetry/api-logs";
import { type Collection, type Db, ObjectId } from "mongodb";
import { DEFAULT_SETTINGS } from "../services/chat.ts";
import type { Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";
import type { StashChats } from "./chats.ts";
import { type ShareRequest, shareId } from "./selection.ts";
import { UnconfirmedDelivery, sendSelection } from "./send.ts";

const MAX_ACTIVE_SHARES = 5;
const retention = () => new Date(Date.now() + 24 * 60 * 60_000);

type PostState = "queued" | "sending" | "sent" | "failed" | "unknown";
type Post = { url: string; state: PostState };
type Share = {
	_id: string;
	chatId: number;
	posts: Post[];
	expiresAt?: Date;
	account?: StashAccount;
	request?: ShareRequest;
	order?: ObjectId;
	state?: PostState;
	dismissed?: boolean;
	credited?: boolean;
};
type Receipt = { _id: string; accountId: number; chatId: number };

export class StashShares {
	private readonly shares: Collection<Share>;
	private readonly receipts: Collection<Receipt>;
	private readonly active = new Set<number>();
	private pumping = false;
	private wakeRequested = false;

	constructor(
		db: Db,
		private readonly chats: StashChats,
		private readonly bot: Bot,
		private readonly i18n: I18n,
		private readonly database?: Database,
	) {
		this.shares = db.collection("stashShares");
		this.receipts = db.collection("stashShareReceipts");
	}

	async init() {
		await this.shares.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
		await this.shares.createIndex({ state: 1, order: 1 });
		await this.shares.createIndex({ "account.id": 1, state: 1, order: 1 });
		await this.receipts.createIndex({ accountId: 1, chatId: 1 });
		// A send interrupted after handoff to Telegram is unsafe to replay.
		for await (const job of this.shares.find(
			{ state: "sending" },
			{ projection: { _id: 1 } },
		)) {
			const receipt = await this.receipts.findOne(
				{ _id: job._id },
				{ projection: { _id: 1 } },
			);
			await this.finish(job._id, receipt ? "sent" : "unknown");
		}
		// Previous releases persisted only the URLs and status, without a replayable request.
		for (const [from, to] of [
			["sending", "unknown"],
			["queued", "failed"],
		] as const) {
			await this.shares.updateMany(
				{ state: { $exists: false }, "posts.state": from },
				{ $set: { "posts.$[post].state": to } },
				{ arrayFilters: [{ "post.state": from }] },
			);
		}
		// Import surviving legacy sends and repair a crash between completion and recording usage.
		for await (const share of this.shares.find(
			{ "posts.state": "sent", credited: { $ne: true } },
			{ projection: { _id: 1, chatId: 1 } },
		)) {
			await this.recordUsage(share);
			await this.shares.updateOne(
				{ _id: share._id },
				{ $set: { credited: true } },
			);
		}
		this.wake();
	}

	private async recordUsage(share: Pick<Share, "_id" | "chatId">) {
		const accountId = Number(share._id.split(":", 1)[0]);
		await this.receipts.updateOne(
			{ _id: share._id },
			{ $setOnInsert: { accountId, chatId: share.chatId } },
			{ upsert: true },
		);
	}

	async rankedChats(account: StashAccount, refresh: boolean) {
		const [chats, counts] = await Promise.all([
			this.chats.list(account, refresh),
			this.receipts
				.aggregate<{ _id: number; count: number }>([
					{ $match: { accountId: account.id } },
					{ $group: { _id: "$chatId", count: { $sum: 1 } } },
				])
				.toArray(),
		]);
		const usage = new Map(counts.map(({ _id, count }) => [_id, count]));
		return [...chats].sort(
			(a, b) =>
				(usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) ||
				a.name.localeCompare(b.name) ||
				a.id - b.id,
		);
	}

	async get(account: StashAccount, id: string) {
		if (!shareId.test(id)) return null;
		return await this.shares.findOne(
			{ _id: `${account.id}:${id}` },
			{ projection: { posts: 1 } },
		);
	}

	async queue(account: StashAccount) {
		const owner = { "account.id": account.id };
		const [active, issue, latest] = await Promise.all([
			this.shares.countDocuments({
				...owner,
				state: { $in: ["queued", "sending"] },
			}),
			this.shares.findOne(
				{
					...owner,
					state: { $in: ["failed", "unknown"] },
					dismissed: { $ne: true },
				},
				{ sort: { order: 1 }, projection: { request: 1, state: 1 } },
			),
			this.shares.findOne(
				{ ...owner, state: "sent" },
				{ sort: { order: -1 }, projection: { _id: 1 } },
			),
		]);
		return {
			active,
			lastSent: latest?._id ?? null,
			issue: issue?.request
				? { input: issue.request, state: issue.state }
				: null,
		};
	}

	async dismiss(account: StashAccount, id: string) {
		if (!shareId.test(id)) return;
		await this.shares.updateOne(
			{ _id: `${account.id}:${id}`, state: { $in: ["failed", "unknown"] } },
			{ $set: { dismissed: true } },
		);
	}

	async start(account: StashAccount, request: ShareRequest) {
		const _id = `${account.id}:${request.id}`;
		const share: Share = {
			_id,
			chatId: request.chatId,
			account: { id: account.id, name: account.name },
			request,
			order: new ObjectId(),
			state: "queued",
			posts: request.posts.map(({ url }) => ({ url, state: "queued" })),
		};
		const { value, lastErrorObject } = await this.shares.findOneAndUpdate(
			{ _id },
			{ $setOnInsert: share },
			{ upsert: true, returnDocument: "after", projection: { posts: 1 } },
		);
		this.wake();
		return {
			posts: value?.posts ?? share.posts,
			status: lastErrorObject?.updatedExisting ? 200 : 202,
		};
	}

	private wake() {
		this.wakeRequested = true;
		if (!this.pumping) void this.pump();
	}

	private async pump() {
		this.pumping = true;
		try {
			do {
				this.wakeRequested = false;
				while (this.active.size < MAX_ACTIVE_SHARES) {
					const { value: share } = await this.shares.findOneAndUpdate(
						{ state: "queued", "account.id": { $nin: [...this.active] } },
						{ $set: { state: "sending", "posts.$[].state": "sending" } },
						{ sort: { order: 1 }, returnDocument: "after" },
					);
					if (!share) break;
					const { account, request } = share;
					if (!account || !request) {
						await this.finish(share._id, "failed");
						continue;
					}
					this.active.add(account.id);
					void this.deliver(share, account, request)
						.catch((error) =>
							console.error("[Stash] Could not record delivery", error),
						)
						.finally(() => {
							this.active.delete(account.id);
							this.wake();
						});
				}
			} while (this.wakeRequested);
		} catch (error) {
			console.error("[Stash] Could not read queue", error);
			setTimeout(() => this.wake(), 2000);
		} finally {
			this.pumping = false;
		}
	}

	private async deliver(
		share: Share,
		account: StashAccount,
		request: ShareRequest,
	) {
		let state: PostState;
		try {
			const destination = await this.chats.authorizedChat(
				request.chatId,
				account,
			);
			if (!destination) {
				this.chats.invalidate(account.id);
				throw new Error("Chat access revoked");
			}
			const record = destination.settings;
			const settings = { ...DEFAULT_SETTINGS, ...record.settings };
			const logger = logs.getLogger("grammyjs-opentelemetry");
			await sendSelection(
				{
					api: this.bot.api,
					me: this.bot.botInfo,
					chat: destination.info,
					guestMessage: undefined,
					db: this.database,
					from: {
						id: account.id,
						is_bot: false,
						first_name: account.name,
					},
					telemetry: {
						event(eventName, attributes) {
							logger.emit({ eventName, attributes });
						},
					} as NonNullable<Parameters<typeof sendSelection>[0]["telemetry"]>,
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
		// A storage retry must never repeat the Telegram call.
		for (;;) {
			try {
				if (state === "sent") await this.recordUsage(share);
				await this.finish(share._id, state);
				return;
			} catch (error) {
				console.error("[Stash] Could not persist delivery result", error);
				await new Promise((resolve) => setTimeout(resolve, 5000));
			}
		}
	}

	private async finish(id: string, state: "sent" | "failed" | "unknown") {
		await this.shares.updateOne(
			{ _id: id },
			{
				$set: {
					state,
					"posts.$[].state": state,
					expiresAt: retention(),
					...(state === "sent" && { credited: true }),
				},
				...(state === "sent" && { $unset: { request: "" } }),
			},
		);
	}
}
