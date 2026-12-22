import type { I18n } from "@grammyjs/i18n";
import { logs } from "@opentelemetry/api-logs";
import { DEFAULT_SETTINGS } from "../services/chat.ts";
import type { Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";
import type { StashChats } from "./chats.ts";
import { type ShareRequest, shareId } from "./selection.ts";
import { UnconfirmedDelivery, sendSelection } from "./send.ts";

const MAX_ACTIVE_SHARES = 5;
const retentionMs = () => Date.now() + 24 * 60 * 60_000;

type PostState = "queued" | "sending" | "sent" | "failed" | "unknown";
type Post = { url: string; state: PostState };
type Share = {
	_id: string;
	chatId: number;
	posts: Post[];
	account?: StashAccount;
	request?: ShareRequest;
	state: PostState;
};

type ShareRow = {
	id: string;
	chat_id: number;
	account: string | null;
	request: string | null;
	posts: string;
	state: PostState;
};

export class StashShares {
	private readonly active = new Set<number>();
	private pumping = false;
	private wakeRequested = false;
	private lastSortOrder = 0;

	constructor(
		private readonly db: Database,
		private readonly chats: StashChats,
		private readonly bot: Bot,
		private readonly i18n: I18n,
	) {}

	private nextSortOrder(): number {
		const now = Date.now() * 1000;
		this.lastSortOrder = Math.max(now, this.lastSortOrder + 1);
		return this.lastSortOrder;
	}

	async init() {
		const maxRow = this.db.sqlite
			.query<{ max_order: number | null }, []>(
				"SELECT MAX(sort_order) AS max_order FROM stash_shares",
			)
			.get();
		this.lastSortOrder = maxRow?.max_order ?? 0;

		// A send interrupted after handoff to Telegram is unsafe to replay.
		const interrupted = this.db.sqlite
			.query<{ id: string }, []>(
				"SELECT id FROM stash_shares WHERE state = 'sending'",
			)
			.all();
		for (const job of interrupted) {
			const receipt = this.db.sqlite
				.query<{ id: string }, [string]>(
					"SELECT id FROM stash_share_receipts WHERE id = ?",
				)
				.get(job.id);
			this.finish(job.id, receipt ? "sent" : "unknown");
		}

		// Repair a crash between completion and recording usage.
		const uncredited = this.db.sqlite
			.query<{ id: string; chat_id: number }, []>(
				"SELECT id, chat_id FROM stash_shares WHERE state = 'sent' AND credited = 0",
			)
			.all();
		for (const share of uncredited) {
			this.recordUsage({ _id: share.id, chatId: share.chat_id });
			this.db.sqlite
				.query("UPDATE stash_shares SET credited = 1 WHERE id = ?")
				.run(share.id);
		}
		this.wake();
	}

	private recordUsage(share: Pick<Share, "_id" | "chatId">) {
		const accountId = Number(share._id.split(":", 1)[0]);
		this.db.sqlite
			.query(
				"INSERT OR IGNORE INTO stash_share_receipts (id, account_id, chat_id) VALUES (?, ?, ?)",
			)
			.run(share._id, accountId, share.chatId);
	}

	async rankedChats(account: StashAccount, refresh: boolean) {
		const counts = this.db.sqlite
			.query<{ chat_id: number; count: number }, [number]>(
				`SELECT chat_id, COUNT(*) AS count
				 FROM stash_share_receipts
				 WHERE account_id = ?
				 GROUP BY chat_id`,
			)
			.all(account.id);
		const chats = await this.chats.list(account, refresh);
		const usage = new Map(counts.map(({ chat_id, count }) => [chat_id, count]));
		return [...chats].sort(
			(a, b) =>
				(usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) ||
				a.name.localeCompare(b.name) ||
				a.id - b.id,
		);
	}

	async get(account: StashAccount, id: string) {
		if (!shareId.test(id)) return null;
		const row = this.db.sqlite
			.query<{ posts: string }, [string]>(
				"SELECT posts FROM stash_shares WHERE id = ?",
			)
			.get(`${account.id}:${id}`);
		return row ? { posts: JSON.parse(row.posts) as Post[] } : null;
	}

	async queue(account: StashAccount) {
		const activeRow = this.db.sqlite
			.query<{ count: number }, [number]>(
				`SELECT COUNT(*) AS count
				 FROM stash_shares
				 WHERE account_id = ? AND state IN ('queued', 'sending')`,
			)
			.get(account.id);
		const issueRow = this.db.sqlite
			.query<{ request: string | null; state: PostState }, [number]>(
				`SELECT request, state
				 FROM stash_shares
				 WHERE account_id = ? AND state IN ('failed', 'unknown') AND dismissed = 0
				 ORDER BY sort_order ASC
				 LIMIT 1`,
			)
			.get(account.id);
		const latestRow = this.db.sqlite
			.query<{ id: string }, [number]>(
				`SELECT id
				 FROM stash_shares
				 WHERE account_id = ? AND state = 'sent'
				 ORDER BY sort_order DESC
				 LIMIT 1`,
			)
			.get(account.id);
		return {
			active: activeRow?.count ?? 0,
			lastSent: latestRow?.id ?? null,
			issue: issueRow?.request
				? {
						input: JSON.parse(issueRow.request) as ShareRequest,
						state: issueRow.state,
					}
				: null,
		};
	}

	async dismiss(account: StashAccount, id: string) {
		if (!shareId.test(id)) return;
		this.db.sqlite
			.query(
				`UPDATE stash_shares
				 SET dismissed = 1
				 WHERE id = ? AND state IN ('failed', 'unknown')`,
			)
			.run(`${account.id}:${id}`);
	}

	async start(account: StashAccount, request: ShareRequest) {
		const id = `${account.id}:${request.id}`;
		const posts: Post[] = request.posts.map(({ url }) => ({
			url,
			state: "queued",
		}));
		const inserted = this.db.sqlite
			.query(
				`INSERT OR IGNORE INTO stash_shares
				 (id, chat_id, account_id, account, request, posts, sort_order, state, dismissed, credited, expires_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, 0, NULL)`,
			)
			.run(
				id,
				request.chatId,
				account.id,
				JSON.stringify({ id: account.id, name: account.name }),
				JSON.stringify(request),
				JSON.stringify(posts),
				this.nextSortOrder(),
			);
		const row = this.db.sqlite
			.query<{ posts: string }, [string]>(
				"SELECT posts FROM stash_shares WHERE id = ?",
			)
			.get(id);
		this.wake();
		return {
			posts: row ? (JSON.parse(row.posts) as Post[]) : posts,
			status: inserted.changes > 0 ? 202 : 200,
		};
	}

	private wake() {
		this.wakeRequested = true;
		if (!this.pumping) void this.pump();
	}

	private claimNextShare(): Share | null {
		return this.db.sqlite.transaction(() => {
			const activeIds = [...this.active];
			let row: ShareRow | null;
			if (activeIds.length > 0) {
				const placeholders = activeIds.map(() => "?").join(", ");
				row = this.db.sqlite
					.query<ShareRow, number[]>(
						`SELECT id, chat_id, account, request, posts, state
						 FROM stash_shares
						 WHERE state = 'queued' AND (account_id IS NULL OR account_id NOT IN (${placeholders}))
						 ORDER BY sort_order ASC
						 LIMIT 1`,
					)
					.get(...activeIds);
			} else {
				row = this.db.sqlite
					.query<ShareRow, []>(
						`SELECT id, chat_id, account, request, posts, state
						 FROM stash_shares
						 WHERE state = 'queued'
						 ORDER BY sort_order ASC
						 LIMIT 1`,
					)
					.get();
			}
			if (!row) return null;
			const posts = (JSON.parse(row.posts) as Post[]).map((post) => ({
				...post,
				state: "sending" as const,
			}));
			this.db.sqlite
				.query(
					"UPDATE stash_shares SET state = 'sending', posts = ? WHERE id = ?",
				)
				.run(JSON.stringify(posts), row.id);
			return {
				_id: row.id,
				chatId: row.chat_id,
				posts,
				account: row.account
					? (JSON.parse(row.account) as StashAccount)
					: undefined,
				request: row.request
					? (JSON.parse(row.request) as ShareRequest)
					: undefined,
				state: "sending" as const,
			};
		})();
	}

	private async pump() {
		this.pumping = true;
		try {
			do {
				this.wakeRequested = false;
				while (this.active.size < MAX_ACTIVE_SHARES) {
					const share = this.claimNextShare();
					if (!share) break;
					const { account, request } = share;
					if (!account || !request) {
						this.finish(share._id, "failed");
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
					db: this.db,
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
				this.db.sqlite.transaction(() => {
					if (state === "sent") this.recordUsage(share);
					this.finish(share._id, state);
				})();
				return;
			} catch (error) {
				console.error("[Stash] Could not persist delivery result", error);
				await new Promise((resolve) => setTimeout(resolve, 5000));
			}
		}
	}

	private finish(id: string, state: "sent" | "failed" | "unknown") {
		const row = this.db.sqlite
			.query<{ posts: string }, [string]>(
				"SELECT posts FROM stash_shares WHERE id = ?",
			)
			.get(id);
		if (!row) return;
		const posts = (JSON.parse(row.posts) as Post[]).map((post) => ({
			...post,
			state,
		}));
		this.db.sqlite
			.query(
				`UPDATE stash_shares
				 SET state = ?,
				     posts = ?,
				     expires_at = ?,
				     credited = CASE WHEN ? = 'sent' THEN 1 ELSE credited END,
				     request = CASE WHEN ? = 'sent' THEN NULL ELSE request END
				 WHERE id = ?`,
			)
			.run(state, JSON.stringify(posts), retentionMs(), state, state, id);
	}
}
