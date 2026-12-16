import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Api, Bot, Context } from "grammy";

import { setupControllers } from "../src/config/bot.ts";
import { DEFAULT_SETTINGS } from "../src/services/chat.ts";
import { youtubeClip, youtubeTimecode } from "../src/services/youtube-clip.ts";
import type { CustomContext } from "../src/types/context.ts";

test("reads YouTube timecodes in every link form", () => {
	for (const [url, seconds] of [
		["https://youtu.be/abcdefghijk?t=90", 90],
		["https://www.youtube.com/watch?v=abcdefghijk&t=1m30s", 90],
		["https://www.youtube.com/watch?v=abcdefghijk&t=1h2m3s", 3723],
		["https://www.youtube.com/embed/abcdefghijk?start=45", 45],
		["https://www.youtube.com/watch?v=abcdefghijk#t=2m", 120],
		["https://www.youtube.com/watch?v=abcdefghijk", null],
		["https://www.youtube.com/watch?v=abcdefghijk&t=soon", null],
	] as const) {
		expect(youtubeTimecode(url)).toBe(seconds);
	}
});

test("clips forward from the timecode using bare-number unit heuristic, compound durations, or 30s default", () => {
	const url = "https://youtu.be/abcdefghijk?t=600";
	expect(youtubeClip(url, null, true)).toEqual({ start: 600, duration: 30 });
	expect(youtubeClip(url, " look at this", true)).toEqual({ start: 600, duration: 30 });
	expect(youtubeClip(url, " 1", true)).toEqual({ start: 600, duration: 60 });
	expect(youtubeClip(url, " 5", true)).toEqual({ start: 600, duration: 300 });
	expect(youtubeClip(url, " +5", true)).toEqual({ start: 600, duration: 300 });
	expect(youtubeClip(url, " 9", true)).toEqual({ start: 600, duration: 540 });
	expect(youtubeClip(url, " 10", true)).toEqual({ start: 600, duration: 10 });
	expect(youtubeClip(url, " 30", true)).toEqual({ start: 600, duration: 30 });
	expect(youtubeClip(url, " 90", true)).toEqual({ start: 600, duration: 90 });
	expect(youtubeClip(url, " 5s", true)).toEqual({ start: 600, duration: 5 });
	expect(youtubeClip(url, " 35s", true)).toEqual({ start: 600, duration: 35 });
	expect(youtubeClip(url, " 2m", true)).toEqual({ start: 600, duration: 120 });
	expect(youtubeClip(url, " 15m", true)).toEqual({ start: 600, duration: 900 });
	expect(youtubeClip(url, " 1m 35s", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " 1m35s", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " 1M 35S", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " +1m 35s", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " 1h 2m 3s", true)).toEqual({ start: 600, duration: 3723 });
	expect(youtubeClip(url, " 1h2m3s", true)).toEqual({ start: 600, duration: 3723 });
	expect(youtubeClip(url, " 1h 30s", true)).toEqual({ start: 600, duration: 3630 });
	expect(youtubeClip(url, " 1:35", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " 0:45", true)).toEqual({ start: 600, duration: 45 });
	expect(youtubeClip(url, " 1:02:03", true)).toEqual({ start: 600, duration: 3723 });
	expect(youtubeClip(url, " 3 look at this", true)).toEqual({ start: 600, duration: 180 });
	expect(youtubeClip(url, " 1m 35s look at this", true)).toEqual({ start: 600, duration: 95 });
	expect(youtubeClip(url, " 1m 2 look at this", true)).toEqual({ start: 600, duration: 60 });
	expect(youtubeClip(url, " -1 3", true)).toEqual({ start: 600, duration: 30 });
	expect(youtubeClip(url, " -30s", true)).toEqual({ start: 600, duration: 30 });
	expect(youtubeClip(url, " -1m 35s", true)).toEqual({ start: 600, duration: 30 });
});

test("defaults to 30-second clips", () => {
	expect(youtubeClip("https://youtu.be/abcdefghijk?t=90", null, DEFAULT_SETTINGS.youtubeClip)).toEqual({ start: 90, duration: 30 });
});

test("leaves the whole video when clips are off, the link has no timecode or the length is zero", () => {
	const url = "https://youtu.be/abcdefghijk?t=600";
	expect(youtubeClip(url, " 2", false)).toBeNull();
	expect(youtubeClip("https://youtu.be/abcdefghijk", " 2", true)).toBeNull();
	expect(youtubeClip(url, " 0", true)).toBeNull();
	expect(youtubeClip(url, " 0s", true)).toBeNull();
	expect(youtubeClip(url, " 0m 0s", true)).toBeNull();
	expect(youtubeClip(url, " 0:00", true)).toBeNull();
});

const botInfo = {
	id: 99,
	is_bot: true as const,
	first_name: "Bot",
	username: "clip_test_bot",
	can_join_groups: true,
	can_read_all_group_messages: true,
	supports_inline_queries: false,
	can_connect_to_business: false,
	has_main_web_app: false,
	has_topics_enabled: false,
	allows_users_to_create_topics: false,
	can_manage_bots: false,
	supports_join_request_queries: false,
};

function encode(args: string[]) {
	const result = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", ...args]);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

async function probeDuration(path: string): Promise<number> {
	const result = Bun.spawnSync([
		"ffprobe",
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"csv=p=0",
		path,
	]);
	return Number(result.stdout.toString().trim());
}

test("a timecoded @vid link downloads only the fragments after the timecode and sends that clip", async () => {
	const directory = await mkdtemp(join(tmpdir(), "umm-clip-"));
	const originalFetch = globalThis.fetch;
	try {
		// One-minute DASH tracks laid out like YouTube's: ftyp, moov, sidx, then
		// 5 s video fragments and 10 s audio fragments.
		const fragmented = ["-movflags", "+empty_moov+default_base_moof+global_sidx", "-f", "mp4"];
		encode(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=60", "-c:v", "mpeg4", "-g", "50", "-movflags", "+frag_keyframe", ...fragmented, join(directory, "video.mp4")]);
		encode(["-f", "lavfi", "-i", "sine=frequency=440:duration=60", "-c:a", "aac", "-frag_duration", "10000000", ...fragmented, join(directory, "audio.m4a")]);
		const tracks = {
			video: new Uint8Array(await Bun.file(join(directory, "video.mp4")).arrayBuffer()),
			audio: new Uint8Array(await Bun.file(join(directory, "audio.m4a")).arrayBuffer()),
		};
		const streamUrl = (track: keyof typeof tracks) =>
			`https://rr1---sn-test.googlevideo.com/videoplayback?track=${track}&clen=${tracks[track].length}`;
		const reads: { track: keyof typeof tracks; from: number; to: number }[] = [];
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("/youtubei/v1/player")) {
				return Response.json({
					playabilityStatus: { status: "OK" },
					streamingData: {
						adaptiveFormats: [
							{ url: streamUrl("video"), mimeType: 'video/mp4; codecs="avc1.4d401f"', width: 320, contentLength: String(tracks.video.length) },
							{ url: streamUrl("audio"), mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, contentLength: String(tracks.audio.length) },
						],
					},
					videoDetails: { title: "Clip", lengthSeconds: "60" },
				});
			}
			const parsed = new URL(url);
			const track = parsed.searchParams.get("track");
			if (track !== "video" && track !== "audio") throw new Error(`Unexpected fetch ${url}`);
			const range = parsed.searchParams.get("range");
			if (!range) return new Response(tracks[track]);
			const [from, to] = range.split("-").map(Number);
			reads.push({ track, from, to });
			return new Response(tracks[track].slice(from, to + 1));
		}) as typeof fetch;

		const uploads: Uint8Array[] = [];
		const calls: string[] = [];
		const api = new Api("test", {
			fetch: async (input: URL | string, init?: RequestInit) => {
				const method = String(input).split("/").pop() ?? "";
				calls.push(method);
				if (method === "sendRichMessage" && init?.body) {
					const form = await new Request("https://api.test", { method: "POST", body: init.body, headers: init.headers }).formData();
					for (const value of form.values()) {
						if (value instanceof Blob) uploads.push(new Uint8Array(await value.arrayBuffer()));
					}
				}
				return Response.json({ ok: true, result: true });
			},
		});
		const url = "https://youtu.be/abcdefghijk?t=30";
		const text = `${url} 15`;
		const ctx = new Context(
			{
				update_id: 1,
				message: {
					message_id: 2,
					date: 0,
					chat: { id: -42, type: "group", title: "Group" },
					from: { id: 42, is_bot: false, first_name: "User" },
					via_bot: { id: 43, first_name: "Inline bot", is_bot: true, username: "vid" },
					text,
					entities: [{ type: "url", offset: 0, length: url.length }],
				},
			},
			api,
			botInfo,
		) as CustomContext;
		Object.assign(ctx, {
			i18n: { t: (key: string) => key },
			telemetry: { event() {} },
			objects: {
				chat: {
					settings: {
						...DEFAULT_SETTINGS,
						youtubeClip: true,
					},
				},
			},
		});
		const bot = new Bot<CustomContext>("test");
		setupControllers(bot);
		await bot.middleware()(ctx, () => Promise.resolve());

		expect(calls).toContain("sendRichMessage");
		const video = uploads.reduce((largest, upload) => (upload.length > largest.length ? upload : largest));
		await Bun.write(join(directory, "sent.mp4"), video);
		expect(Math.abs((await probeDuration(join(directory, "sent.mp4"))) - 15)).toBeLessThan(0.5);

		const mediaReads = reads.filter((read) => read.from > 0);
		expect(mediaReads.map((read) => read.track).sort()).toEqual(["audio", "video"]);
		const fetched = mediaReads.reduce((total, read) => total + read.to - read.from + 1, 0);
		expect(fetched).toBeLessThan((tracks.video.length + tracks.audio.length) / 2);
	} finally {
		globalThis.fetch = originalFetch;
		await rm(directory, { recursive: true, force: true });
	}
});
