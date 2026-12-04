import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import type { Platform, PostfetchResult } from "@postfetch/core";
import { APP_ENV } from "../src/config/env.ts";
import { downloadPostfetchItems } from "../src/services/postfetch.ts";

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
	"every platform uses the shared photo + soundtrack conversion and off setting",
	async () => {
		const directory = await mkdtemp(join(tmpdir(), "umm-platform-slideshow-"));
		const originalFetch = globalThis.fetch;
		try {
			for (const [name, args] of [
				[
					"photo.png",
					["-f", "lavfi", "-i", "color=red:s=160x120", "-frames:v", "1"],
				],
				[
					"sound.wav",
					["-f", "lavfi", "-i", "sine=frequency=440:duration=0.2"],
				],
			] as const) {
				const generated = Bun.spawnSync(
					[
						APP_ENV.FFMPEG_PATH,
						"-nostdin",
						"-hide_banner",
						"-loglevel",
						"error",
						"-y",
						...args,
						`${directory}/${name}`,
					],
					{
						stdout: "ignore",
						stderr: "pipe",
					},
				);
				assert(generated.success, generated.stderr.toString());
			}
			const photo = new Uint8Array(
				await Bun.file(`${directory}/photo.png`).arrayBuffer(),
			);
			const sound = new Uint8Array(
				await Bun.file(`${directory}/sound.wav`).arrayBuffer(),
			);
		globalThis.fetch = ((input, init) => {
			if (String(input).startsWith("blob:")) return originalFetch(input, init);
			expect(new Headers(init?.headers).get("x-fixture")).toEqual("soundtrack");
			const bytes = String(input).endsWith("photo.png") ? photo : sound;
			return Promise.resolve(new Response(new Uint8Array(bytes).buffer));
		}) as typeof fetch;
		const platforms: Platform[] = [
			"instagram",
			"tiktok",
			"facebook",
			"twitter",
			"reddit",
			"pinterest",
			"linkedin",
			"youtube",
			"spotify",
			"soundcloud",
		];
		for (const platform of platforms) {
			const items = (["image", "audio"] as const).map((kind) => ({
				kind,
				platform,
				id: "fixture",
				headers: { "x-fixture": "soundtrack" },
				filename: kind === "image" ? "photo.png" : "sound.wav",
				mime: kind === "image" ? "image/png" : "audio/wav",
				url: `https://cdn.test/${kind === "image" ? "photo.png" : "sound.wav"}`,
			}));
			const result = {
				platform,
				id: "fixture",
				archiveFilename: "fixture.zip",
				comments: [],
				items,
			} as PostfetchResult;
			const files = await downloadPostfetchItems(result);
			expect(files.length).toEqual(1);
			expect(files[0].mediaKind).toEqual("video");
			expect(files[0].contentType).toEqual("video/mp4");
			assert((files[0].duration ?? 0) >= 1);
			assert(files[0].thumbnail?.length);
			await Bun.write(`${directory}/result.mp4`, files[0].data);
			const probe = Bun.spawnSync(
				[
					"ffprobe",
					"-v",
					"error",
					"-show_entries",
					"stream=codec_type",
					"-of",
					"json",
					`${directory}/result.mp4`,
				],
				{
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			assert(probe.success, probe.stderr.toString());
			expect(JSON.parse(probe.stdout.toString()).streams.map(
					(stream: { codec_type: string }) => stream.codec_type,
				)).toEqual(["video", "audio"]);
			const disabled = await downloadPostfetchItems(result, {
				slideshowDelay: 0,
			});
			expect(disabled.map((file) => file.mediaKind)).toEqual(["image", "audio"]);
			expect(disabled[0].data).toEqual(photo);
			const plain = await downloadPostfetchItems({
				...result,
				items: [items[0]],
			});
			expect(plain.map((file) => file.mediaKind)).toEqual(["image"]);
		}
	} finally {
		globalThis.fetch = originalFetch;
		await rm(directory, { recursive: true, force: true });
	}
}, 30_000);
