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
	const cacheUploads: InputRichMessage[] = [];
	const ctx = context((id, msg) => {
		if (id === chatId) {
			messages.push(msg);
			return {
				rich_message: { blocks: [{ video: { file_id: "playable-mp4" } }] },
			};
		}
		cacheUploads.push(msg);
		return {};
	});
	try {
		await sendSelection(ctx, user, share([{ url, media: [poster] }]));
		assert(downloaded);
		expect(cacheUploads.length).toEqual(0);
		expect(messages.length).toEqual(1);
		expect(messages[0].html ?? "").toContain("this video");
		expect(messages[0].media?.[0].media.media).toBeInstanceOf(InputFile);
		expect(messages[0].media?.[0].media.type).toEqual("video");

		// Follow-up share reuses the Telegram file_id cached from the direct upload.
		await sendSelection(ctx, user, share([{ url, media: [poster] }]));
		expect(messages.length).toEqual(2);
		expect(messages[1].media?.[0].media.media).toEqual("playable-mp4");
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

test("Stash renders strictly selected posts in chronological order without unselected quotes or deep nesting", async () => {
	const laytonUrl = "https://x.com/Layton_Gott/status/401";
	const ahmadUrl = "https://x.com/TheAhmadOsman/status/402";
	const taelinUrl = "https://x.com/VictorTaelin/status/403";
	const cinnaUrl = "https://x.com/1337isnot1337/status/404";
	const jasonUrl = "https://x.com/jasonxac/status/405";

	const qwenMeta = {
		postId: "400",
		authorHandle: "Alibaba_Qwen",
		authorName: "Qwen",
		text: "Qwen4-35B-A3B launch announcement",
		mediaCount: 1,
	};
	const laytonMeta = {
		postId: "401",
		authorHandle: "Layton_Gott",
		authorName: "Layton Gott",
		text: "Opus 4.8-level scores from a 35B open-weight MoE model btw.",
		mediaCount: 1,
		quotedPost: qwenMeta,
	};
	const ahmadMeta = {
		postId: "402",
		authorHandle: "TheAhmadOsman",
		authorName: "Ahmad",
		text: "As foretold",
		mediaCount: 1,
		quotedPost: { ...laytonMeta, quotedPost: undefined },
	};
	const taelinShallow = {
		postId: "403",
		replyToId: "402",
		isComment: true,
		authorHandle: "VictorTaelin",
		authorName: "Taelin",
		text: "@TheAhmadOsman who cares about a model from years ago",
		mediaCount: 0,
	};
	const cinnaMeta = {
		postId: "404",
		authorHandle: "1337isnot1337",
		authorName: "Cinna Davis",
		text: "model release dates",
		mediaCount: 0,
		quotedPost: taelinShallow,
	};
	const jasonMeta = {
		postId: "405",
		replyToId: "404",
		isComment: true,
		authorHandle: "jasonxac",
		authorName: "Jason",
		text: "@1337isnot1337 lmao it feels like o1 preview came out in 2015",
		mediaCount: 0,
	};

	setCachedMedia(laytonUrl, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "layton-photo" },
			{ kind: "image", fileId: "qwen-photo" },
		],
		metadata: laytonMeta,
	});
	setCachedMedia(ahmadUrl, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "ahmad-photo" },
			{ kind: "image", fileId: "layton-photo" },
		],
		metadata: ahmadMeta,
	});
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input) => {
		const target = String(input);
		if (target.includes("403"))
			return Response.json({
				id_str: "403",
				text: taelinShallow.text,
				in_reply_to_status_id_str: "402",
				user: { name: "Taelin", screen_name: "VictorTaelin" },
				parent: {
					id_str: "402",
					text: ahmadMeta.text,
					user: { name: "Ahmad", screen_name: "TheAhmadOsman" },
					quoted_tweet: {
						id_str: "401",
						text: laytonMeta.text,
						user: { name: "Layton Gott", screen_name: "Layton_Gott" },
					},
				},
			});
		if (target.includes("404"))
			return Response.json({
				id_str: "404",
				text: cinnaMeta.text,
				user: { name: "Cinna Davis", screen_name: "1337isnot1337" },
				quoted_tweet: {
					id_str: "403",
					text: taelinShallow.text,
					in_reply_to_status_id_str: "402",
					user: { name: "Taelin", screen_name: "VictorTaelin" },
				},
			});
		if (target.includes("405"))
			return Response.json({
				id_str: "405",
				text: jasonMeta.text,
				in_reply_to_status_id_str: "404",
				user: { name: "Jason", screen_name: "jasonxac" },
			});
		throw new Error(`Unexpected fetch ${target}`);
	}) as typeof fetch;

	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		for (const urls of [
			[laytonUrl, ahmadUrl, taelinUrl, cinnaUrl, jasonUrl],
			[jasonUrl, cinnaUrl, taelinUrl, ahmadUrl, laytonUrl],
		]) {
			messages.length = 0;
			await sendSelection(
				ctx,
				user,
				share(urls.map((u) => ({ url: u }))),
			);
			expect(messages.length).toEqual(1);
			const msg = messages[0];
			const html = msg.html ?? "";
			expect(html.includes("Qwen")).toEqual(false);
			expect(html.includes("<details>")).toEqual(false);
			expect(html.split("Scout</a> shared").length).toEqual(2);
			expect(html).toContain(laytonUrl);
			expect(html).toContain("this image with comments");
			expect(html).toEqual(
				`<p><a href="https://x.com/Layton_Gott"><b>Layton Gott</b></a><br>Opus 4.8-level scores from a 35B open-weight MoE model btw.</p>\n<img src="tg://photo?id=media_0"/>\n<blockquote>\n<p><a href="https://x.com/TheAhmadOsman"><b>Ahmad</b></a><br>As foretold</p>\n<img src="tg://photo?id=media_1"/>\n</blockquote>\n<blockquote>\n<p><a href="https://x.com/VictorTaelin"><b>Taelin</b></a><br>@TheAhmadOsman who cares about a model from years ago</p>\n</blockquote>\n<blockquote>\n<p><a href="https://x.com/1337isnot1337"><b>Cinna Davis</b></a><br>model release dates</p>\n</blockquote>\n<blockquote>\n<p><a href="https://x.com/jasonxac"><b>Jason</b></a><br>@1337isnot1337 lmao it feels like o1 preview came out in 2015</p>\n</blockquote>\n<hr>\n<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> <a href="tg://user?id=8">Scout</a> shared <a href="${laytonUrl}">this image with comments</a></p>`,
			);
			expect(msg.media?.map((m) => m.media.media)).toEqual([
				"layton-photo",
				"ahmad-photo",
			]);
		}

		messages.length = 0;
		await sendSelection(
			ctx,
			user,
			share([{ url: ahmadUrl }, { url: cinnaUrl }, { url: jasonUrl }]),
		);
		expect(messages.length).toEqual(1);
		const bridged = messages[0];
		const bridgedHtml = bridged.html ?? "";
		expect(bridgedHtml.includes("Layton")).toEqual(false);
		expect(bridgedHtml.includes("Taelin")).toEqual(false);
		expect(bridgedHtml.includes("Qwen")).toEqual(false);
		expect(bridgedHtml).toContain(
			`<p><a href="https://x.com/TheAhmadOsman"><b>Ahmad</b></a><br>As foretold</p>\n<img src="tg://photo?id=media_0"/>\n<blockquote>\n<p><a href="https://x.com/1337isnot1337"><b>Cinna Davis</b></a><br>model release dates</p>\n</blockquote>\n<blockquote>\n<p><a href="https://x.com/jasonxac"><b>Jason</b></a><br>@1337isnot1337 lmao it feels like o1 preview came out in 2015</p>\n</blockquote>`,
		);
		expect(bridged.media?.map((m) => m.media.media)).toEqual(["ahmad-photo"]);
	} finally {
		globalThis.fetch = originalFetch;
		for (const link of [laytonUrl, ahmadUrl, taelinUrl, cinnaUrl, jasonUrl])
			deleteCachedMedia(link);
	}
});

test("Stash flattens linear chains, indents only on branches, and uses one footer for unrelated posts", async () => {
	const rootUrl = "https://x.com/a/status/501";
	const branchAUrl = "https://x.com/b/status/502";
	const branchA1Url = "https://x.com/c/status/503";
	const branchA2Url = "https://x.com/d/status/504";
	const branchBUrl = "https://x.com/e/status/505";
	const branchB1Url = "https://x.com/f/status/506";
	const otherUrl = "https://x.com/z/status/507";
	const outerQuoteUrl = "https://x.com/o/status/508";
	const midQuoteUrl = "https://x.com/m/status/509";
	const innerQuoteUrl = "https://x.com/i/status/510";

	setCachedMedia(rootUrl, {
		kind: "image",
		fileId: "root-img",
		metadata: {
			postId: "501",
			authorName: "Root",
			text: "Root text",
			mediaCount: 1,
		},
	});
	setCachedMedia(branchAUrl, {
		kind: "image",
		fileId: "a-img",
		metadata: {
			postId: "502",
			replyToId: "501",
			isComment: true,
			authorName: "BranchA",
			text: "Branch A",
			mediaCount: 1,
		},
	});
	setCachedMedia(branchA1Url, {
		kind: "video",
		fileId: "a1-vid",
		metadata: {
			postId: "503",
			replyToId: "502",
			isComment: true,
			authorName: "BranchA1",
			text: "Follow-up A1",
			mediaCount: 1,
		},
	});
	setCachedMedia(branchA2Url, {
		kind: "image",
		fileId: "a2-img",
		metadata: {
			postId: "504",
			replyToId: "503",
			isComment: true,
			authorName: "BranchA2",
			text: "Follow-up A2",
			mediaCount: 1,
		},
	});
	setCachedMedia(branchBUrl, {
		kind: "image",
		fileId: "b-img",
		metadata: {
			postId: "505",
			replyToId: "501",
			isComment: true,
			authorName: "BranchB",
			text: "Branch B",
			mediaCount: 1,
		},
	});
	setCachedMedia(branchB1Url, {
		kind: "image",
		fileId: "b1-img",
		metadata: {
			postId: "506",
			replyToId: "505",
			isComment: true,
			authorName: "BranchB1",
			text: "Follow-up B1",
			mediaCount: 1,
		},
	});
	setCachedMedia(otherUrl, {
		kind: "image",
		fileId: "other-img",
		metadata: {
			postId: "507",
			authorName: "Other",
			text: "Unrelated post",
			mediaCount: 1,
		},
	});
	setCachedMedia(innerQuoteUrl, {
		kind: "image",
		fileId: "inner-q-img",
		metadata: {
			postId: "510",
			authorName: "Inner",
			text: "Inner quote",
			mediaCount: 1,
		},
	});
	setCachedMedia(midQuoteUrl, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "mid-q-img" },
			{ kind: "image", fileId: "inner-q-img" },
		],
		metadata: {
			postId: "509",
			authorName: "Mid",
			text: "Middle quote",
			mediaCount: 1,
			quotedPost: {
				postId: "510",
				authorName: "Inner",
				text: "Inner quote",
				mediaCount: 1,
			},
		},
	});
	setCachedMedia(outerQuoteUrl, {
		kind: "image",
		fileId: "mid-q-img",
		metadata: {
			postId: "508",
			authorName: "Outer",
			text: "Outer quote",
			mediaCount: 0,
			quotedPost: {
				postId: "509",
				authorName: "Mid",
				text: "Middle quote",
				mediaCount: 1,
			},
		},
	});

	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		await sendSelection(
			ctx,
			user,
			share([
				{ url: rootUrl },
				{ url: branchAUrl },
				{ url: branchA1Url },
				{ url: branchA2Url },
				{ url: branchBUrl },
				{ url: branchB1Url },
			]),
		);
		expect(messages.length).toEqual(1);
		const branchedHtml = messages[0].html ?? "";
		expect(branchedHtml.split("Scout</a> shared").length).toEqual(2);
		expect(branchedHtml).toContain(
			`<p><b>Root</b><br>Root text</p>\n<img src="tg://photo?id=media_0"/>\n<blockquote>\n<p><b>BranchA</b><br>Branch A</p>\n<img src="tg://photo?id=media_1"/>\n<blockquote>\n<p><b>BranchA1</b><br>Follow-up A1</p>\n<video src="tg://video?id=media_2"/>\n</blockquote>\n<blockquote>\n<p><b>BranchA2</b><br>Follow-up A2</p>\n<img src="tg://photo?id=media_3"/>\n</blockquote>\n</blockquote>\n<blockquote>\n<p><b>BranchB</b><br>Branch B</p>\n<img src="tg://photo?id=media_4"/>\n<blockquote>\n<p><b>BranchB1</b><br>Follow-up B1</p>\n<img src="tg://photo?id=media_5"/>\n</blockquote>\n</blockquote>`,
		);
		expect(messages[0].media?.map((m) => m.media.media)).toEqual([
			"root-img",
			"a-img",
			"a1-vid",
			"a2-img",
			"b-img",
			"b1-img",
		]);

		for (const order of [
			[outerQuoteUrl, midQuoteUrl, innerQuoteUrl],
			[innerQuoteUrl, midQuoteUrl, outerQuoteUrl],
		]) {
			messages.length = 0;
			await sendSelection(
				ctx,
				user,
				share(order.map((u) => ({ url: u }))),
			);
			expect(messages.length).toEqual(1);
			const quoteHtml = messages[0].html ?? "";
			expect(quoteHtml.split("Scout</a> shared").length).toEqual(2);
			expect(quoteHtml).toContain(
				`<p><b>Inner</b><br>Inner quote</p>\n<img src="tg://photo?id=media_0"/>\n<blockquote>\n<p><b>Mid</b><br>Middle quote</p>\n<img src="tg://photo?id=media_1"/>\n</blockquote>\n<blockquote>\n<p><b>Outer</b><br>Outer quote</p>\n</blockquote>`,
			);
			expect(messages[0].media?.map((m) => m.media.media)).toEqual([
				"inner-q-img",
				"mid-q-img",
			]);
		}

		messages.length = 0;
		await sendSelection(
			ctx,
			user,
			share([{ url: rootUrl }, { url: otherUrl }]),
		);
		expect(messages.length).toEqual(1);
		const multiHtml = messages[0].html ?? "";
		expect(multiHtml.split("Scout</a> shared").length).toEqual(2);
		expect(multiHtml).toContain("Root text");
		expect(multiHtml).toContain("<hr>\n<p><b>Other</b><br>Unrelated post</p>");
		expect(multiHtml).toContain(
			`<a href="tg://user?id=8">Scout</a> shared 2 posts (<a href="${rootUrl}">1</a>, <a href="${otherUrl}">2</a>)`,
		);
	} finally {
		for (const link of [
			rootUrl,
			branchAUrl,
			branchA1Url,
			branchA2Url,
			branchBUrl,
			branchB1Url,
			otherUrl,
			outerQuoteUrl,
			midQuoteUrl,
			innerQuoteUrl,
		])
			deleteCachedMedia(link);
	}
});

test("Stash sends single and multiple YouTube Shorts with YouTube attribution", async () => {
	const shortA = "https://www.youtube.com/shorts/abcDEF12345";
	const shortB = "https://www.youtube.com/shorts/xyzUVW67890";
	setCachedMedia(shortA, {
		kind: "video",
		fileId: "yt-short-a",
		metadata: { text: "First short caption" },
	});
	setCachedMedia(shortB, {
		kind: "video",
		fileId: "yt-short-b",
		metadata: { text: "Second short caption" },
	});
	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		await sendSelection(ctx, user, share([{ url: shortA }]));
		expect(messages.length).toEqual(1);
		expect(messages[0].html ?? "").toContain("this short");
		expect(messages[0].html ?? "").toContain("First short caption");
		expect(messages[0].media?.map((m) => m.media.media)).toEqual([
			"yt-short-a",
		]);

		await sendSelection(
			ctx,
			user,
			share([{ url: shortA }, { url: shortB }]),
		);
		expect(messages.length).toEqual(2);
		expect(messages[1].html ?? "").toContain("First short caption");
		expect(messages[1].html ?? "").toContain("Second short caption");
		expect(messages[1].html ?? "").toContain(
			`<a href="tg://user?id=8">Scout</a> shared 2 shorts (<a href="${shortA}">1</a>, <a href="${shortB}">2</a>)`,
		);
		expect(messages[1].media?.map((m) => m.media.media)).toEqual([
			"yt-short-a",
			"yt-short-b",
		]);
	} finally {
		deleteCachedMedia(shortA);
		deleteCachedMedia(shortB);
	}
});

test("Stash attaches client-selected DOM comments to Instagram Reels and groups Bluesky replies", async () => {
	const reelUrl = "https://www.instagram.com/reel/DZ0ixNxtvYq/";
	const bskyRoot = "https://bsky.app/profile/bsky.app/post/3root1";
	const bskyReply = "https://bsky.app/profile/alice.bsky.social/post/3rep1";
	setCachedMedia(reelUrl, {
		kind: "video",
		fileId: "ig-reel-file",
		metadata: { text: "Reel caption" },
	});
	setCachedMedia(bskyRoot, {
		kind: "image",
		fileId: "bsky-root-img",
		metadata: {
			postId: "3root1",
			authorHandle: "bsky.app",
			authorName: "Bluesky",
			text: "Root bsky post",
			mediaCount: 1,
		},
	});
	setCachedMedia(bskyReply, {
		kind: "image",
		fileId: "bsky-reply-img",
		metadata: {
			postId: "3rep1",
			replyToId: "3root1",
			isComment: true,
			authorHandle: "alice.bsky.social",
			authorName: "Alice",
			text: "Great reply",
			mediaCount: 1,
		},
	});
	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		await sendSelection(
			ctx,
			user,
			share([
				{
					url: reelUrl,
					comments: [
						{
							text: "Best comment ever",
							authorHandle: "commenter",
							likeCount: 3400,
						},
					],
				},
			]),
		);
		expect(messages).toHaveLength(1);
		expect(messages[0].html ?? "").toContain("Reel caption");
		expect(messages[0].html ?? "").toContain("Best comment ever");
		expect(messages[0].html ?? "").toContain("https://www.instagram.com/commenter/");
		expect(messages[0].html ?? "").toContain("3,400");
		expect(messages[0].html ?? "").toContain("with comments");

		await sendSelection(
			ctx,
			user,
			share([{ url: bskyRoot }, { url: bskyReply }]),
		);
		expect(messages).toHaveLength(2);
		expect(messages[1].html ?? "").toContain("Root bsky post");
		expect(messages[1].html ?? "").toContain("Great reply");
		expect(messages[1].html ?? "").toContain("with comments");
	} finally {
		deleteCachedMedia(reelUrl);
		deleteCachedMedia(bskyRoot);
		deleteCachedMedia(bskyReply);
	}
});

test("Stash omits unselected parent posts when sharing a single X reply", async () => {
	const singleReplyUrl = "https://x.com/andrew/status/602";
	const quotedReplyUrl = "https://x.com/quoter/status/603";
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input) => {
		const target = String(input);
		if (target.includes("602"))
			return Response.json({
				id_str: "602",
				text: "@danrobinson Only the reply should be sent",
				in_reply_to_status_id_str: "601",
				user: { name: "Andrew Curran", screen_name: "AndrewCurran_" },
				parent: {
					id_str: "601",
					text: "Original parent post not in feed",
					user: { name: "Dan Robinson", screen_name: "danrobinson" },
				},
			});
		throw new Error(`Unexpected fetch ${target}`);
	}) as typeof fetch;

	setCachedMedia(quotedReplyUrl, {
		kind: "images",
		items: [
			{ kind: "image", fileId: "unselected-parent-img" },
			{ kind: "image", fileId: "selected-reply-img" },
			{ kind: "image", fileId: "embedded-quote-img" },
		],
		metadata: {
			postId: "603",
			replyToId: "601",
			isComment: true,
			authorName: "Quoter",
			text: "Reply with quote",
			mediaCount: 1,
			parentPost: {
				postId: "601",
				authorName: "Hidden Parent",
				text: "Should not appear",
				mediaCount: 1,
			},
			quotedPost: {
				postId: "604",
				authorName: "Embedded Quote",
				text: "Should appear",
				mediaCount: 1,
				parentPost: {
					postId: "600",
					authorName: "Nested Hidden Parent",
					text: "Should also not appear",
					mediaCount: 0,
				},
			},
		},
	});

	const messages: InputRichMessage[] = [];
	const ctx = context((_id, message) => {
		messages.push(message);
		return {};
	});
	try {
		await sendSelection(ctx, user, share([{ url: singleReplyUrl }]));
		expect(messages).toHaveLength(1);
		const replyHtml = messages[0].html ?? "";
		expect(replyHtml).toContain("Andrew Curran");
		expect(replyHtml).toContain("Only the reply should be sent");
		expect(replyHtml).toContain("this post comment");
		expect(replyHtml).not.toContain("Dan Robinson");
		expect(replyHtml).not.toContain("Original parent post not in feed");

		await sendSelection(ctx, user, share([{ url: quotedReplyUrl }]));
		expect(messages).toHaveLength(2);
		const quotedHtml = messages[1].html ?? "";
		expect(quotedHtml).toContain("Reply with quote");
		expect(quotedHtml).toContain("Embedded Quote");
		expect(quotedHtml).toContain("this image comment");
		expect(quotedHtml).not.toContain("Hidden Parent");
		expect(quotedHtml).not.toContain("Nested Hidden Parent");
		expect(messages[1].media?.map((m) => m.media.media)).toEqual([
			"selected-reply-img",
			"embedded-quote-img",
		]);
	} finally {
		globalThis.fetch = originalFetch;
		deleteCachedMedia(singleReplyUrl);
		deleteCachedMedia(quotedReplyUrl);
	}
});
