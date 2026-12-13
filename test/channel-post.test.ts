import { expect, test } from "bun:test";
import type { MessageEntity } from "grammy/types";

import { entitiesToRichHtml } from "../src/helpers/entities.ts";
import {
	buildChannelPostMessage,
	findChannelPostMarks,
	processChannelPost,
} from "../src/services/channel-post.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import type { CustomContext } from "../src/types/context.ts";

function testContext(edits: unknown[], fail?: (call: number) => unknown) {
	return {
		api: {
			editMessageText(_chatId: number, _messageId: number, message: unknown) {
				edits.push(message);
				const error = fail?.(edits.length);
				if (error) throw error;
				return Promise.resolve(true);
			},
		},
		i18n: {
			t(key: string) {
				if (key === "channelLink.instagram") return "Instagram post";
				if (key === "channelLink.twitter") return "X post";
				if (key === "channelLink.reddit") return "Reddit post";
				return key;
			},
		},
		telemetry: { event() {} },
	} as unknown as CustomContext;
}

test("channel post marks accept URLs, hyperlinks and the caption flag", () => {
	const text =
		"A {https://www.instagram.com/p/abc/} B {link:caption} C {https://example.com} D {nope}";
	const entities: MessageEntity[] = [
		{ type: "url", offset: 3, length: 32 },
		{
			type: "text_link",
			offset: 40,
			length: 4,
			url: "https://x.com/user/status/1",
		},
	];
	expect(findChannelPostMarks(text, entities)).toEqual([
		{
			offset: 2,
			length: 34,
			url: "https://www.instagram.com/p/abc/",
			sourceType: "instagram",
			caption: false,
		},
		{
			offset: 39,
			length: 14,
			url: "https://x.com/user/status/1",
			sourceType: "twitter",
			caption: true,
		},
	]);
});

test("entities become rich paragraphs, quotes and code blocks", () => {
	const text = "Hi <bold>\nline\n\nquote\ncode";
	const entities: MessageEntity[] = [
		{ type: "bold", offset: 3, length: 6 },
		{ type: "italic", offset: 5, length: 9 },
		{ type: "expandable_blockquote", offset: 16, length: 5 },
		{ type: "pre", offset: 22, length: 4, language: "ts" },
	];
	expect(entitiesToRichHtml(text, entities)).toEqual('<p>Hi <b>&lt;b<i>old&gt;</i></b><i><br>line</i></p>\n<blockquote expandable>quote</blockquote>\n<pre><code class="language-ts">code</code></pre>');
});

test("links stay inline and downloaded content splits the post", () => {
	const text = "Look {https://www.instagram.com/p/abc} wow";
	const marks = findChannelPostMarks(text);
	const link = '<a href="https://www.instagram.com/p/abc">Instagram post</a>';

	expect(buildChannelPostMessage(text, [], marks, [link], [null])).toEqual({
		html: `<p>Look ${link} wow</p>`,
	});
	expect(buildChannelPostMessage(
			text,
			[],
			marks,
			[link],
			[
				{
					html: '<img src="tg://photo?id=link0_0"/>',
					media: [
						{ id: "link0_0", media: { type: "photo", media: "photo-id" } },
					],
				},
			],
		)).toEqual({
			html: '<p>Look</p>\n<img src="tg://photo?id=link0_0"/>\n<p>wow</p>',
			media: [{ id: "link0_0", media: { type: "photo", media: "photo-id" } }],
		});
});

test("channel posts show a link first, then inject content and caption", async () => {
	const url = "https://www.instagram.com/p/channel-caption";
	setCachedMedia(url, {
		kind: "video",
		fileId: "video-id",
		metadata: { text: "Post text" },
	});
	try {
		const edits: unknown[] = [];
		await processChannelPost(testContext(edits), {
			chat: { id: -100 },
			message_id: 7,
			text: `Intro\n{${url}:caption}\nOutro`,
		});

		expect(edits).toEqual([
			{
				html: `<p>Intro<br><a href="${url}">Instagram post</a><br>Outro</p>`,
			},
			{
				html: '<p>Intro</p>\n<video src="tg://video?id=link0_0"/>\n<blockquote expandable>Post text</blockquote>\n<p>Outro</p>',
				media: [
					{
						id: "link0_0",
						media: {
							type: "video",
							media: "video-id",
							supports_streaming: true,
						},
					},
				],
			},
		]);
	} finally {
		deleteCachedMedia(url);
	}
});

test("rejected captions retry without them and other failures keep the link", async () => {
	const url = "https://www.instagram.com/p/channel-rejected";
	setCachedMedia(url, {
		kind: "image",
		fileId: "photo-id",
		metadata: { text: "Post text" },
	});
	try {
		const captionError = {
			error_code: 400,
			description: "Bad Request: can't parse entities",
		};
		const edits: unknown[] = [];
		await processChannelPost(
			testContext(edits, (call) => (call === 2 ? captionError : null)),
			{ chat: { id: -100 }, message_id: 7, text: `{${url}:caption}` },
		);
		expect(edits.length).toEqual(3);
		expect(edits[2]).toEqual({
			html: '<img src="tg://photo?id=link0_0"/>',
			media: [{ id: "link0_0", media: { type: "photo", media: "photo-id" } }],
		});

		const failedEdits: unknown[] = [];
		await processChannelPost(
			testContext(failedEdits, (call) =>
				call === 2 ? { error_code: 500, description: "Internal" } : null,
			),
			{ chat: { id: -100 }, message_id: 7, text: `{${url}}` },
		);
		expect(failedEdits.length).toEqual(2);
	} finally {
		deleteCachedMedia(url);
	}
});

test("channel posts omit custom emojis in links, verified X badges, and Reddit stats", async () => {
	const xUrl = "https://x.com/verified_user/status/42";
	const redditUrl = "https://www.reddit.com/r/pics/comments/abc123/title/";
	setCachedMedia(xUrl, {
		kind: "image",
		fileId: "x-photo",
		metadata: {
			authorHandle: "verified_user",
			authorName: "Verified",
			authorVerified: true,
			text: "Hello from X",
			mediaCount: 1,
		},
	});
	setCachedMedia(redditUrl, {
		kind: "image",
		fileId: "reddit-photo",
		metadata: {
			title: "Cool photo",
			subreddit: "pics",
			likeCount: 1200,
			commentCount: 45,
		},
	});
	try {
		const edits: Array<{ html?: string }> = [];
		await processChannelPost(testContext(edits), {
			chat: { id: -100 },
			message_id: 9,
			text: `{${xUrl}:caption}\n{${redditUrl}:caption}`,
		});
		expect(edits.length).toEqual(3);
		for (const edit of edits) {
			expect(edit.html ?? "").not.toContain("<tg-emoji");
		}
		expect(edits[0].html).toEqual(
			`<p><a href="${xUrl}">X post</a><br><a href="${redditUrl}">Reddit post</a></p>`,
		);
		expect(edits[2].html).toContain(
			'<p><a href="https://x.com/verified_user"><b>Verified</b></a><br>Hello from X</p>',
		);
		expect(edits[2].html).toContain(
			'<p><a href="https://www.reddit.com/r/pics">r/pics</a> 🔼 1,200 💬 45</p>',
		);
	} finally {
		deleteCachedMedia(xUrl);
		deleteCachedMedia(redditUrl);
	}
});

test("posts without supported marks are left untouched", async () => {
	const edits: unknown[] = [];
	await processChannelPost(testContext(edits), {
		chat: { id: -100 },
		message_id: 7,
		text: "Plain https://www.instagram.com/p/abc and {https://example.com}",
	});
	expect(edits).toEqual([]);
});
