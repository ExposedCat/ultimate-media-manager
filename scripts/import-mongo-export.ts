import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../src/config/database.ts";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/services/chat.ts";

function parseEpochMs(value: unknown): number | null {
	if (value === null || value === undefined) return null;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const ms = Date.parse(value);
		return Number.isFinite(ms) ? ms : null;
	}
	if (typeof value === "object" && "$date" in value) {
		return parseEpochMs((value as { $date: unknown }).$date);
	}
	return null;
}

function parseId(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "object" && value !== null && "$oid" in value) {
		return String((value as { $oid: unknown }).$oid);
	}
	return String(value);
}

function parseObjectIdOrder(value: unknown, fallback: number): number {
	const hex = parseId(value);
	if (/^[a-f0-9]{24}$/i.test(hex)) {
		const seconds = Number.parseInt(hex.slice(0, 8), 16);
		const counter = Number.parseInt(hex.slice(18, 24), 16) % 1000;
		return seconds * 1_000_000 + counter;
	}
	return fallback;
}

function readCollection<T>(dir: string, name: string): T[] {
	const raw = readFileSync(join(dir, `${name}.json`), "utf8").trim();
	if (!raw) return [];
	return JSON.parse(raw) as T[];
}

const [exportDir, sqlitePath] = Bun.argv.slice(2);
if (!exportDir || !sqlitePath) {
	console.error(
		"Usage: bun run scripts/import-mongo-export.ts <export-dir> <sqlite-path>",
	);
	process.exit(1);
}

const defaultJson = JSON.stringify(DEFAULT_SETTINGS);
const db = openDatabase(sqlitePath, false);

try {
	const chats = readCollection<{
		_id: unknown;
		chatId: number;
		title?: string;
		settings?: Record<string, unknown>;
	}>(exportDir, "chat");
	const userSettings = readCollection<{
		_id: unknown;
		userId: number;
		settings?: Record<string, unknown>;
	}>(exportDir, "userSettings");
	const noticeCounters = readCollection<{
		chatId: number;
		day?: string;
		mediaCount: number;
	}>(exportDir, "developerNoticeCounter");
	const notices = readCollection<{
		_id: unknown;
		chatId: number;
		chatType: string;
		mode: string;
		sentAt: unknown;
		dismissedAt?: unknown;
		cleanMessage: unknown;
	}>(exportDir, "developerNotice");
	const avatars = readCollection<{
		_id: unknown;
		customEmojiId: string;
		stickerFileId: string;
		packName: string;
		lastUsedAt: unknown;
	}>(exportDir, "avatarEmoji");
	const sessions = readCollection<{
		_id: unknown;
		account: unknown;
		expiresAt: unknown;
	}>(exportDir, "stashSessions");
	const logins = readCollection<{
		_id: unknown;
		verifier: string;
		browserKey: string;
		expiresAt: unknown;
	}>(exportDir, "stashLogins");
	const shares = readCollection<{
		_id: unknown;
		chatId: number;
		account?: { id: number; name: string };
		request?: unknown;
		posts?: unknown[];
		order?: unknown;
		state?: string;
		dismissed?: boolean;
		credited?: boolean;
		expiresAt?: unknown;
	}>(exportDir, "stashShares");
	const receipts = readCollection<{
		_id: unknown;
		accountId: number;
		chatId: number;
	}>(exportDir, "stashShareReceipts");

	const dedupedChats = new Map<
		number,
		{ title: string; settingsJson: string; customized: boolean; order: number }
	>();
	for (const [index, doc] of chats.entries()) {
		const settingsJson = JSON.stringify(mergeSettings(doc.settings));
		const customized = settingsJson !== defaultJson;
		const order = parseObjectIdOrder(doc._id, index);
		const prev = dedupedChats.get(doc.chatId);
		if (
			!prev ||
			(customized && !prev.customized) ||
			(customized === prev.customized && order >= prev.order)
		) {
			dedupedChats.set(doc.chatId, {
				title: doc.title ?? "",
				settingsJson,
				customized,
				order,
			});
		}
	}

	const dedupedUsers = new Map<
		number,
		{ settingsJson: string; customized: boolean; order: number }
	>();
	for (const [index, doc] of userSettings.entries()) {
		const settingsJson = JSON.stringify(mergeSettings(doc.settings));
		const customized = settingsJson !== defaultJson;
		const order = parseObjectIdOrder(doc._id, index);
		const prev = dedupedUsers.get(doc.userId);
		if (
			!prev ||
			(customized && !prev.customized) ||
			(customized === prev.customized && order >= prev.order)
		) {
			dedupedUsers.set(doc.userId, { settingsJson, customized, order });
		}
	}

	const insertChat = db.sqlite.prepare(
		"INSERT OR REPLACE INTO chats (chat_id, title, settings) VALUES (?, ?, ?)",
	);
	const insertUser = db.sqlite.prepare(
		"INSERT OR REPLACE INTO user_settings (user_id, settings) VALUES (?, ?)",
	);
	const insertCounter = db.sqlite.prepare(
		"INSERT OR REPLACE INTO developer_notice_counters (chat_id, day, media_count) VALUES (?, ?, ?)",
	);
	const insertNotice = db.sqlite.prepare(
		`INSERT OR REPLACE INTO developer_notices
		 (id, chat_id, chat_type, mode, sent_at, dismissed_at, clean_message)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	);
	const insertAvatar = db.sqlite.prepare(
		`INSERT OR REPLACE INTO avatar_emojis
		 (id, custom_emoji_id, sticker_file_id, pack_name, last_used_at)
		 VALUES (?, ?, ?, ?, ?)`,
	);
	const insertSession = db.sqlite.prepare(
		"INSERT OR REPLACE INTO stash_sessions (id, account, expires_at) VALUES (?, ?, ?)",
	);
	const insertLogin = db.sqlite.prepare(
		"INSERT OR REPLACE INTO stash_logins (id, verifier, browser_key, expires_at) VALUES (?, ?, ?, ?)",
	);
	const insertShare = db.sqlite.prepare(
		`INSERT OR REPLACE INTO stash_shares
		 (id, chat_id, account_id, account, request, posts, sort_order, state, dismissed, credited, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const insertReceipt = db.sqlite.prepare(
		"INSERT OR REPLACE INTO stash_share_receipts (id, account_id, chat_id) VALUES (?, ?, ?)",
	);

	db.sqlite.transaction(() => {
		for (const [chatId, entry] of dedupedChats) {
			insertChat.run(chatId, entry.title, entry.settingsJson);
		}
		for (const [userId, entry] of dedupedUsers) {
			insertUser.run(userId, entry.settingsJson);
		}
		for (const doc of noticeCounters) {
			insertCounter.run(doc.chatId, doc.day ?? "", doc.mediaCount);
		}
		for (const doc of notices) {
			const sentAt = parseEpochMs(doc.sentAt);
			if (sentAt === null) continue;
			insertNotice.run(
				parseId(doc._id),
				doc.chatId,
				doc.chatType,
				doc.mode,
				sentAt,
				parseEpochMs(doc.dismissedAt),
				JSON.stringify(doc.cleanMessage),
			);
		}
		for (const doc of avatars) {
			insertAvatar.run(
				parseId(doc._id),
				doc.customEmojiId,
				doc.stickerFileId,
				doc.packName,
				parseEpochMs(doc.lastUsedAt) ?? Date.now(),
			);
		}
		for (const doc of sessions) {
			const expiresAt = parseEpochMs(doc.expiresAt);
			if (expiresAt === null) continue;
			insertSession.run(parseId(doc._id), JSON.stringify(doc.account), expiresAt);
		}
		for (const doc of logins) {
			const expiresAt = parseEpochMs(doc.expiresAt);
			if (expiresAt === null) continue;
			insertLogin.run(parseId(doc._id), doc.verifier, doc.browserKey, expiresAt);
		}
		for (const [index, doc] of shares.entries()) {
			const id = parseId(doc._id);
			const parsedAccountId = doc.account?.id ?? Number(id.split(":", 1)[0]);
			const accountId = Number.isSafeInteger(parsedAccountId)
				? parsedAccountId
				: null;
			insertShare.run(
				id,
				doc.chatId,
				accountId,
				doc.account ? JSON.stringify(doc.account) : null,
				doc.request ? JSON.stringify(doc.request) : null,
				JSON.stringify(doc.posts ?? []),
				parseObjectIdOrder(doc.order ?? doc._id, index + 1),
				doc.state ?? "sent",
				doc.dismissed ? 1 : 0,
				doc.credited ? 1 : 0,
				parseEpochMs(doc.expiresAt),
			);
		}
		for (const doc of receipts) {
			insertReceipt.run(parseId(doc._id), doc.accountId, doc.chatId);
		}
	})();

	const integrity = db.sqlite
		.query<{ integrity_check: string }, []>("PRAGMA integrity_check")
		.get()?.integrity_check;
	if (integrity !== "ok") {
		throw new Error(`SQLite integrity check failed: ${integrity}`);
	}

	const summary = {
		chats: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM chats").get()?.c,
		user_settings: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM user_settings").get()?.c,
		developer_notice_counters: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM developer_notice_counters").get()?.c,
		developer_notices: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM developer_notices").get()?.c,
		avatar_emojis: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM avatar_emojis").get()?.c,
		stash_sessions: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM stash_sessions").get()?.c,
		stash_logins: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM stash_logins").get()?.c,
		stash_shares: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM stash_shares").get()?.c,
		stash_share_receipts: db.sqlite.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM stash_share_receipts").get()?.c,
		integrity,
	};
	console.log(JSON.stringify(summary, null, 2));
} finally {
	db.close();
}
