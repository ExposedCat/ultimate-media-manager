import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { InputFile } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { initLocaleEngine } from "../src/config/locale-engine.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import { downloadMatchedUrl } from "../src/services/url-download.ts";
import { parseShare } from "../src/stash/selection.ts";
import { sendSelection } from "../src/stash/send.ts";
import type { DownloadContext } from "../src/types/context.ts";

const user = { id: 8, name: "Scout" };
const chatId = -101;
const url = "https://x.com/scout/status/301";
const quote = "https://x.com/fox/status/302";
const reply = "https://x.com/reader/status/303";
function share(posts: unknown[]) {
	const parsed = parseShare({ id: crypto.randomUUID(), chatId, posts });
	assert(parsed);
	return parsed;
}
function context(send: (id: number, message: InputRichMessage) => unknown) {
	return {
		from: { id: user.id, first_name: user.name },
		i18n: initLocaleEngine(
			new URL("../src/locales", import.meta.url).pathname,
		).createContext("en", {}),
		api: { sendRichMessage: send },
		replyWithRichMessage: (message: InputRichMessage) => send(chatId, message),
	} as unknown as DownloadContext;
}

test("Stash sends the exact pasted-link payload and groups a selected quote and reply once", async () => {
	const quoted = {
		postId: "302",
		authorHandle: "fox",
		authorName: "Fox",
		text: "Quote body",
		mediaCount: 1,
	};
	setCachedMedia(url, {
		kind: "image",
		fileId: "quoted-photo",
		metadata: {
			postId: "301",
			mediaCount: 0,
			text: "Root body",
			authorName: "Scout",
			authorHandle: "scout",
			authorVerified: true,
			createdAt: "2026-03-04",
			quotedPost: quoted,
		},
	});
	setCachedMedia(quote, {
		kind: "image",
		fileId: "quoted-photo",
		metadata: quoted,
	});
	setCachedMedia(reply, {
		kind: "video",
		fileId: "reply-video",
		metadata: {
			postId: "303",
			replyToId: "301",
			isComment: true,
			text: "Reply body",
			authorName: "Reader",
			mediaCount: 1,
		},
	});
	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		assert(await downloadMatchedUrl(ctx, url));
		await sendSelection(ctx, user, share([{ url }]));
		expect(messages.length).toEqual(2);
		expect(messages[1]).toEqual(messages[0]);
		await sendSelection(
			ctx,
			user,
			share([{ url }, { url: quote }, { url: reply }]),
		);
		expect(messages.length).toEqual(3);
		const grouped = messages[2];
		expect(grouped.html?.split("Quote body").length).toEqual(2);
		expect(grouped.html?.split("Reply body").length).toEqual(2);
		expect(grouped.html ?? "").toContain("with comments");
		expect(grouped.media?.map((m) => m.media.media)).toEqual(["quoted-photo", "reply-video"]);
	} finally {
		for (const link of [url, quote, reply]) deleteCachedMedia(link);
	}
});

test("Stash downloads the MP4 behind a browser poster and sends the playable Telegram file", async () => {
	const ffmpeg = Bun.spawnSync(
		[
			"ffmpeg",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=size=64x64:duration=1",
			"-c:v",
			"mpeg4",
			"-movflags",
			"frag_keyframe+empty_moov",
			"-f",
			"mp4",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	assert(ffmpeg.success);
	const mp4 = "https://video.twimg.com/ext_tw_video/test/vid/clip.mp4";
	const poster = "https://pbs.twimg.com/ext_tw_video_thumb/test/img/poster.jpg";
	const original = globalThis.fetch;
	let downloaded = false;
	globalThis.fetch = (async (input, init) => {
		const target = String(input);
		if (target.includes("cdn.syndication.twimg.com"))
			return Response.json({
				id_str: "301",
				text: "Video post",
				mediaDetails: [
					{
						type: "video",
						media_url_https: poster,
						video_info: {
							variants: [{ url: mp4, bitrate: 100, content_type: "video/mp4" }],
						},
					},
				],
			});
		if (target === mp4) {
			if (init?.method !== "HEAD") downloaded = true;
			return new Response(ffmpeg.stdout, {
				headers: {
					"content-type": "video/mp4",
					"content-length": String(ffmpeg.stdout.byteLength),
				},
			});
		}
		throw new Error(`Unexpected request ${target}`);
	}) as typeof fetch;
	const messages: InputRichMessage[] = [];
	const ctx = context((id, msg) => {
		if (id === chatId) {
			messages.push(msg);
			return {};
		}
		assert(msg.media?.[0].media.media instanceof InputFile);
		expect(msg.media[0].media.type).toEqual("video");
		return {
			rich_message: { blocks: [{ video: { file_id: "playable-mp4" } }] },
		};
	});
	try {
		await sendSelection(ctx, user, share([{ url, media: [poster] }]));
		assert(downloaded);
		expect(messages.length).toEqual(1);
		expect(messages[0].html ?? "").toContain("this video");
		expect(messages[0].media?.[0].media.media).toEqual("playable-mp4");
		expect(messages[0].media?.[0].media.type).toEqual("video");
	} finally {
		globalThis.fetch = original;
		deleteCachedMedia(url);
	}
});

test("Stash reuses matching browser photos and refuses to substitute a photo for a required video", async () => {
	const photo = "https://pbs.twimg.com/media/photo";
	const original = globalThis.fetch;
	globalThis.fetch = (async (input, init) => {
		if (String(input).includes("cdn.syndication.twimg.com"))
			return Response.json({
				id_str: "301",
				text: "Photo",
				mediaDetails: [{ type: "photo", media_url_https: `${photo}.jpg` }],
			});
		if (init?.method === "HEAD")
			return new Response(null, { headers: { "content-length": "123" } });
		throw new Error(`Unexpected binary download ${input}`);
	}) as typeof fetch;
	const messages: InputRichMessage[] = [];
	const ctx = context((_id, msg) => {
		messages.push(msg);
		return {};
	});
	try {
		await sendSelection(
			ctx,
			user,
			share([{ url, media: [`${photo}?format=jpg&name=small`] }]),
		);
		expect(messages.length).toEqual(1);
		expect(messages[0].media?.[0].media.media).toEqual(`${photo}.jpg?name=orig`);
		await expect(sendSelection(
				ctx,
				user,
				share([{ url, hasVideo: true, media: [`${photo}?format=jpg`] }]),
			)).rejects.toThrow();
		expect(messages.length).toEqual(1);
	} finally {
		globalThis.fetch = original;
		deleteCachedMedia(url);
	}
});
