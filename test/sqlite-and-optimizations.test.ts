import { expect, test } from "bun:test";
import {
	DEVELOPER_NOTICE_TTL_MS,
	openDatabase,
} from "../src/config/database.ts";
import {
	getOrCreateChat,
	getOrCreateUserSettings,
	getUserSettings,
	setChatSetting,
	setUserSetting,
} from "../src/services/chat.ts";
import { StashAuth } from "../src/stash/auth.ts";

test("chat and userSettings cache hits skip SQLite reads and write through on mutations", async () => {
	const db = openDatabase(":memory:");
	try {
		const created = await getOrCreateChat({
			db,
			chatId: -100,
			title: "Initial",
		});
		expect(created.title).toEqual("Initial");

		let dbOps = 0;
		const originalQuery = db.sqlite.query.bind(db.sqlite);
		db.sqlite.query = ((sql: string) => {
			dbOps++;
			return originalQuery(sql);
		}) as typeof db.sqlite.query;

		const cached = await getOrCreateChat({
			db,
			chatId: -100,
			title: "Initial",
		});
		expect(cached.title).toEqual("Initial");
		expect(dbOps).toEqual(0);

		const renamed = await getOrCreateChat({
			db,
			chatId: -100,
			title: "Renamed",
		});
		expect(renamed.title).toEqual("Renamed");

		await setChatSetting({ db, chatId: -100, key: "cleanup", value: false });
		const afterToggle = await getOrCreateChat({
			db,
			chatId: -100,
			title: "Renamed",
		});
		expect(afterToggle.settings.cleanup).toEqual(false);

		const row = originalQuery(
			"SELECT title, settings FROM chats WHERE chat_id = ?",
		).get(-100) as { title: string; settings: string };
		expect(row.title).toEqual("Renamed");
		expect(JSON.parse(row.settings).cleanup).toEqual(false);

		const missing = await getUserSettings({ db, userId: 77 });
		expect(missing).toEqual(null);
		const user = await getOrCreateUserSettings({ db, userId: 77 });
		expect(user.userId).toEqual(77);
		await setUserSetting({ db, userId: 77, key: "slideshowDelay", value: 4 });
		const updatedUser = await getUserSettings({ db, userId: 77 });
		expect(updatedUser?.settings.slideshowDelay).toEqual(4);
	} finally {
		db.close();
	}
});

test("openDatabase cleanupExpired purges expired notices, sessions, logins, and shares", () => {
	const db = openDatabase(":memory:");
	try {
		const now = 1_800_000_000_000;
		db.sqlite
			.query(
				"INSERT INTO developer_notices (id, chat_id, chat_type, mode, sent_at, clean_message) VALUES (?, 1, 'private', 'guest', ?, '{}')",
			)
			.run("old-notice", now - DEVELOPER_NOTICE_TTL_MS - 1);
		db.sqlite
			.query(
				"INSERT INTO developer_notices (id, chat_id, chat_type, mode, sent_at, clean_message) VALUES (?, 1, 'private', 'guest', ?, '{}')",
			)
			.run("fresh-notice", now - 1000);
		db.sqlite
			.query(
				"INSERT INTO stash_sessions (id, account, expires_at) VALUES (?, '{}', ?)",
			)
			.run("expired-session", now - 1);
		db.sqlite
			.query(
				"INSERT INTO stash_sessions (id, account, expires_at) VALUES (?, '{}', ?)",
			)
			.run("live-session", now + 60_000);
		db.sqlite
			.query(
				"INSERT INTO stash_logins (id, verifier, browser_key, expires_at) VALUES (?, 'v', 'k', ?)",
			)
			.run("expired-login", now - 1);
		db.sqlite
			.query(
				"INSERT INTO stash_shares (id, chat_id, posts, sort_order, state, expires_at) VALUES (?, -1, '[]', 1, 'sent', ?)",
			)
			.run("expired-share", now - 1);
		db.sqlite
			.query(
				"INSERT INTO stash_shares (id, chat_id, posts, sort_order, state, expires_at) VALUES (?, -1, '[]', 2, 'queued', NULL)",
			)
			.run("active-share");

		db.cleanupExpired(now);

		const count = (table: string) =>
			(
				db.sqlite
					.query<{ c: number }, []>(`SELECT COUNT(*) AS c FROM ${table}`)
					.get()?.c ?? -1
			);
		expect(count("developer_notices")).toEqual(1);
		expect(count("stash_sessions")).toEqual(1);
		expect(count("stash_logins")).toEqual(0);
		expect(count("stash_shares")).toEqual(1);
	} finally {
		db.close();
	}
});

test("StashAuth caches validated sessions and invalidates on logout", async () => {
	const db = openDatabase(":memory:");
	try {
		const auth = new StashAuth(db, "https://stash.example", "123", "secret");
		const token = "a".repeat(43);
		const digest = Buffer.from(
			new Uint8Array(
				await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
			),
		).toString("base64url");
		db.sqlite
			.query(
				"INSERT INTO stash_sessions (id, account, expires_at) VALUES (?, ?, ?)",
			)
			.run(
				digest,
				JSON.stringify({ id: 5, name: "Alice" }),
				Date.now() + 300_000,
			);

		let queries = 0;
		const originalQuery = db.sqlite.query.bind(db.sqlite);
		db.sqlite.query = ((sql: string) => {
			if (sql.includes("FROM stash_sessions")) queries++;
			return originalQuery(sql);
		}) as typeof db.sqlite.query;

		const bearerReq = new Request("https://stash.example/api/shares", {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(await auth.account(bearerReq, true)).toEqual({
			id: 5,
			name: "Alice",
		});
		expect(await auth.account(bearerReq, true)).toEqual({
			id: 5,
			name: "Alice",
		});
		expect(queries).toEqual(1);

		const cookieReq = new Request("https://stash.example/auth/logout", {
			headers: { Cookie: `__Host-ummr_session=${token}` },
		});
		await auth.logout(cookieReq);
		expect(await auth.account(bearerReq, true)).toEqual(null);
	} finally {
		db.close();
	}
});
