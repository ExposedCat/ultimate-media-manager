import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { PostfetchResult } from "@postfetch/core";
import { APP_ENV } from "../src/config/env.ts";
import { downloadPostfetchItems } from "../src/services/postfetch.ts";
import {
	buildSlideshowCounterAss,
	computeCounterLayout,
	computeCounterSegments,
} from "../src/services/slideshow-counter.ts";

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

function generateMedia(args: string[]) {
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
		{ stdout: "ignore", stderr: "pipe" },
	);
	assert(result.success, result.stderr.toString());
}

function sampleRgbRegion(
	inputPath: string,
	timeSeconds: number | null,
	crop: { x: number; y: number; w: number; h: number },
): Uint8Array {
	const result = Bun.spawnSync(
		[
			APP_ENV.FFMPEG_PATH,
			"-nostdin",
			"-hide_banner",
			"-loglevel",
			"error",
			...(timeSeconds === null ? [] : ["-ss", String(timeSeconds)]),
			"-i",
			inputPath,
			"-vf",
			`crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	assert(result.success, result.stderr.toString());
	return new Uint8Array(result.stdout);
}

function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
	assert.equal(a.length, b.length);
	let sum = 0;
	for (let i = 0; i < a.length; i++) {
		sum += Math.abs(a[i] - b[i]);
	}
	return sum / a.length;
}

function maxChannelSpread(rgb: Uint8Array): number {
	let minLuma = 255;
	let maxLuma = 0;
	for (let i = 0; i < rgb.length; i += 3) {
		const luma = (rgb[i] + rgb[i + 1] + rgb[i + 2]) / 3;
		if (luma < minLuma) minLuma = luma;
		if (luma > maxLuma) maxLuma = luma;
	}
	return maxLuma - minLuma;
}

test("computeCounterSegments covers 1/1, multi-slide transitions, and multi-cycle looping", () => {
	expect(computeCounterSegments(2.5, 1)).toEqual([
		{ current: 1, total: 1, start: 0, end: 3.5 },
	]);

	const segments = computeCounterSegments(6, 3);
	expect(segments).toEqual([
		{ current: 1, total: 3, start: 0, end: 1.85 },
		{ current: 2, total: 3, start: 1.85, end: 3.85 },
		{ current: 3, total: 3, start: 3.85, end: 7 },
	]);

	const looped = computeCounterSegments(4, 2, 1);
	expect(looped).toEqual([
		{ current: 1, total: 2, start: 0, end: 0.85 },
		{ current: 2, total: 2, start: 0.85, end: 1.85 },
		{ current: 1, total: 2, start: 1.85, end: 2.85 },
		{ current: 2, total: 2, start: 2.85, end: 5 },
	]);
});

test("computeCounterLayout places a rounded pill inset from top-right, widens for double-digit totals, and scales with resolution", () => {
	const singleDigit = computeCounterLayout(720, 1280, 5);
	const doubleDigit = computeCounterLayout(720, 1280, 12);
	const hd = computeCounterLayout(1080, 1920, 5);

	expect(singleDigit.y).toBeGreaterThan(0);
	expect(720 - (singleDigit.x + singleDigit.width)).toEqual(singleDigit.y);
	expect(singleDigit.radius).toEqual(singleDigit.height / 2);
	expect(720 - (doubleDigit.x + doubleDigit.width)).toEqual(doubleDigit.y);
	expect(doubleDigit.width).toBeGreaterThan(singleDigit.width);
	expect(doubleDigit.height).toEqual(singleDigit.height);
	expect(1080 - (hd.x + hd.width)).toEqual(hd.y);
	expect(hd.height).toBeGreaterThan(singleDigit.height);
	expect(hd.fontSize).toBeGreaterThan(singleDigit.fontSize);
});

test("buildSlideshowCounterAss emits Inter SemiBold borderless corner tab and per-slide counter events", () => {
	const ass = buildSlideshowCounterAss({
		width: 720,
		height: 1280,
		duration: 4,
		slideCount: 2,
	});
	expect(ass).toContain("PlayResX: 720");
	expect(ass).toContain("PlayResY: 1280");
	expect(ass).toContain("Style: Text,Inter SemiBold,");
	expect(ass).toContain("\\bord0\\shad0");
	const textLines = ass
		.split("\n")
		.filter((line) => line.startsWith("Dialogue: 1,"));
	expect(textLines).toHaveLength(2);
	expect(textLines[0]).toContain("0:00:00.00,0:00:01.85");
	expect(textLines[1]).toContain("0:00:01.85,0:00:05.00");
});

test.skipIf(!hasEncoder)(
	"downloadPostfetchItems burns top-right N/N counter onto 1/1 and multi-slide videos and thumbnails",
	async () => {
		const directory = await mkdtemp(join(tmpdir(), "umm-counter-e2e-"));
		const originalFetch = globalThis.fetch;
		try {
			generateMedia([
				"-f",
				"lavfi",
				"-i",
				"color=c=#E8ECF2:s=720x1280",
				"-frames:v",
				"1",
				join(directory, "slide1.png"),
			]);
			generateMedia([
				"-f",
				"lavfi",
				"-i",
				"color=c=#E8ECF2:s=720x1280",
				"-frames:v",
				"1",
				join(directory, "slide2.png"),
			]);
			generateMedia([
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:duration=0.4",
				join(directory, "sound.wav"),
			]);

			const files = new Map<string, Uint8Array>();
			for (const name of ["slide1.png", "slide2.png", "sound.wav"]) {
				files.set(
					name,
					new Uint8Array(await Bun.file(join(directory, name)).arrayBuffer()),
				);
			}
			globalThis.fetch = (async (input, init) => {
				const requested = String(input);
				if (requested.startsWith("blob:")) return originalFetch(input, init);
				const bytes = files.get(new URL(requested).pathname.slice(1));
				assert(bytes, `unexpected fetch: ${requested}`);
				return new Response(new Uint8Array(bytes).buffer);
			}) as typeof fetch;

			const makeResult = (imageNames: string[]): PostfetchResult =>
				({
					platform: "tiktok",
					id: "counter-fixture",
					archiveFilename: "counter-fixture.zip",
					comments: [],
					items: [
						...imageNames.map((name) => ({
							kind: "image" as const,
							platform: "tiktok" as const,
							id: "counter-fixture",
							headers: {},
							filename: name,
							mime: "image/png",
							url: `https://cdn.test/${name}`,
						})),
						{
							kind: "audio" as const,
							platform: "tiktok" as const,
							id: "counter-fixture",
							headers: {},
							filename: "sound.wav",
							mime: "audio/wav",
							url: "https://cdn.test/sound.wav",
						},
					],
				}) as PostfetchResult;

			const singleFiles = await downloadPostfetchItems(
				makeResult(["slide1.png"]),
				{ slideshowDelay: 1 },
			);
			expect(singleFiles).toHaveLength(1);
			const singlePath = join(directory, "single.mp4");
			await Bun.write(singlePath, singleFiles[0].data);

			const layout1 = computeCounterLayout(720, 1280, 1);
			const badgeCrop1 = {
				x: layout1.x,
				y: layout1.y,
				w: layout1.width,
				h: layout1.height,
			};
			const cleanCornerCrop = {
				x: 0,
				y: 0,
				w: layout1.width,
				h: layout1.height,
			};

			const singleBadge = sampleRgbRegion(singlePath, 0.3, badgeCrop1);
			const singleTopLeft = sampleRgbRegion(singlePath, 0.3, cleanCornerCrop);
			expect(maxChannelSpread(singleBadge)).toBeGreaterThan(140);
			expect(maxChannelSpread(singleTopLeft)).toBeLessThan(15);

			const dualFiles = await downloadPostfetchItems(
				makeResult(["slide1.png", "slide2.png"]),
				{ slideshowDelay: 2 },
			);
			expect(dualFiles).toHaveLength(1);
			assert(dualFiles[0].thumbnail);
			const dualPath = join(directory, "dual.mp4");
			const thumbPath = join(directory, "thumb.jpg");
			await Bun.write(dualPath, dualFiles[0].data);
			await Bun.write(thumbPath, dualFiles[0].thumbnail);

			const layout2 = computeCounterLayout(720, 1280, 2);
			const badgeCrop2 = {
				x: layout2.x,
				y: layout2.y,
				w: layout2.width,
				h: layout2.height,
			};
			const slide1Badge = sampleRgbRegion(dualPath, 0.5, badgeCrop2);
			const slide2Badge = sampleRgbRegion(dualPath, 2.5, badgeCrop2);
			expect(maxChannelSpread(slide1Badge)).toBeGreaterThan(140);
			expect(maxChannelSpread(slide2Badge)).toBeGreaterThan(140);
			expect(meanAbsDiff(slide1Badge, slide2Badge)).toBeGreaterThan(2);

			// During slide-left transition (1.7..2.0 s), the counter stays pinned in place
			// instead of sliding left with the outgoing slide.
			const midTransitionBadge = sampleRgbRegion(dualPath, 1.85, badgeCrop2);
			const leftOfBadge = sampleRgbRegion(dualPath, 1.85, {
				x: layout2.x - layout2.width - 10,
				y: layout2.y,
				w: layout2.width,
				h: layout2.height,
			});
			expect(maxChannelSpread(midTransitionBadge)).toBeGreaterThan(140);
			expect(maxChannelSpread(leftOfBadge)).toBeLessThan(15);

			const thumbLayout = computeCounterLayout(180, 320, 2);
			const thumbBadge = sampleRgbRegion(thumbPath, null, {
				x: thumbLayout.x,
				y: thumbLayout.y,
				w: thumbLayout.width,
				h: thumbLayout.height,
			});
			expect(maxChannelSpread(thumbBadge)).toBeGreaterThan(100);

			// Multi-cycle looping: 2 slides at 1 s delay with 2.5 s audio -> 2 full cycles (4 s),
			// counter cycles 1/2 -> 2/2 -> 1/2 -> 2/2.
			generateMedia([
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:duration=2.5",
				join(directory, "long.wav"),
			]);
			files.set(
				"sound.wav",
				new Uint8Array(
					await Bun.file(join(directory, "long.wav")).arrayBuffer(),
				),
			);
			const loopedFiles = await downloadPostfetchItems(
				makeResult(["slide1.png", "slide2.png"]),
				{ slideshowDelay: 1 },
			);
			expect(loopedFiles).toHaveLength(1);
			assert((loopedFiles[0].duration ?? 0) >= 4);
			assert((loopedFiles[0].duration ?? 0) <= 5);
			const loopedPath = join(directory, "looped.mp4");
			await Bun.write(loopedPath, loopedFiles[0].data);
			const cycle1Slide1 = sampleRgbRegion(loopedPath, 0.4, badgeCrop2);
			const cycle1Slide2 = sampleRgbRegion(loopedPath, 1.4, badgeCrop2);
			const cycle2Slide1 = sampleRgbRegion(loopedPath, 2.4, badgeCrop2);
			const cycle2Slide2 = sampleRgbRegion(loopedPath, 3.4, badgeCrop2);
			expect(meanAbsDiff(cycle1Slide1, cycle2Slide1)).toBeLessThan(1.5);
			expect(meanAbsDiff(cycle1Slide2, cycle2Slide2)).toBeLessThan(1.5);
			expect(meanAbsDiff(cycle1Slide1, cycle1Slide2)).toBeGreaterThan(2);
		} finally {
			globalThis.fetch = originalFetch;
			await rm(directory, { recursive: true, force: true });
		}
	},
	30_000,
);
