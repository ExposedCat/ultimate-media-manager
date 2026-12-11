import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { APP_ENV } from "../src/config/env.ts";
import { DEFAULT_SETTINGS } from "../src/services/chat.ts";
import { downloadMediaForUrl } from "../src/services/download-media.ts";
import { buildDownloadResponse } from "../src/services/download-response.ts";
import type { CustomContext } from "../src/types/context.ts";

const url = "https://www.tiktok.com/@creator/photo/123456789";
const encoders = (() => {
	try {
		return Bun.spawnSync([APP_ENV.FFMPEG_PATH, "-hide_banner", "-encoders"], {
			stdout: "pipe",
			stderr: "ignore",
		});
	} catch {
		return null;
	}
})();
const hasEncoder = Boolean(
	encoders?.success && encoders.stdout.toString().includes("libx264"),
);

test.skipIf(!hasEncoder)(
	"published Postfetch builds upload-ready slideshow videos and respects chat delay/off",
	async () => {
		const directory = await mkdtemp(join(tmpdir(), "umm-slideshow-test-"));
		const originalFetch = globalThis.fetch;
		try {
			function generate(args: string[]) {
				const result = Bun.spawnSync(
					[
						APP_ENV.FFMPEG_PATH,
						"-nostdin",
						"-hide_banner",
						"-loglevel",
						"error",
						"-y",
						...args,
					],
					{
						stderr: "pipe",
						stdout: "ignore",
					},
				);
				assert(result.success, result.stderr.toString());
			}
		await generate([
			"-f",
			"lavfi",
			"-i",
			"color=red:s=160x120",
			"-frames:v",
			"1",
			`${directory}/red.png`,
		]);
		await generate([
			"-f",
			"lavfi",
			"-i",
			"color=blue:s=120x160",
			"-frames:v",
			"1",
			`${directory}/blue.png`,
		]);
		await generate([
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=0.2",
			`${directory}/sound.wav`,
		]);
		const files = new Map<string, Uint8Array>();
		for (const name of ["red.png", "blue.png", "sound.wav"])
			files.set(name, new Uint8Array(await Bun.file(`${directory}/${name}`).arrayBuffer()));
		let includeAudio = true;
		globalThis.fetch = (async (input, init) => {
			const requested = String(input);
			if (requested.startsWith("blob:")) return originalFetch(input, init);
			if (requested.includes("tiktok.com/@i/video/")) {
				const state = {
					__DEFAULT_SCOPE__: {
						"webapp.video-detail": {
							itemInfo: {
								itemStruct: {
									author: { uniqueId: "creator" },
									desc: "Slideshow caption",
									imagePost: {
										images: ["red.png", "blue.png"].map((name) => ({
											imageURL: { urlList: [`https://cdn.test/${name}`] },
										})),
									},
									music: includeAudio
										? { playUrl: "https://cdn.test/sound.wav" }
										: {},
								},
							},
						},
					},
				};
				return new Response(
					`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(state)}</script>`,
					{ headers: { "set-cookie": "ttwid=test; Path=/" } },
				);
			}
			const bytes = files.get(new URL(requested).pathname.slice(1));
			assert(bytes, `unexpected request: ${requested}`);
			expect(new Headers(init?.headers).get("cookie")).toEqual("ttwid=test");
			return new Response(
				init?.method === "HEAD" ? null : new Uint8Array(bytes).buffer,
				{ headers: { "content-length": String(bytes.length) } },
			);
		}) as typeof fetch;

		const defaultResult = await downloadMediaForUrl(url);
		expect(defaultResult.error).toEqual(undefined);
		assert(defaultResult.media?.kind === "video");
		expect(defaultResult.media.width).toEqual(720);
		expect(defaultResult.media.height).toEqual(1280);
		assert(
			(defaultResult.media.duration ?? 0) >= 2 &&
				(defaultResult.media.duration ?? 0) <= 3,
		);
		expect(defaultResult.media.extension).toEqual("mp4");
		expect(defaultResult.media.metadata?.text).toEqual("Slideshow caption");
		assert(defaultResult.media.bytes && defaultResult.media.bytes.length > 0);
		expect(defaultResult.media.thumbnail?.slice(0, 2)).toEqual(Uint8Array.of(0xff, 0xd8));

		const ctx = {
			objects: {
				chat: { settings: { ...DEFAULT_SETTINGS, slideshowDelay: 3 } },
			},
			i18n: { t: () => "caption" },
		} as unknown as CustomContext;
		const response = await buildDownloadResponse(ctx, {
			url,
			sourceType: "tiktok",
			userId: 42,
			userName: "User",
		});
		assert(response.media?.kind === "video");
		assert(
			(response.media.duration ?? 0) >= 6 &&
				(response.media.duration ?? 0) <= 7,
		);
		expect(response.media.metadata?.text).toEqual("Slideshow caption");

		await generate([
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=4.4",
			`${directory}/long.wav`,
		]);
		files.set(
			"sound.wav",
			new Uint8Array(await Bun.file(`${directory}/long.wav`).arrayBuffer()),
		);
		const extended = await downloadMediaForUrl(url, { slideshowDelay: 1 });
		assert(extended.media?.kind === "video");
		assert(extended.media.bytes);
		const extendedPath = `${directory}/extended.mp4`;
		await Bun.write(extendedPath, extended.media.bytes);
		const probe = Bun.spawnSync(
			[
				"ffprobe",
				"-v",
				"error",
				"-show_entries",
				"stream=codec_type,duration",
				"-of",
				"json",
				extendedPath,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		assert(probe.success, probe.stderr.toString());
		const streams = JSON.parse(probe.stdout.toString()).streams as {
			codec_type: string;
			duration: string;
		}[];
		expect(streams.map((stream) => stream.codec_type)).toEqual(["video", "audio"]);
		for (const stream of streams) {
			assert(Number(stream.duration) >= 5.95);
			assert(Number(stream.duration) <= 6.1);
		}

		const disabled = await downloadMediaForUrl(url, { slideshowDelay: 0 });
		assert(disabled.media?.kind === "images");
		expect(disabled.media.files.length).toEqual(2);
		expect(disabled.media.files[0].media.data).toEqual(
			files.get("red.png") as Uint8Array,
		);

		includeAudio = false;
		const ordinaryAlbum = await downloadMediaForUrl(url);
		assert(ordinaryAlbum.media?.kind === "images");
		expect(ordinaryAlbum.media.files.length).toEqual(2);
	} finally {
		globalThis.fetch = originalFetch;
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);
