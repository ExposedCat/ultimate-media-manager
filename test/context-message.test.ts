import { expect, test } from "bun:test";

import {
	type MessageLike,
	commentsAfterUrl,
	findFirstMatchedUrlSource,
	isStandaloneUrlMessage,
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
