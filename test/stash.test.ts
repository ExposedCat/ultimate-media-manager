import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/config/database.ts";
import { DEFAULT_SETTINGS } from "../src/services/chat.ts";
import { StashChats } from "../src/stash/chats.ts";
import { parseShare, stashSourceType } from "../src/stash/selection.ts";
import { platformPost } from "../extension/lib/platform-urls.ts";
import type { Bot } from "../src/types/telegram.ts";

const request = { id: crypto.randomUUID(), chatId: -101 };
const account = { id: 1, name: "Scout" };
const first = "https://x.com/one/status/11";
const quote = "https://x.com/two/status/12";

test("Stash validates attachments and preserves selection order from current and previous extensions", () => {
	const photo = "https://pbs.twimg.com/media/photo?format=jpg&name=small";
	const share = parseShare({
		...request,
		posts: [
			{ url: first, text: "First <post>\nwith emoji 🙂", media: [photo] },
			{ url: quote, author: "A & B", quote: true, text: "Quote" },
			{ url: "https://x.com/i/web/status/11", text: "duplicate" },
		],
	});
	assert(share);
	expect(share.posts.map((p) => p.url)).toEqual([first, quote]);
	expect(share.posts[0].media).toEqual([photo]);
	expect(parseShare({ ...request, urls: [quote, first] })?.posts.map((p) => p.url)).toEqual([quote, first]);
	for (const src of [
		"blob:https://x.com/123",
		"https://pbs.twimg.com.example/media/photo",
		"https://example.com/image.jpg",
	]) {
		expect(parseShare({ ...request, posts: [{ url: first, media: [src] }] })).toEqual(null);
	}

	const shortsShare = parseShare({
		...request,
		posts: [
			{ url: "https://youtube.com/shorts/dQw4w9WgXcQ/" },
			{ url: "https://m.youtube.com/shorts/dQw4w9WgXcQ" },
			{ url: "https://www.youtube.com/shorts/abcDEF_12-3", hasVideo: true },
		],
	});
	assert(shortsShare);
	expect(shortsShare.posts).toEqual([
		{
			url: "https://www.youtube.com/shorts/dQw4w9WgXcQ",
			hasVideo: true,
			media: [],
		},
		{
			url: "https://www.youtube.com/shorts/abcDEF_12-3",
			hasVideo: true,
			media: [],
		},
	]);
	expect(
		parseShare({
			...request,
			posts: [
				{
					url: "https://www.youtube.com/shorts/dQw4w9WgXcQ",
					media: ["https://pbs.twimg.com/media/photo.jpg"],
				},
			],
		}),
	).toEqual(null);
	expect(
		parseShare({
			...request,
			posts: [{ url: "https://example.com/not-a-supported-platform" }],
		}),
	).toEqual(null);

	const multiPlatform = parseShare({
		...request,
		posts: [
			{ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42" },
			{ url: "https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=abc" },
			{ url: "https://www.instagram.com/reel/DZ0ixNxtvYq/" },
			{ url: "https://www.tiktok.com/@user/video/7644800250938510606" },
			{ url: "https://www.reddit.com/r/pics/comments/1xchebs/title/" },
			{ url: "https://bsky.app/profile/bsky.app/post/3n4xmoj7k2c26" },
			{ url: "https://clips.twitch.tv/ObliviousObservantDunlinRalpherZ" },
			{ url: "https://vimeo.com/22439234" },
			{ url: "https://coub.com/view/aez9a0umz3" },
			{ url: "https://streamable.com/moo" },
			{ url: "https://www.redgifs.com/watch/coolclip" },
			{ url: "https://imgur.com/gallery/Ui84tSw" },
			{ url: "https://soundcloud.com/forss/flickermood" },
			{ url: "https://open.spotify.com/track/1MNoaPv7HGoYbZfeAbzPVZ" },
		],
	});
	assert(multiPlatform);
	expect(multiPlatform.posts).toHaveLength(14);
	expect(multiPlatform.posts[0].url).toEqual("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
	expect(multiPlatform.posts[1].url).toEqual("https://music.youtube.com/watch?v=dQw4w9WgXcQ");
	expect(stashSourceType(multiPlatform.posts[0].url)).toEqual("youtubeVideo");
	expect(stashSourceType(multiPlatform.posts[1].url)).toEqual("youtubeMusic");
	expect(stashSourceType(multiPlatform.posts[5].url)).toEqual("bluesky");
	expect(stashSourceType(multiPlatform.posts[6].url)).toEqual("twitch");
	expect(platformPost("https://bsky.app/profile/bsky.app/post/3n4xmoj7k2c26")?.id).toEqual("bsky:bsky.app:3n4xmoj7k2c26");
	expect(platformPost("https://www.reddit.com/r/pics/comments/1xchebs/title/")?.id).toEqual("rd:1xchebs");
	expect(platformPost("https://www.instagram.com/reel/DZ0ixNxtvYq/")?.id).toEqual("ig:DZ0ixNxtvYq");
	expect(platformPost("https://vimeo.com/22439234")?.id).toEqual("vm:22439234");

	// Client-stashed DOM comments validation, merging, and SSRF protection on authorAvatar
	const withComments = parseShare({
		...request,
		posts: [
			{
				url: "https://www.instagram.com/reel/DZ0ixNxtvYq/",
				comments: [
					{
						text: "  Hilarious!  ",
						authorHandle: "@alice",
						authorAvatar: "https://scontent.cdninstagram.com/avatar.jpg",
						likeCount: 1200,
					},
				],
			},
			{
				url: "https://www.instagram.com/reel/DZ0ixNxtvYq/",
				comments: [{ text: "Second comment", authorName: "Bob" }],
			},
		],
	});
	assert(withComments);
	expect(withComments.posts).toHaveLength(1);
	expect(withComments.posts[0].comments).toEqual([
		{
			text: "Hilarious!",
			authorHandle: "alice",
			authorAvatar: "https://scontent.cdninstagram.com/avatar.jpg",
			likeCount: 1200,
		},
		{ text: "Second comment", authorName: "Bob" },
	]);
	for (const badAvatar of [
		"http://cdn.example.com/a.jpg",
		"https://127.0.0.1/a.jpg",
		"https://localhost/a.jpg",
	]) {
		expect(
			parseShare({
				...request,
				posts: [
					{
						url: "https://www.instagram.com/reel/DZ0ixNxtvYq/",
						comments: [{ text: "hi", authorAvatar: badAvatar }],
					},
				],
			}),
		).toEqual(null);
	}
});

test("Stash coalesces chat discovery per account and checks current access on send", async () => {
	let scans = 0;
	let allowed = true;
	const db = openDatabase(":memory:");
	try {
		db.sqlite
			.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
			.run(-101, "Test chat", JSON.stringify(DEFAULT_SETTINGS));
		const originalQuery = db.sqlite.query.bind(db.sqlite);
		db.sqlite.query = ((sql: string) => {
			if (sql.includes("FROM chats WHERE chat_id < 0")) scans++;
			return originalQuery(sql);
		}) as typeof db.sqlite.query;
		const bot = {
			botInfo: { id: 99 },
			api: {
				getChatMember: (_chat: number, user: number) => ({
					status:
						(user === account.id && allowed) || user === 99 ? "member" : "left",
				}),
				getChat: () => ({ type: "supergroup", title: "Test chat" }),
			},
		} as unknown as Bot;
		const chats = new StashChats(db, bot, -999);
		const [a, b] = await Promise.all([chats.list(account), chats.list(account)]);
		expect(a).toEqual(b);
		expect(a.map((chat) => chat.id)).toEqual([-101]);
		await chats.list(account);
		expect(scans).toEqual(1);
		const realNow = Date.now;
		Date.now = () => realNow() + 24 * 60 * 60 * 1000;
		try {
			await chats.list(account);
			expect(scans).toEqual(1);
		} finally {
			Date.now = realNow;
		}
		expect(await chats.list({ id: 2, name: "Other" })).toEqual([]);
		allowed = false;
		expect(await chats.authorizedChat(-101, account)).toEqual(null);
		chats.invalidate(account.id);
		expect(await chats.list(account)).toEqual([]);
		expect(scans).toEqual(3);
		allowed = true;
		expect((await chats.list(account, true)).map((chat) => chat.id)).toEqual([-101]);
	} finally {
		db.close();
	}
});
