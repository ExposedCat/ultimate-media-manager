import { Database as SqliteDatabase } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { Database } from "../types/database.ts";
import { APP_ENV } from "./env.ts";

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
CREATE INDEX IF NOT EXISTS idx_avatar_emojis_custom_emoji_id
	ON avatar_emojis (custom_emoji_id);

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
