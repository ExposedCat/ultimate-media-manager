import { Database as SqliteDatabase } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { Database } from "../types/database.ts";
import { APP_ENV } from "./env.ts";

export const DEVELOPER_NOTICE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS chats (
	chat_id INTEGER PRIMARY KEY,
	title TEXT NOT NULL,
	settings TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
	user_id INTEGER PRIMARY KEY,
	settings TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS developer_notice_counters (
	chat_id INTEGER PRIMARY KEY,
	day TEXT NOT NULL,
	media_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS developer_notices (
	id TEXT PRIMARY KEY,
	chat_id INTEGER NOT NULL,
	chat_type TEXT NOT NULL,
	mode TEXT NOT NULL,
	sent_at INTEGER NOT NULL,
	dismissed_at INTEGER,
	clean_message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_developer_notices_sent_at
	ON developer_notices (sent_at);

CREATE TABLE IF NOT EXISTS avatar_emojis (
	id TEXT PRIMARY KEY,
	custom_emoji_id TEXT NOT NULL,
	sticker_file_id TEXT NOT NULL,
	pack_name TEXT NOT NULL,
	last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_avatar_emojis_last_used_at
	ON avatar_emojis (last_used_at);
CREATE INDEX IF NOT EXISTS idx_avatar_emojis_pack_last_used
	ON avatar_emojis (pack_name, last_used_at);
CREATE INDEX IF NOT EXISTS idx_avatar_emojis_sticker_file_id
	ON avatar_emojis (sticker_file_id);

CREATE TABLE IF NOT EXISTS stash_sessions (
	id TEXT PRIMARY KEY,
	account TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stash_sessions_expires_at
	ON stash_sessions (expires_at);

CREATE TABLE IF NOT EXISTS stash_logins (
	id TEXT PRIMARY KEY,
	verifier TEXT NOT NULL,
	browser_key TEXT NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stash_logins_expires_at
	ON stash_logins (expires_at);

CREATE TABLE IF NOT EXISTS stash_shares (
	id TEXT PRIMARY KEY,
	chat_id INTEGER NOT NULL,
	account_id INTEGER,
	account TEXT,
	request TEXT,
	posts TEXT NOT NULL,
	sort_order INTEGER NOT NULL,
	state TEXT NOT NULL,
	dismissed INTEGER NOT NULL DEFAULT 0,
	credited INTEGER NOT NULL DEFAULT 0,
	expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_stash_shares_expires_at
	ON stash_shares (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stash_shares_state_order
	ON stash_shares (state, sort_order);
CREATE INDEX IF NOT EXISTS idx_stash_shares_account_state_order
	ON stash_shares (account_id, state, sort_order);

CREATE TABLE IF NOT EXISTS stash_share_receipts (
	id TEXT PRIMARY KEY,
	account_id INTEGER NOT NULL,
	chat_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stash_share_receipts_account_chat
	ON stash_share_receipts (account_id, chat_id);
`;

export function openDatabase(path: string, startCleanupTimer = path !== ":memory:"): Database {
	if (path !== ":memory:") {
		mkdirSync(dirname(path), { recursive: true });
	}
	const sqlite = new SqliteDatabase(path, { create: true });
	if (path !== ":memory:") {
		sqlite.run("PRAGMA journal_mode = WAL");
		sqlite.run("PRAGMA synchronous = NORMAL");
	}
	sqlite.run("PRAGMA busy_timeout = 5000");
	sqlite.run("PRAGMA temp_store = MEMORY");
	sqlite.exec(SCHEMA_SQL);

	const deleteExpiredNotices = sqlite.prepare(
		"DELETE FROM developer_notices WHERE sent_at <= ?",
	);
	const deleteExpiredSessions = sqlite.prepare(
		"DELETE FROM stash_sessions WHERE expires_at <= ?",
	);
	const deleteExpiredLogins = sqlite.prepare(
		"DELETE FROM stash_logins WHERE expires_at <= ?",
	);
	const deleteExpiredShares = sqlite.prepare(
		"DELETE FROM stash_shares WHERE expires_at IS NOT NULL AND expires_at <= ?",
	);

	const cleanupExpired = (nowMs = Date.now()) => {
		deleteExpiredNotices.run(nowMs - DEVELOPER_NOTICE_TTL_MS);
		deleteExpiredSessions.run(nowMs);
		deleteExpiredLogins.run(nowMs);
		deleteExpiredShares.run(nowMs);
	};

	cleanupExpired();

	let timer: ReturnType<typeof setInterval> | undefined;
	if (startCleanupTimer) {
		timer = setInterval(() => {
			try {
				cleanupExpired();
			} catch (error) {
				console.warn("[Database] Failed to prune expired rows", { error });
			}
		}, CLEANUP_INTERVAL_MS);
		timer.unref();
	}

	return {
		sqlite,
		cleanupExpired,
		close() {
			if (timer) {
				clearInterval(timer);
				timer = undefined;
			}
			sqlite.close();
		},
	};
}

export function connectToDb() {
	const database = openDatabase(APP_ENV.SQLITE_PATH);
	return { database };
}
