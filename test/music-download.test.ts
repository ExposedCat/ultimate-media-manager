import { expect, test } from "bun:test";
import type { PostfetchResult } from "@postfetch/core";

import { initLocaleEngine } from "../src/config/locale-engine.ts";
import { escapeHtml } from "../src/helpers/html.ts";
import {
	buildDownloadResponseBaseText,
	buildDownloadResponseText,
} from "../src/services/download-response.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import { toCaptionMeta } from "../src/services/postfetch.ts";
import { buildRichMessage } from "../src/services/rich-message.ts";
import {
	matchDownloadCommandInput,
	matchInput,
} from "../src/services/sources.ts";
import { downloadMatchedUrl } from "../src/services/url-download.ts";
import type { CustomContext } from "../src/types/context.ts";

const spotifyUrl =
	"https://open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO?si=vZyDU6j2Qr-Ye4LpdORvzQ&utm_source=copy-link";
const spotifyPlaylistUrl =
	"https://open.spotify.com/playlist/7nndZmU2Kpa0FlRtUbQhsk?si=f0fcaeb2aa114488";
const youtubeUrl = "https://www.youtube.com/watch?v=Lq2TmRzg19k";
const shortsUrl = "https://www.youtube.com/shorts/OR9PgMqSjtw?si=share";
const musicUrl = "https://music.youtube.com/watch?v=Lq2TmRzg19k";
const i18n = initLocaleEngine(
	new URL("../src/locales", import.meta.url).pathname,
).createContext("en", {});
const ctx = { i18n } as CustomContext;
const data = {
	sourceType: "spotify" as const,
	url: spotifyUrl,
	userId: 42,
	userName: "Sender & Friend",
};
const result: PostfetchResult = {
	platform: "spotify",
	id: "2qGURS7y8zM7STkxOLgnWO",
	archiveFilename: "spotify.zip",
	items: [],
	comments: [],
	metadata: {
		title: "Song",
		author: { name: "Artist" },
		extra: { artists: ["Artist"], youtubeUrl },
	},
};
const expected = `<a href="tg://user?id=42">Sender &amp; Friend</a> shared <a href="${escapeHtml(spotifyUrl)}">this song</a> (<a href="${youtubeUrl}">source</a>)`;

test("Spotify match failures explain the missing YouTube match instead of saying the post was removed", async () => {
	const originalFetch = globalThis.fetch;
	const replies: string[] = [];
	const error = Object.assign(
		new Error("No matching YouTube video found for this Spotify track"),
		{ status: 404, reason: "noMatch" },
	);
	globalThis.fetch = (() => Promise.reject(error)) as unknown as typeof fetch;
	try {
		const sent = await downloadMatchedUrl(
			{
				i18n,
				from: { id: 42, first_name: data.userName },
				telemetry: { event() {} },
				reply(text: string) {
					replies.push(text);
					return {};
				},
			} as unknown as CustomContext,
			spotifyUrl,
		);
		expect(sent).toEqual(false);
		expect(replies.length).toEqual(1);
		expect(replies[0]).toContain("No matching YouTube video found");
		expect(replies[0].includes("Post was removed")).toEqual(false);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("Spotify YouTube bot checks explain the upstream block", async () => {
	const originalFetch = globalThis.fetch;
	const replies: string[] = [];
	globalThis.fetch = (() =>
		Promise.reject(
			new Error(
				"YouTube resolution failed: Sign in to confirm you’re not a bot; visionOS HLS: Sign in to confirm you’re not a bot",
			),
		)) as unknown as typeof fetch;
	try {
		const sent = await downloadMatchedUrl(
			{
				i18n,
				from: { id: 42, first_name: data.userName },
				telemetry: { event() {} },
				reply(text: string) {
					replies.push(text);
					return {};
				},
			} as unknown as CustomContext,
			"https://open.spotify.com/track/1dxbCgNcuuQcqdJopqhv2N?si=aeI6zThVTbS3vtdjS6FAKg&utm_source=copy-link",
		);
		expect(sent).toEqual(false);
		expect(replies.length).toEqual(1);
		expect(replies[0]).toContain("YouTube blocked the download with a bot check");
		expect(replies[0].includes("error unknown")).toEqual(false);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("auto-download and command match Spotify tracks and YouTube Music", () => {
	for (const matcher of [matchInput, matchDownloadCommandInput]) {
		for (const url of [
			spotifyUrl,
			"open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO",
			"https://open.spotify.com/intl-de/track/2qGURS7y8zM7STkxOLgnWO/",
			"https://open.spotify.com/embed/track/2qGURS7y8zM7STkxOLgnWO",
		]) {
			expect(matcher(url).type).toEqual("spotify");
		}
		expect(matcher(musicUrl).type).toEqual("youtubeMusic");
		for (const url of [
			"https://open.spotify.com/album/2qGURS7y8zM7STkxOLgnWO",
			"https://open.spotify.com/playlist/2qGURS7y8zM7STkxOLgnWO",
			spotifyPlaylistUrl,
			"https://open.spotify.com/track/invalid",
			"https://example.com/open.spotify.com/track/2qGURS7y8zM7STkxOLgnWO",
		]) {
			expect(matcher(url).type).toEqual(null);
		}
	}
	expect(matchInput(youtubeUrl).type).toEqual(null);
	expect(matchDownloadCommandInput(youtubeUrl).type).toEqual("youtubeVideo");
});

test("Spotify playlists are skipped before download side effects", async () => {
	const calls: string[] = [];
	const playlistContext = {
		from: { id: 42, first_name: "Test" },
		chat: { id: 42 },
		msg: { message_id: 1 },
		api: { setMessageReaction: () => calls.push("reaction") },
		i18n: { t: () => calls.push("translation") },
		telemetry: { event: () => calls.push("download") },
		replyWithRichMessage: () => calls.push("media"),
		reply: () => calls.push("reply"),
	} as unknown as CustomContext;
	setCachedMedia(spotifyPlaylistUrl, {
		kind: "video",
		fileId: "playlist-cache",
	});
	try {
		for (const matcher of [matchInput, matchDownloadCommandInput]) {
			expect(await downloadMatchedUrl(playlistContext, spotifyPlaylistUrl, matcher)).toEqual(false);
		}
		expect(calls).toEqual([]);
	} finally {
		deleteCachedMedia(spotifyPlaylistUrl);
	}
});

test("Spotify captions preserve the matched source in regular and rich messages", () => {
	const meta = toCaptionMeta(result);
	expect(meta?.youtubeUrl).toEqual(youtubeUrl);
	expect(meta?.title).toEqual("Song");
	expect(meta?.authorName).toEqual("Artist");
	for (const mediaKind of ["video", "audio"] as const) {
		const base = buildDownloadResponseBaseText(
			ctx,
			data,
			mediaKind,
			undefined,
			meta,
		);
		expect(base).toEqual(expected);
		const text = buildDownloadResponseText(
			ctx,
			data,
			mediaKind,
			undefined,
			meta,
		);
		expect(text).toContain(expected);
		expect(text).toContain('emoji-id="5431766850587347346"');
		const rich = buildRichMessage({
			baseHtml: base,
			captionEnabled: true,
			media: [{ kind: mediaKind, media: "file-id" }],
			metadata: meta,
			sourceType: "spotify",
		});
		expect(rich.html ?? "").toContain(expected);
		expect(rich.html ?? "").toContain('emoji-id="5431766850587347346"');
	}
	expect(buildDownloadResponseBaseText(ctx, data, "video")).toEqual(expected.slice(0, expected.indexOf(" (<a")));
	expect(buildDownloadResponseBaseText(ctx, data, "video", undefined, {
			youtubeUrl: `${youtubeUrl}&feature="test"`,
		})).toContain(`${youtubeUrl}&amp;feature=&quot;test&quot;`);
});

test("Spotify live fallbacks label the selected source as a live recording", () => {
	const liveResult = {
		...result,
		metadata: {
			...result.metadata,
			extra: {
				artists: ["Artist"],
				youtubeUrl,
				youtubeLiveFallback: true,
			},
		},
	} as PostfetchResult;
	const meta = toCaptionMeta(liveResult);
	expect(meta?.youtubeLiveFallback).toEqual(true);
	const text = buildDownloadResponseBaseText(
		ctx,
		data,
		"video",
		undefined,
		meta,
	);
	expect(text).toContain(`(<a href="${youtubeUrl}">live recording</a>)`);
	expect(text.includes(">source</a>")).toEqual(false);
});

test("YouTube captions distinguish Shorts, videos, and music while preserving links and icons", () => {
	for (const [url, kind, emojiId] of [
		[musicUrl, "song", "5404657863123550178"],
		[youtubeUrl, "video", "5454010052421626926"],
		["https://youtu.be/Lq2TmRzg19k?si=share", "video", "5454010052421626926"],
		[
			"https://www.youtube.com/live/Lq2TmRzg19k",
			"video",
			"5454010052421626926",
		],
		[shortsUrl, "short", "5454010052421626926"],
		[
			"https://m.youtube.com/shorts/OR9PgMqSjtw",
			"short",
			"5454010052421626926",
		],
	] as const) {
		const sourceType = matchDownloadCommandInput(url).type;
		if (!sourceType) throw new Error(`YouTube URL did not match: ${url}`);
		const text = buildDownloadResponseText(
			ctx,
			{ ...data, sourceType, url },
			"video",
		);
		expect(text).toContain(`emoji-id="${emojiId}"`);
		expect(text).toContain(`<a href="tg://user?id=42">Sender &amp; Friend</a> shared <a href="${escapeHtml(url)}">this ${kind}</a>`);
		expect(text.includes(">source</a>")).toEqual(false);
	}
});

test("cached YouTube downloads preserve the Short, video, or song label", async () => {
	for (const [url, kind] of [
		[shortsUrl, "short"],
		[youtubeUrl, "video"],
		[musicUrl, "song"],
	] as const) {
		const sentMessages: { html?: string }[] = [];
		setCachedMedia(url, { kind: "video", fileId: "youtube-video" });
		try {
			const sent = await downloadMatchedUrl(
				{
					i18n,
					from: { id: 42, first_name: data.userName },
					telemetry: { event() {} },
					replyWithRichMessage(message: { html?: string }) {
						sentMessages.push(message);
						return {};
					},
				} as unknown as CustomContext,
				url,
				matchDownloadCommandInput,
			);
			expect(sent).toEqual(true);
			expect(sentMessages.length).toEqual(1);
			expect(sentMessages[0].html ?? "").toContain(`<a href="${escapeHtml(url)}">this ${kind}</a>`);
		} finally {
			deleteCachedMedia(url);
		}
	}
});

test("Spotify auto-download keeps both caption links when reusing cached media", async () => {
	const sentMessages: { html?: string }[] = [];
	setCachedMedia(spotifyUrl, {
		kind: "video",
		fileId: "spotify-video",
		metadata: toCaptionMeta(result),
	});
	try {
		const sent = await downloadMatchedUrl(
			{
				i18n,
				from: { id: 42, first_name: data.userName },
				telemetry: { event() {} },
				replyWithRichMessage(message: { html?: string }) {
					sentMessages.push(message);
					return {};
				},
			} as unknown as CustomContext,
			spotifyUrl,
		);
		expect(sent).toEqual(true);
		expect(sentMessages.length).toEqual(1);
		expect(sentMessages[0].html ?? "").toContain(expected);
		expect(sentMessages[0].html ?? "").toContain('emoji-id="5431766850587347346"');
	} finally {
		deleteCachedMedia(spotifyUrl);
	}
});
