import { expect, test } from "bun:test";

import {
	type MessageLike,
	commentsAfterUrl,
	findFirstMatchedUrlSource,
	forceAdAfterUrl,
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

test("standalone links allow X and Reddit comment counts for cleanup", () => {
	for (const url of [
		"https://x.com/example/status/123?s=20",
		"x.com/example/status/123",
		"https://twitter.com/example/status/123",
		"https://www.threads.com/share/BADl3Yd6fC",
		"https://www.threads.com/@maksym.trach/post/DgOFm0VjRlw",
		"https://www.reddit.com/r/pics/comments/abc/title/",
	]) {
		for (const suffix of ["", " 5", "\t12", " 0", " 005", " 5 \n"]) {
			expect(isStandaloneUrlMessage(textMessage(url + suffix, [url]), url)).toEqual(true);
			expect(isStandaloneUrlMessage({ caption: url + suffix }, url)).toEqual(true);
		}
	}
});

test("cleanup preserves other text, links, invalid counts and unsupported counts", () => {
	const url = "https://x.com/example/status/123";
	for (const text of [
		`Check this: ${url} 5`,
		`${url} 5, cool?`,
		`${url} 5!`,
		`${url} 5 https://x.com/other/status/456`,
		`${url} 5 10`,
		`${url} -2`,
		`${url} 1.5`,
		`${url} 5abc`,
		`${url} 1e3`,
		`${url} 999999999999999999999`,
		`${url}\n5`,
		`${url}5`,
	]) {
		expect(isStandaloneUrlMessage(textMessage(text, [url]), url)).toEqual(false);
	}
	expect(isStandaloneUrlMessage(
			{
				text: "Click here 5",
				entities: [{ type: "text_link", offset: 0, length: 10, url }],
			},
			url,
		)).toEqual(false);
	const instagram = "https://www.instagram.com/p/abc/";
	expect(isStandaloneUrlMessage({ text: instagram }, instagram)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${instagram} 5` }, instagram)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${instagram} a` }, instagram)).toEqual(true);
	const pinterest = "https://www.pinterest.com/pin/123456/";
	expect(isStandaloneUrlMessage({ text: pinterest }, pinterest)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${pinterest} 5` }, pinterest)).toEqual(false);
	expect(isStandaloneUrlMessage({ text: `${pinterest} a` }, pinterest)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${url} a` }, url)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${url} 5 a` }, url)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${url} a 5` }, url)).toEqual(true);
	expect(isStandaloneUrlMessage({ text: `${url} a funny video` }, url)).toEqual(false);
});

test("forceAdAfterUrl detects trailing a flag with optional comment count without false positives", () => {
	const url = "https://x.com/example/status/123";
	expect(forceAdAfterUrl(textMessage(`${url} a`, [url]), url)).toEqual(true);
	expect(forceAdAfterUrl(textMessage(`@ummrobot ${url} a`, [url]), url)).toEqual(true);
	expect(forceAdAfterUrl(textMessage(`${url} 5 a`, [url]), url)).toEqual(true);
	expect(forceAdAfterUrl(textMessage(`${url} a 5`, [url]), url)).toEqual(true);
	expect(commentsAfterUrl(textMessage(`${url} 5 a`, [url]), url)).toEqual(5);
	expect(commentsAfterUrl(textMessage(`${url} a 5`, [url]), url)).toEqual(5);
	expect(forceAdAfterUrl(textMessage(`${url} a funny video`, [url]), url)).toEqual(false);
	expect(forceAdAfterUrl(textMessage(`${url} abc`, [url]), url)).toEqual(false);
	expect(forceAdAfterUrl(textMessage(`${url}a`, [url]), url)).toEqual(false);
});

test("matched URL selection prefers the triggering message", () => {
	const trigger = textMessage("@ummrobot https://youtu.be/direct", [
		"https://youtu.be/direct",
	]);
	const reply = textMessage("https://youtu.be/reply", [
		"https://youtu.be/reply",
	]);

	const result = findFirstMatchedUrlSource(
		[trigger, reply],
		matchDownloadCommandInput,
	);

	expect(result?.url).toEqual("https://youtu.be/direct");
	expect(result?.matchResult.type).toEqual("youtubeVideo");
	expect(result?.sourceMessage).toBe(trigger);
});

test("matched URL selection falls back to the replied message", () => {
	const trigger = textMessage("@ummrobot https://example.com/post", [
		"https://example.com/post",
	]);
	const reply = textMessage("https://youtu.be/reply", [
		"https://youtu.be/reply",
	]);

	const result = findFirstMatchedUrlSource(
		[trigger, reply],
		matchDownloadCommandInput,
	);

	expect(result?.url).toEqual("https://youtu.be/reply");
	expect(result?.matchResult.type).toEqual("youtubeVideo");
	expect(result?.sourceMessage).toBe(reply);
});

test("matched URL selection ignores non-URL message text", () => {
	const trigger: MessageLike = {
		text: "@ummrobot https://youtu.be/not-an-entity",
		entities: [{ type: "mention", offset: 0, length: 9 }],
	};

	expect(findFirstMatchedUrlSource([trigger], matchDownloadCommandInput)).toEqual(null);
});

test("download matching recognizes LinkedIn posts", () => {
	const url =
		"https://www.linkedin.com/posts/example_activity-1234567890123456789-test";
	const result = findFirstMatchedUrlSource(
		[textMessage(url, [url])],
		matchDownloadCommandInput,
	);
	expect(result?.matchResult.type).toEqual("linkedin");
});

test("forward filtering ignores channel posts", () => {
	expect(shouldIgnoreForwardedMessage(
			{
				forward_origin: { type: "channel" },
			},
			"supergroup",
		)).toEqual(true);
});

test("forward filtering ignores bot messages", () => {
	expect(shouldIgnoreForwardedMessage(
			{
				forward_origin: {
					type: "user",
					sender_user: { is_bot: true },
				},
			},
			"group",
		)).toEqual(true);
});

test("forward filtering allows every origin in private chats", () => {
	const allowedOrigins: MessageLike["forward_origin"][] = [
		{ type: "channel" },
		{ type: "user", sender_user: { is_bot: true } },
	];

	for (const forward_origin of allowedOrigins) {
		expect(shouldIgnoreForwardedMessage({ forward_origin }, "private")).toEqual(false);
	}
});

test("forward filtering allows other forwarded messages", () => {
	const allowedOrigins: MessageLike["forward_origin"][] = [
		{ type: "user", sender_user: { is_bot: false } },
		{ type: "hidden_user" },
		{ type: "chat" },
	];

	for (const forward_origin of allowedOrigins) {
		expect(shouldIgnoreForwardedMessage({ forward_origin }, "supergroup")).toEqual(false);
	}
});
