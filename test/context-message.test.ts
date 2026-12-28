import { expect, test } from "bun:test";

import {
	type MessageLike,
	commentsAfterUrl,
	extractUrlsFromMessage,
	findFirstMatchedUrlSource,
	isStandaloneUrlMessage,
	linkOptionsAfterUrl,
	optionsWithoutBotMention,
	parseGuestCommand,
	shouldIgnoreForwardedMessage,
} from "../src/services/context-message.ts";
import { matchDownloadCommandInput } from "../src/services/sources.ts";

function textMessage(text: string, urls: string[]): MessageLike {
	return {
		text,
		entities: urls.map((url) => ({
			type: "url",
			offset: text.indexOf(url),
			length: url.length,
		})),
	};
}

test("standalone links allow comment counts on supported sources and reject other text", () => {
	for (const url of [
		"https://x.com/example/status/123?s=20",
		"x.com/example/status/123",
		"https://www.threads.com/@maksym.trach/post/DgOFm0VjRlw",
		"https://www.reddit.com/r/pics/comments/abc/title/",
		"https://bsky.app/profile/bsky.app/post/3k2abc",
	]) {
		for (const suffix of ["", " 5", "\t12", " 0", " 5 \n"]) {
			expect(isStandaloneUrlMessage(textMessage(url + suffix, [url]), url)).toEqual(true);
			expect(isStandaloneUrlMessage({ caption: url + suffix }, url)).toEqual(true);
		}
	}

	const url = "https://x.com/example/status/123";
	for (const text of [
		`Check this: ${url} 5`,
		`${url} 5, cool?`,
		`${url} 5 https://x.com/other/status/456`,
		`${url} 5 10`,
		`${url} -2`,
		`${url} 1.5`,
		`${url} 5abc`,
		`${url} 999999999999999999999`,
		`${url}\n5`,
	]) {
		expect(isStandaloneUrlMessage(textMessage(text, [url]), url)).toEqual(false);
	}
	expect(
		isStandaloneUrlMessage(
			{
				text: "Click here 5",
				entities: [{ type: "text_link", offset: 0, length: 10, url }],
			},
			url,
		),
	).toEqual(false);

	const instagram = "https://www.instagram.com/p/abc/";
	expect(isStandaloneUrlMessage({ text: instagram }, instagram)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${instagram} 5` }, instagram)).toEqual(false);
	expect(isStandaloneUrlMessage({ text: `${instagram} en` }, instagram)).toEqual(false);
	expect(isStandaloneUrlMessage({ text: `${instagram} original` }, instagram)).toEqual(false);

	for (const suffix of [
		" en",
		" EN",
		" zh-cn",
		" pt-BR",
		" original",
		" ORIGINAL",
		" 5 en",
		" en 5",
		" 5 original",
		" original 5",
		" 0 en",
		" en 0",
		" 5 en \n",
	]) {
		expect(isStandaloneUrlMessage(textMessage(url + suffix, [url]), url)).toEqual(true);
		expect(isStandaloneUrlMessage({ caption: url + suffix }, url)).toEqual(true);
	}

	for (const suffix of [
		" en ru",
		" original en",
		" en original",
		" lol",
		" ok",
		" no way",
		" 5 en 2",
		" en 5 10",
		" en https://x.com/other/status/456",
		"\nen",
	]) {
		expect(isStandaloneUrlMessage(textMessage(url + suffix, [url]), url)).toEqual(false);
	}

	const reddit = "https://www.reddit.com/r/pics/comments/abc/title/";
	for (const suffix of [" en", " original", " 5 en", " en 5"]) {
		expect(isStandaloneUrlMessage({ text: reddit + suffix }, reddit)).toEqual(false);
	}
});

test("linkOptionsAfterUrl parses comments and language flags in either order without prose false positives", () => {
	const url = "https://x.com/example/status/123?s=20";
	const other = "https://x.com/other/status/456";

	expect(linkOptionsAfterUrl({ text: `${url} en` }, url)).toEqual({
		comments: 0,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `${url} PT-BR` }, url)).toEqual({
		comments: 0,
		languages: ["pt-br"],
	});
	expect(linkOptionsAfterUrl({ text: `${url} original` }, url)).toEqual({
		comments: 0,
		languages: [],
	});
	expect(linkOptionsAfterUrl({ text: `${url} 5 en` }, url)).toEqual({
		comments: 5,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `${url} en 5` }, url)).toEqual({
		comments: 5,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `${url} 5 original` }, url)).toEqual({
		comments: 5,
		languages: [],
	});
	expect(linkOptionsAfterUrl({ text: `${url} original 5` }, url)).toEqual({
		comments: 5,
		languages: [],
	});
	expect(linkOptionsAfterUrl({ text: `${url} 0 en` }, url)).toEqual({
		comments: 0,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `${url} en 0` }, url)).toEqual({
		comments: 0,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `Check this: ${url} 5 en` }, url)).toEqual({
		comments: 5,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl({ text: `(${url} original)` }, url)).toEqual({
		comments: 0,
		languages: [],
	});
	expect(
		linkOptionsAfterUrl(
			{
				text: "click 3 ru",
				entities: [{ type: "text_link", offset: 0, length: 5, url }],
			},
			url,
		),
	).toEqual({ comments: 3, languages: ["ru"] });

	const multiLine = textMessage(`${url} 5 en\n${other} original`, [url, other]);
	expect(linkOptionsAfterUrl(multiLine, url)).toEqual({
		comments: 5,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl(multiLine, other)).toEqual({
		comments: 0,
		languages: [],
	});

	const sameLine = textMessage(`${url} en 5 ${other} original 2`, [url, other]);
	expect(linkOptionsAfterUrl(sameLine, url)).toEqual({
		comments: 5,
		languages: ["en"],
	});
	expect(linkOptionsAfterUrl(sameLine, other)).toEqual({
		comments: 2,
		languages: [],
	});

	for (const suffix of [
		" no way",
		" is this real",
		" it is",
		" original post was better",
		" no, wait",
		" lol",
		" ok",
		" wtf",
		" en ru",
		" original en",
		" en original",
		" is 5 too many",
		" en 5 10",
		"\nen",
	]) {
		expect(linkOptionsAfterUrl({ text: url + suffix }, url)).toEqual({
			comments: 0,
		});
	}

	expect(linkOptionsAfterUrl({ text: `${url} 5 is too many` }, url)).toEqual({
		comments: 5,
	});

	const reddit = "https://www.reddit.com/r/pics/comments/abc/title/";
	expect(linkOptionsAfterUrl({ text: `${reddit} 5 en` }, reddit)).toEqual({
		comments: 5,
	});
	expect(linkOptionsAfterUrl({ text: `${reddit} en 5` }, reddit)).toEqual({
		comments: 0,
	});

	const instagram = "https://www.instagram.com/p/abc/";
	expect(linkOptionsAfterUrl({ text: `${instagram} en` }, instagram)).toEqual({
		comments: 0,
	});

	expect(
		linkOptionsAfterUrl({ text: `${url} 5` }, url, "twitter", " en"),
	).toEqual({ comments: 5, languages: ["en"] });
	expect(
		linkOptionsAfterUrl({ text: `${url} 5` }, url, "twitter", " 0 original"),
	).toEqual({ comments: 0, languages: [] });
	expect(
		linkOptionsAfterUrl({ text: `${url} ru` }, url, "twitter", " original"),
	).toEqual({ comments: 0, languages: [] });
});

test("optionsWithoutBotMention extracts reply params before, after, or around a bot mention", () => {
	const makeMention = (text: string, username = "@MediaViewApp"): MessageLike => ({
		text,
		entities: [
			{
				type: "mention",
				offset: text.indexOf(username),
				length: username.length,
			},
		],
	});
	expect(
		optionsWithoutBotMention(makeMention("@MediaViewApp original"), "MediaViewApp"),
	).toEqual(" original");
	expect(
		optionsWithoutBotMention(makeMention("original @MediaViewApp"), "MediaViewApp"),
	).toEqual(" original");
	expect(
		optionsWithoutBotMention(makeMention("5 en @MediaViewApp"), "MediaViewApp"),
	).toEqual(" 5 en");
	expect(
		optionsWithoutBotMention(makeMention("5 @MediaViewApp en"), "MediaViewApp"),
	).toEqual(" 5 en");
	expect(
		optionsWithoutBotMention(makeMention("@MediaViewApp"), "MediaViewApp"),
	).toEqual(null);
});

test("extractUrlsFromMessage reads rich_message blocks prioritizing sender credit over body links", () => {
	const postUrl = "https://x.com/outer/status/200";
	const quotedUrl = "https://x.com/inner/status/100";
	const botRichMessage: MessageLike = {
		rich_message: {
			blocks: [
				{
					type: "paragraph",
					text: [
						{ type: "url", url: "https://x.com/outer", text: "Outer" },
						"\nLook at ",
						{ type: "url", url: quotedUrl, text: quotedUrl },
					],
				},
				{ type: "divider" },
				{
					type: "paragraph",
					text: [
						{ type: "url", url: "tg://user?id=42", text: "Alice" },
						" shared ",
						{ type: "url", url: postUrl, text: "this post" },
					],
				},
			],
		},
	};
	expect(extractUrlsFromMessage(botRichMessage)).toEqual([
		"tg://user?id=42",
		postUrl,
		"https://x.com/outer",
		quotedUrl,
	]);
	expect(
		findFirstMatchedUrlSource([botRichMessage], matchDownloadCommandInput)?.url,
	).toEqual(postUrl);

	const igUrl = "https://www.instagram.com/reel/abc/";
	const quoteCreditRichMessage: MessageLike = {
		rich_message: {
			blocks: [
				{
					type: "expandable_blockquote",
					text: [{ type: "url", url: quotedUrl, text: quotedUrl }],
					credit: [
						{ type: "url", url: "tg://user?id=42", text: "Alice" },
						" shared ",
						{ type: "url", url: igUrl, text: "this video" },
					],
				},
			],
		},
	};
	expect(
		findFirstMatchedUrlSource([quoteCreditRichMessage], matchDownloadCommandInput)
			?.url,
	).toEqual(igUrl);
});

test("commentsAfterUrl handles punctuation, captions, text links, and invalid suffixes", () => {
	const url = "https://x.com/paularambles/status/2097547797444911520?s=20";
	expect(commentsAfterUrl({ text: `Check this: ${url} 5, cool?` }, url)).toEqual(5);
	expect(commentsAfterUrl({ caption: `${url} 12` }, url)).toEqual(12);
	expect(
		commentsAfterUrl(
			{
				text: "😀 click 3!",
				entities: [{ type: "text_link", offset: 3, length: 5, url }],
			},
			url,
		),
	).toEqual(3);
	const other = "https://x.com/other/status/123";
	const message = { text: `${url} 5 and ${other} 2` };
	expect(commentsAfterUrl(message, url)).toEqual(5);
	expect(commentsAfterUrl(message, other)).toEqual(2);
	for (const suffix of [
		"",
		" 0",
		" later 5",
		" -2",
		" 1.5",
		" 5abc",
		" 1e3",
		" 999999999999999999999",
	]) {
		expect(commentsAfterUrl({ text: url + suffix }, url)).toEqual(0);
	}
});

test("matched URL selection prefers triggering message, falls back to reply, and ignores non-entities", () => {
	const direct = textMessage("@ummrobot https://youtu.be/direct", [
		"https://youtu.be/direct",
	]);
	const unmatched = textMessage("@ummrobot https://example.com/post", [
		"https://example.com/post",
	]);
	const reply = textMessage("https://youtu.be/reply", [
		"https://youtu.be/reply",
	]);

	expect(
		findFirstMatchedUrlSource([direct, reply], matchDownloadCommandInput)?.url,
	).toEqual("https://youtu.be/direct");
	expect(
		findFirstMatchedUrlSource([unmatched, reply], matchDownloadCommandInput)?.url,
	).toEqual("https://youtu.be/reply");
	expect(
		findFirstMatchedUrlSource(
			[
				{
					text: "@ummrobot https://youtu.be/not-an-entity",
					entities: [{ type: "mention", offset: 0, length: 9 }],
				},
			],
			matchDownloadCommandInput,
		),
	).toEqual(null);
});

test("forward filtering blocks channels and bots in groups, allows private and human forwards", () => {
	expect(
		shouldIgnoreForwardedMessage({ forward_origin: { type: "channel" } }, "supergroup"),
	).toEqual(true);
	expect(
		shouldIgnoreForwardedMessage(
			{ forward_origin: { type: "user", sender_user: { is_bot: true } } },
			"group",
		),
	).toEqual(true);
	expect(
		shouldIgnoreForwardedMessage({ forward_origin: { type: "channel" } }, "private"),
	).toEqual(false);
	expect(
		shouldIgnoreForwardedMessage(
			{ forward_origin: { type: "user", sender_user: { is_bot: true } } },
			"private",
		),
	).toEqual(false);
	for (const forward_origin of [
		{ type: "user", sender_user: { is_bot: false } },
		{ type: "hidden_user" },
		{ type: "chat" },
	]) {
		expect(shouldIgnoreForwardedMessage({ forward_origin }, "supergroup")).toEqual(
			false,
		);
	}
});

test("parseGuestCommand extracts DM commands after, before, or without a bot mention", () => {
	const withMention = (text: string): MessageLike => {
		const offset = text.toLowerCase().indexOf("@mediaviewapp");
		return {
			text,
			entities:
				offset >= 0
					? [{ type: "mention", offset, length: "@MediaViewApp".length }]
					: [],
		};
	};

	expect(
		parseGuestCommand(withMention("@MediaViewApp /start"), "MediaViewApp"),
	).toEqual({ command: "start", args: "" });
	expect(
		parseGuestCommand(withMention("@MediaViewApp /HELP"), "MediaViewApp"),
	).toEqual({ command: "help", args: "" });
	expect(
		parseGuestCommand(
			withMention("@MediaViewApp /lang en, ru"),
			"MediaViewApp",
		),
	).toEqual({ command: "lang", args: "en, ru" });
	expect(
		parseGuestCommand(
			withMention("@MediaViewApp /settings@MediaViewApp"),
			"MediaViewApp",
		),
	).toEqual({ command: "settings", args: "" });
	expect(
		parseGuestCommand(
			withMention("/download @MediaViewApp https://youtu.be/abc 30"),
			"MediaViewApp",
		),
	).toEqual({ command: "download", args: "https://youtu.be/abc 30" });
	expect(
		parseGuestCommand(withMention("/settings @MediaViewApp"), "MediaViewApp"),
	).toEqual({ command: "settings", args: "" });
	expect(parseGuestCommand({ text: "/settings" }, "MediaViewApp")).toEqual({
		command: "settings",
		args: "",
	});
	expect(
		parseGuestCommand({ text: "@MediaViewApp /lang uk" }, "MediaViewApp"),
	).toEqual({ command: "lang", args: "uk" });

	for (const ignored of [
		"@MediaViewApp /settings@OtherBot",
		"@MediaViewApp https://x.com/example/status/123",
		"hey @MediaViewApp /settings",
		"@MediaViewApp check /settings",
		"@MediaViewApp",
	]) {
		expect(
			parseGuestCommand(withMention(ignored), "MediaViewApp"),
		).toEqual(null);
	}
});
