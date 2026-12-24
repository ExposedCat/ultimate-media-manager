import { expect, test } from "bun:test";
import { InputFile } from "grammy";
import type { InputRichMessage } from "grammy/types";

import { cacheDownloadedMedia } from "../src/services/cache-media.ts";
import {
	deleteCachedMedia,
	getCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import { downloadMatchedUrl } from "../src/services/url-download.ts";
import type { CustomContext } from "../src/types/context.ts";

const twitterMatch = {
	type: "twitter" as const,
	match: /x\.com/,
};

function testContext(overrides: Record<string, unknown>) {
	return {
		from: { id: 42, first_name: "Test" },
		telemetry: { event() {} },
		...overrides,
	} as unknown as CustomContext;
}

function captionI18n() {
	return {
		t(key: string, data: Record<string, unknown> = {}) {
			if (key === "viewOn") {
				return `${data.userName} shared this ${data.kind}`;
			}
			return key;
		},
	};
}

test("uncertain cached delivery stops without downloading or resending media", async () => {
	for (const guest of [false, true]) {
		for (const error of [
			{ error_code: 504, description: "Gateway Timeout" },
			{ error_code: 500, description: "Internal Server Error" },
			new Error("Network request failed"),
		]) {
			const url = "https://x.com/example/status/uncertain-delivery";
			const cached = { kind: "video" as const, fileId: "cached-video" };
			setCachedMedia(url, cached);
			let sends = 0;
			let downloads = 0;
			const originalFetch = globalThis.fetch;
			globalThis.fetch = (() => {
				downloads++;
				throw new Error("Unexpected download after uncertain delivery");
			}) as unknown as typeof fetch;
			try {
				const sent = await downloadMatchedUrl(
					testContext({
						i18n: captionI18n(),
						guestMessage: guest ? {} : undefined,
						replyWithRichMessage() {
							sends++;
							throw error;
						},
						answerGuestQuery(result: {
							input_message_content?: { rich_message?: unknown };
						}) {
							if (result.input_message_content?.rich_message) {
								sends++;
								throw error;
							}
						},
						reply() {},
					}),
					url,
					twitterMatch,
				);
				expect(sent).toEqual(false);
				expect(sends).toEqual(1);
				expect(downloads).toEqual(0);
				expect(getCachedMedia(url)).toEqual(cached);
			} finally {
				globalThis.fetch = originalFetch;
				deleteCachedMedia(url);
			}
		}
	}
});

test("TikTok profiles are skipped before reacting or sending cached media", async () => {
	const url = "http://www.tiktok.com/@best.location.agency";
	const calls: string[] = [];
	setCachedMedia(url, { kind: "video", fileId: "profile-cache" });
	try {
		const sent = await downloadMatchedUrl(
			testContext({
				chat: { id: 42 },
				msg: { message_id: 1 },
				i18n: captionI18n(),
				api: { setMessageReaction: () => calls.push("reaction") },
				replyWithRichMessage: () => calls.push("media"),
				reply: () => calls.push("reply"),
			}),
			url,
		);
		expect(sent).toEqual(false);
		expect(calls).toEqual([]);
	} finally {
		deleteCachedMedia(url);
	}
});

test("video uses a rich message with caption fallback", async () => {
	const url = "https://x.com/example/status/rich-video";
	setCachedMedia(url, {
		kind: "video",
		fileId: "cached-video",
		metadata: { text: "Post caption" },
	});
	const richMessages: {
		html?: string;
		media?: {
			media: {
				media: unknown;
				type: string;
				supports_streaming?: boolean;
			};
		}[];
	}[] = [];
	try {
		const sent = await downloadMatchedUrl(
			testContext({
				i18n: captionI18n(),
				replyWithRichMessage(message: (typeof richMessages)[number]) {
					richMessages.push(message);
					if (richMessages.length === 1) {
						throw {
							error_code: 400,
							description: "Bad Request: can't parse entities",
						};
					}
					return {};
				},
			}),
			url,
			twitterMatch,
		);

		expect(sent).toEqual(true);
		expect(richMessages.length).toEqual(2);
		expect(richMessages[0].media?.[0].media).toEqual({
			type: "video",
			media: "cached-video",
			supports_streaming: true,
		});
		expect(richMessages[0].html ?? "").toContain("Post caption");
		expect(richMessages[1].html ?? "").toContain("Test shared this video");
		expect(richMessages[1].html?.includes("Post caption")).toEqual(false);
	} finally {
		deleteCachedMedia(url);
	}
});

test("download sends a video album as a rich slideshow", async () => {
	const url = "https://x.com/example/status/rich-video-album";
	setCachedMedia(url, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "cached-photo" },
			{ kind: "video", fileId: "cached-video" },
		],
		metadata: { text: "Album caption" },
	});
	const richMessages: { html?: string }[] = [];
	try {
		const sent = await downloadMatchedUrl(
			testContext({
				i18n: captionI18n(),
				replyWithRichMessage(message: { html?: string }) {
					richMessages.push(message);
					return {};
				},
			}),
			url,
			twitterMatch,
		);

		expect(sent).toEqual(true);
		expect(richMessages.length).toEqual(1);
		expect(richMessages[0].html ?? "").toContain("<tg-slideshow>");
		expect(richMessages[0].html ?? "").toContain('<video src="tg://video?id=media_1"/>');
	} finally {
		deleteCachedMedia(url);
	}
});

test("guest download keeps a cached video album in a rich slideshow", async () => {
	const url = "https://x.com/example/status/guest-video-album";
	setCachedMedia(url, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "cached-photo" },
			{ kind: "video", fileId: "cached-video" },
		],
		metadata: { text: "Album caption" },
	});
	const guestResults: Record<string, unknown>[] = [];
	try {
		const sent = await downloadMatchedUrl(
			testContext({
				guestMessage: {},
				i18n: captionI18n(),
				answerGuestQuery(result: Record<string, unknown>) {
					guestResults.push(result);
				},
			}),
			url,
			twitterMatch,
		);

		expect(sent).toEqual(true);
		expect(guestResults.length).toEqual(1);
		const input = guestResults[0].input_message_content as Record<
			string,
			unknown
		>;
		const richMessage = input.rich_message as { html?: string };
		expect(richMessage.html ?? "").toContain("<tg-slideshow>");
		expect(richMessage.html ?? "").toContain('<video src="tg://video?id=media_1"/>');
	} finally {
		deleteCachedMedia(url);
	}
});

test("guest download sends a standalone cached video in a rich message", async () => {
	const url = "https://x.com/example/status/guest-video";
	setCachedMedia(url, {
		kind: "video",
		fileId: "cached-video",
		metadata: { text: "Video caption" },
	});
	const guestResults: Record<string, unknown>[] = [];

	try {
		const sent = await downloadMatchedUrl(
			testContext({
				guestMessage: {},
				i18n: captionI18n(),
				answerGuestQuery(result: Record<string, unknown>) {
					guestResults.push(result);
				},
			}),
			url,
			twitterMatch,
		);

		expect(sent).toEqual(true);
		expect(guestResults.length).toEqual(1);
		expect(guestResults[0].type).toEqual("article");
		const input = guestResults[0].input_message_content as Record<
			string,
			unknown
		>;
		const richMessage = input.rich_message as { html?: string };
		expect(richMessage.html ?? "").toContain("Video caption");
		expect(richMessage.html ?? "").toContain("Test shared this video");
		expect(richMessage.html ?? "").toContain('<video src="tg://video?id=media_0"/>');
	} finally {
		deleteCachedMedia(url);
	}
});

test("guest video caching uses a rich message upload", async () => {
	const url = "https://x.com/example/status/fresh-guest-video";
	const calls: string[] = [];
	const bytes = new Uint8Array([1]);
	const prevCacheChat = Bun.env.CACHE_CHAT_ID;
	Bun.env.CACHE_CHAT_ID = "-100123";

	try {
		const cached = await cacheDownloadedMedia(
			testContext({
				api: {
					sendRichMessage(chatId: number, message: InputRichMessage) {
						expect(chatId).toEqual(-100123);
						calls.push("rich");
						const video = message.media?.[0].media;
						expect(video?.type).toEqual("video");
						if (video?.type === "video") {
							expect(video.thumbnail).toBeInstanceOf(InputFile);
						}
						expect(message.html ?? "").toContain('<video src="tg://video?id=media_0"/>');
						return {
							rich_message: {
								blocks: [{ type: "video", video: { file_id: "cached-video" } }],
							},
						};
					},
				},
			}),
			{
				kind: "video",
				file: new InputFile(bytes, "video.mp4"),
				bytes,
				duration: 1,
				height: 360,
				metadata: { text: "Video caption" },
				thumbnail: new Uint8Array([2]),
				width: 640,
			},
			url,
		);

		expect(calls).toEqual(["rich"]);
		expect(cached).toEqual({
			kind: "video",
			fileId: "cached-video",
			metadata: { text: "Video caption" },
		});
	} finally {
		if (prevCacheChat === undefined) delete Bun.env.CACHE_CHAT_ID;
		else Bun.env.CACHE_CHAT_ID = prevCacheChat;
		deleteCachedMedia(url);
	}
});
