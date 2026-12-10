import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { APP_ENV } from "../src/config/env.ts";
import { TELEGRAM_MAX_UPLOAD_BYTES } from "../src/services/rich-media-upload.ts";
import {
	MIN_VIDEO_BITRATE_BPS,
	compressVideoToFit,
	parseFfmpegProbe,
	planVideoCompression,
} from "../src/services/video-compress.ts";

function findMp4BoxOffset(bytes: Uint8Array, boxType: string): number {
	const needle = new TextEncoder().encode(boxType);
	let offset = 0;
	while (offset + 8 <= bytes.byteLength) {
		const view = new DataView(
			bytes.buffer,
			bytes.byteOffset + offset,
			bytes.byteLength - offset,
		);
		const size32 = view.getUint32(0);
		const matches =
			bytes[offset + 4] === needle[0] &&
			bytes[offset + 5] === needle[1] &&
			bytes[offset + 6] === needle[2] &&
			bytes[offset + 7] === needle[3];
		if (matches) {
			return offset;
		}
		if (size32 === 0) {
			break;
		}
		const boxSize =
			size32 === 1 && offset + 16 <= bytes.byteLength
				? Number(view.getBigUint64(8))
				: size32;
		if (boxSize < 8) {
			break;
		}
		offset += boxSize;
	}
	return -1;
}

test("planVideoCompression preserves 1080p and copies low-bitrate AAC for short clips", () => {
	const plan = planVideoCompression(
		{
			duration: 120,
			width: 1920,
			height: 1080,
			fps: 30,
			hasAudio: true,
			audioCodec: "aac",
			audioBitrate: 96_000,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	assert(plan);
	expect(plan.width).toBe(1920);
	expect(plan.height).toBe(1080);
	expect(plan.scaled).toBe(false);
	expect(plan.audioCopy).toBe(true);
	expect(plan.audioBitrate).toBe(96_000);
	expect(plan.fpsCap).toBeUndefined();
	expect(plan.preset).toBe("medium");
	expect(plan.videoBitrate).toBeGreaterThan(2_500_000);
});

test("planVideoCompression scales vertical 60fps reels by short edge and caps fps at 30", () => {
	const plan = planVideoCompression(
		{
			duration: 300,
			width: 1080,
			height: 1920,
			fps: 60,
			hasAudio: true,
			audioCodec: "opus",
			audioBitrate: 192_000,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	assert(plan);
	expect(plan.width).toBe(720);
	expect(plan.height).toBe(1280);
	expect(plan.scaled).toBe(true);
	expect(plan.fpsCap).toBe(30);
	expect(plan.audioCopy).toBe(false);
	expect(plan.audioBitrate).toBe(96_000);
	expect(plan.preset).toBe("fast");
});

test("planVideoCompression scales long videos to 360p short edge with fast preset", () => {
	const plan = planVideoCompression(
		{
			duration: 1231,
			width: 1280,
			height: 704,
			fps: 24,
			hasAudio: true,
			audioCodec: "aac",
			audioBitrate: 67_000,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	assert(plan);
	expect(plan.width).toBe(654);
	expect(plan.height).toBe(360);
	expect(plan.width % 2).toBe(0);
	expect(plan.height % 2).toBe(0);
	expect(plan.scaled).toBe(true);
	expect(plan.audioCopy).toBe(false);
	expect(plan.audioBitrate).toBe(48_000);
	expect(plan.preset).toBe("veryfast");
	expect(plan.videoBitrate).toBeGreaterThan(MIN_VIDEO_BITRATE_BPS);
});

test("planVideoCompression gives full budget to video when there is no audio", () => {
	const withAudio = planVideoCompression(
		{
			duration: 600,
			width: 1280,
			height: 720,
			hasAudio: true,
			audioCodec: "aac",
			audioBitrate: 128_000,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	const silent = planVideoCompression(
		{
			duration: 600,
			width: 1280,
			height: 720,
			hasAudio: false,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	assert(withAudio && silent);
	expect(silent.hasAudio).toBe(false);
	expect(silent.audioBitrate).toBe(0);
	expect(silent.videoBitrate).toBeGreaterThan(withAudio.videoBitrate);
});

test("planVideoCompression returns null when duration makes video bitrate infeasible", () => {
	const plan = planVideoCompression(
		{
			duration: 10_800,
			width: 1920,
			height: 1080,
			hasAudio: true,
		},
		TELEGRAM_MAX_UPLOAD_BYTES,
	);
	expect(plan).toBeNull();
});

test("parseFfmpegProbe parses metadata and swaps dimensions for 90-degree rotation", () => {
	const stderr = [
		"Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input.mp4':",
		"  Duration: 00:01:23.45, start: 0.000000, bitrate: 4500 kb/s",
		"  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv), 1920x1080, 4300 kb/s, 59.94 fps, 59.94 tbr, 60k tbn",
		"    Side data:",
		"      displaymatrix: rotation of -90.00 degrees",
		"  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s",
	].join("\n");

	const info = parseFfmpegProbe(stderr);
	assert(info);
	expect(info.duration).toBeCloseTo(83.45, 2);
	expect(info.width).toBe(1080);
	expect(info.height).toBe(1920);
	expect(info.fps).toBeCloseTo(59.94, 2);
	expect(info.hasAudio).toBe(true);
	expect(info.audioCodec).toBe("aac");
	expect(info.audioBitrate).toBe(128_000);
});

test("compressVideoToFit produces a faststart H.264 MP4 strictly within maxBytes", async () => {
	const generated = Bun.spawnSync(
		[
			APP_ENV.FFMPEG_PATH,
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"testsrc2=size=1280x720:rate=30:duration=4",
			"-f",
			"lavfi",
			"-i",
			"sine=frequency=440:duration=4",
			"-c:v",
			"libx264",
			"-preset",
			"ultrafast",
			"-b:v",
			"2500k",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			"-b:a",
			"128k",
			"-f",
			"mp4",
			"-movflags",
			"frag_keyframe+empty_moov",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	assert(
		generated.success,
		`ffmpeg fixture generation failed: ${generated.stderr.toString()}`,
	);
	const sourceBytes = new Uint8Array(generated.stdout);
	const maxBytes = 250_000;
	expect(sourceBytes.byteLength).toBeGreaterThan(maxBytes * 2);

	const compressed = await compressVideoToFit(sourceBytes, { maxBytes });
	assert(compressed);
	expect(compressed.data.byteLength).toBeGreaterThan(0);
	expect(compressed.data.byteLength).toBeLessThanOrEqual(maxBytes);
	expect(compressed.width % 2).toBe(0);
	expect(compressed.height % 2).toBe(0);
	expect(compressed.duration).toBe(4);

	const moovOffset = findMp4BoxOffset(compressed.data, "moov");
	const mdatOffset = findMp4BoxOffset(compressed.data, "mdat");
	expect(moovOffset).toBeGreaterThan(0);
	expect(mdatOffset).toBeGreaterThan(moovOffset);
});

test("compressVideoToFit returns null cleanly for invalid video bytes", async () => {
	const result = await compressVideoToFit(new Uint8Array([0, 1, 2, 3, 4]), {
		maxBytes: 100_000,
	});
	expect(result).toBeNull();
});
