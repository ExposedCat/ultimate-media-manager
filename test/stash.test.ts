import { assert, assertEquals } from "jsr:@std/assert@^1";
import { StashChats } from "../src/stash/chats.ts";
import { parseShare } from "../src/stash/selection.ts";
import type { Database } from "../src/types/database.ts";
import type { Bot } from "../src/types/telegram.ts";

const request = { id: crypto.randomUUID(), chatId: -101 };
const account = { id: 1, name: "Scout" };
const first = "https://x.com/one/status/11";
const quote = "https://x.com/two/status/12";

Deno.test("Stash validates attachments and preserves selection order from current and previous extensions", () => {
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
	assertEquals(
		share.posts.map((p) => p.url),
		[first, quote],
	);
	assertEquals(share.posts[0].media, [photo]);
	assertEquals(
		parseShare({ ...request, urls: [quote, first] })?.posts.map((p) => p.url),
		[quote, first],
	);
	for (const src of [
		"blob:https://x.com/123",
		"https://pbs.twimg.com.example/media/photo",
		"https://example.com/image.jpg",
	]) {
		assertEquals(
			parseShare({ ...request, posts: [{ url: first, media: [src] }] }),
			null,
		);
	}
});

Deno.test("Stash coalesces chat discovery per account and checks current access on send", async () => {
	let scans = 0;
	let allowed = true;
	const db = {
		userSettings: { findOne: () => null },
		chat: {
			find: () => {
				scans++;
				return [{ chatId: -101 }];
			},
			findOne: () => ({ chatId: -101 }),
		},
	} as unknown as Database;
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
	assertEquals(a, b);
	assertEquals(
		a.map((chat) => chat.id),
		[-101],
	);
	await chats.list(account);
	assertEquals(scans, 1);
	const realNow = Date.now;
	Date.now = () => realNow() + 24 * 60 * 60 * 1000;
	try {
		await chats.list(account);
		assertEquals(scans, 1);
	} finally {
		Date.now = realNow;
	}
	assertEquals(await chats.list({ id: 2, name: "Other" }), []);
	allowed = false;
	assertEquals(await chats.authorizedChat(-101, account), null);
	chats.invalidate(account.id);
	assertEquals(await chats.list(account), []);
	assertEquals(scans, 3);
	allowed = true;
	assertEquals(
		(await chats.list(account, true)).map((chat) => chat.id),
		[-101],
	);
});
