import { assertEquals } from "jsr:@std/assert@^1";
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

const INSTAGRAM_EMOJI =
	'<tg-emoji emoji-id="5454400924510334242">📸</tg-emoji>';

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
				return key === "channelLink.instagram" ? "Instagram post" : key;
			},
		},
		telemetry: { event() {} },
	} as unknown as CustomContext;
}

Deno.test("channel post marks accept URLs, hyperlinks and the caption flag", () => {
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
	assertEquals(findChannelPostMarks(text, entities), [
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

Deno.test("entities become rich paragraphs, quotes and code blocks", () => {
	const text = "Hi <bold>\nline\n\nquote\ncode";
	const entities: MessageEntity[] = [
		{ type: "bold", offset: 3, length: 6 },
		{ type: "italic", offset: 5, length: 9 },
		{ type: "expandable_blockquote", offset: 16, length: 5 },
		{ type: "pre", offset: 22, length: 4, language: "ts" },
	];
	assertEquals(
		entitiesToRichHtml(text, entities),
		'<p>Hi <b>&lt;b<i>old&gt;</i></b><i><br>line</i></p>\n<blockquote expandable>quote</blockquote>\n<pre><code class="language-ts">code</code></pre>',
	);
});

Deno.test("links stay inline and downloaded content splits the post", () => {
	const text = "Look {https://www.instagram.com/p/abc} wow";
	const marks = findChannelPostMarks(text);
	const link = '<a href="https://www.instagram.com/p/abc">Instagram post</a>';

	assertEquals(buildChannelPostMessage(text, [], marks, [link], [null]), {
		html: `<p>Look ${link} wow</p>`,
	});
	assertEquals(
		buildChannelPostMessage(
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
		),
		{
			html: '<p>Look</p>\n<img src="tg://photo?id=link0_0"/>\n<p>wow</p>',
			media: [{ id: "link0_0", media: { type: "photo", media: "photo-id" } }],
		},
	);
});

Deno.test("channel posts show a link first, then inject content and caption", async () => {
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

		assertEquals(edits, [
			{
				html: `<p>Intro<br>${INSTAGRAM_EMOJI} <a href="${url}">Instagram post</a><br>Outro</p>`,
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

Deno.test("rejected captions retry without them and other failures keep the link", async () => {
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
		assertEquals(edits.length, 3);
		assertEquals(edits[2], {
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
		assertEquals(failedEdits.length, 2);
	} finally {
		deleteCachedMedia(url);
	}
});

Deno.test("posts without supported marks are left untouched", async () => {
	const edits: unknown[] = [];
	await processChannelPost(testContext(edits), {
		chat: { id: -100 },
		message_id: 7,
		text: "Plain https://www.instagram.com/p/abc and {https://example.com}",
	});
	assertEquals(edits, []);
});
