import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { APP_ENV } from "../src/config/env.ts";
import {
	compressVideoToFit,
	parseFfmpegProbe,
	prepareDownloadedMp4,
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

test("prepareDownloadedMp4 skips remux when bytes exceed skipRemuxAboveBytes", async () => {
	const generated = Bun.spawnSync(
		[
			APP_ENV.FFMPEG_PATH,
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=size=64x64:duration=1",
			"-c:v",
			"mpeg4",
			"-f",
			"mp4",
			"-movflags",
			"frag_keyframe+empty_moov",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	assert(generated.success);
	const raw = new Uint8Array(generated.stdout);
	const prepared = await prepareDownloadedMp4(raw, {
		skipRemuxAboveBytes: 1,
	});
	assert(prepared);
	expect(prepared.data).toBe(raw);
	expect(prepared.width).toEqual(64);
	expect(prepared.height).toEqual(64);
	expect(prepared.thumbnail.slice(0, 2)).toEqual(Uint8Array.of(0xff, 0xd8));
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
