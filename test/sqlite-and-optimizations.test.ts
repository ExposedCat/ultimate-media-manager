import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
	DEVELOPER_NOTICE_TTL_MS,
	openDatabase,
} from "../src/config/database.ts";
import {
	DEFAULT_SETTINGS,
	getOrCreateChat,
	getOrCreateUserSettings,
	getUserSettings,
	setChatSetting,
	setUserSetting,
} from "../src/services/chat.ts";
import { downloadMediaForUrl } from "../src/services/download-media.ts";
import {
	deleteCachedMedia,
	getCachedMedia,
	normalizeMediaCacheUrl,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import { prepareDownloadedMp4 } from "../src/services/video-compress.ts";
import { StashAuth } from "../src/stash/auth.ts";
import { StashChats } from "../src/stash/chats.ts";
import type { Bot } from "../src/types/telegram.ts";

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

test("normalizeMediaCacheUrl strips tracking params while preserving content params", () => {
	expect(
		normalizeMediaCacheUrl(
			"https://www.instagram.com/reel/abc/?igsh=xyz123&utm_source=ig_web_copy_link",
		),
	).toEqual("https://www.instagram.com/reel/abc");
	expect(
		normalizeMediaCacheUrl(
			"https://www.instagram.com/p/abc/?img_index=2&igsh=xyz",
		),
	).toEqual("https://www.instagram.com/p/abc?img_index=2");
	expect(
		normalizeMediaCacheUrl("https://x.com/user/status/12345?s=46&t=abcdef"),
	).toEqual("https://x.com/user/status/12345");
	expect(
		normalizeMediaCacheUrl("https://www.youtube.com/watch?v=abc123&si=trackme&t=30"),
	).toEqual("https://www.youtube.com/watch?t=30&v=abc123");

	const base = "https://x.com/user/status/99999";
	try {
		setCachedMedia(`${base}?s=20&t=first`, { kind: "image", fileId: "f1" });
		expect(getCachedMedia(`${base}?s=46&t=second`)?.kind).toEqual("image");
	} finally {
		deleteCachedMedia(base);
	}
});

test("downloadMediaForUrl coalesces concurrent in-flight requests for the same URL", async () => {
	const originalFetch = globalThis.fetch;
	let syndicationCalls = 0;
	const gate = Promise.withResolvers<void>();
	globalThis.fetch = (async (input) => {
		const target = String(input);
		if (target.includes("cdn.syndication.twimg.com")) {
			syndicationCalls++;
			await gate.promise;
			return Response.json({
				id_str: "777",
				text: "Coalesced post",
			});
		}
		throw new Error(`Unexpected fetch ${target}`);
	}) as typeof fetch;

	try {
		const p1 = downloadMediaForUrl("https://x.com/test/status/777?s=20");
		const p2 = downloadMediaForUrl("https://x.com/test/status/777?s=46");
		gate.resolve();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(syndicationCalls).toEqual(1);
		expect(r1.metadata?.text).toEqual("Coalesced post");
		expect(r2.metadata?.text).toEqual("Coalesced post");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("StashChats caches global chat metadata and bot status across users during discovery", async () => {
	const db = openDatabase(":memory:");
	try {
		db.sqlite
			.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
			.run(-201, "Shared Group", JSON.stringify(DEFAULT_SETTINGS));
		let getChatCalls = 0;
		let botMemberCalls = 0;
		const bot = {
			botInfo: { id: 99 },
			api: {
				getChatMember: (_chat: number, user: number) => {
					if (user === 99) botMemberCalls++;
					return { status: "member" };
				},
				getChat: () => {
					getChatCalls++;
					return { type: "supergroup", title: "Shared Group" };
				},
			},
		} as unknown as Bot;
		const chats = new StashChats(db, bot, -999);
		expect((await chats.list({ id: 1, name: "A" })).length).toEqual(1);
		expect((await chats.list({ id: 2, name: "B" })).length).toEqual(1);
		expect(getChatCalls).toEqual(1);
		expect(botMemberCalls).toEqual(1);
	} finally {
		db.close();
	}
});

test("prepareDownloadedMp4 skips remux when bytes exceed skipRemuxAboveBytes", async () => {
	const generated = Bun.spawnSync(
		[
			"ffmpeg",
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=size=64x64:duration=1",
			"-c:v",
			"mpeg4",
			"-f",
			"mp4",
			"-movflags",
			"frag_keyframe+empty_moov",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	assert(generated.success);
	const raw = new Uint8Array(generated.stdout);
	const prepared = await prepareDownloadedMp4(raw, {
		skipRemuxAboveBytes: 1,
	});
	assert(prepared);
	expect(prepared.data).toBe(raw);
	expect(prepared.width).toEqual(64);
	expect(prepared.height).toEqual(64);
	expect(prepared.thumbnail.slice(0, 2)).toEqual(Uint8Array.of(0xff, 0xd8));
});
