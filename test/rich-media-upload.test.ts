import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { InputFile } from "grammy";

import {
	TELEGRAM_MAX_UPLOAD_BYTES,
	prepareDownloadedRichMedia,
} from "../src/services/rich-media-upload.ts";
import { buildRichMessage } from "../src/services/rich-message.ts";

test("rich video forwards Postfetch thumbnail and parameters without replacing its file", async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const thumbnail = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
	const file = new InputFile(bytes, "source.mp4");
	const items = await prepareDownloadedRichMedia({
		kind: "video",
		file,
		bytes,
		duration: 42,
		height: 720,
		thumbnail,
		width: 1280,
	});
	expect(items[0].media).toBe(file);
	expect(items[0].thumbnail).toBeInstanceOf(InputFile);
	expect(items[0].duration).toEqual(42);
	expect(items[0].height).toEqual(720);
	expect(items[0].width).toEqual(1280);

	const message = buildRichMessage({
		baseHtml: "",
		captionEnabled: false,
		media: items,
		sourceType: "twitter",
	});
	const video = message.media?.[0].media;
	assert(video?.type === "video");
	expect(video.media).toBe(file);
	expect(video.thumbnail).toBe(items[0].thumbnail);
	expect({ duration: video.duration, height: video.height, width: video.width }).toEqual({ duration: 42, height: 720, width: 1280 });
});

test("mixed rich albums forward metadata only for videos and preserve order", async () => {
	const photo = new InputFile(new Uint8Array([1]), "photo.jpg");
	const video = new InputFile(new Uint8Array([2]), "video.mp4");
	const items = await prepareDownloadedRichMedia({
		kind: "images",
		files: [
			{
				kind: "image",
				file: photo,
				media: {
					data: new Uint8Array([1]),
					extension: "jpg",
					filename: "photo.jpg",
					mediaKind: "image",
				},
			},
			{
				kind: "video",
				file: video,
				media: {
					data: new Uint8Array([2]),
					duration: 3,
					extension: "mp4",
					filename: "video.mp4",
					height: 360,
					mediaKind: "video",
					thumbnail: new Uint8Array([3]),
					width: 640,
				},
			},
		],
	});
	expect(items[0]).toEqual({ kind: "image", media: photo });
	expect(items[1].media).toBe(video);
	expect(items[1].thumbnail).toBeInstanceOf(InputFile);
	expect({
			duration: items[1].duration,
			height: items[1].height,
			width: items[1].width,
		}).toEqual({ duration: 3, height: 360, width: 640 });
});

test("non-Postfetch videos and non-video media remain usable without upload metadata", async () => {
	const file = new InputFile(new Uint8Array([1]), "file");
	for (const kind of ["image", "audio", "video"] as const) {
		expect(await prepareDownloadedRichMedia({ kind, file })).toEqual([
			{ kind, media: file },
		]);
	}
});

test("rejects media exceeding Telegram's 50 MiB upload limit with 413 before upload", async () => {
	const oversized = { length: TELEGRAM_MAX_UPLOAD_BYTES + 1 } as Uint8Array;
	await expect(
		prepareDownloadedRichMedia({
			kind: "video",
			file: new InputFile(new Uint8Array([1]), "huge.mp4"),
			bytes: oversized,
		}),
	).rejects.toMatchObject({ error_code: 413 });
});

test("compresses oversized videos to fit the upload limit and updates metadata", async () => {
	const raw = new Uint8Array(1000);
	const compressedBytes = new Uint8Array(400);
	const thumbnail = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
	let compressCalls = 0;

	const items = await prepareDownloadedRichMedia(
		{
			kind: "video",
			file: new InputFile(raw, "large.mp4"),
			bytes: raw,
			filename: "large.mp4",
			duration: 600,
			width: 1920,
			height: 1080,
			thumbnail,
		},
		{
			maxBytes: 500,
			compressVideo: async (bytes, options) => {
				compressCalls++;
				expect(bytes).toBe(raw);
				expect(options).toEqual({
					maxBytes: 500,
					duration: 600,
					width: 1920,
					height: 1080,
				});
				return {
					data: compressedBytes,
					width: 854,
					height: 480,
					duration: 600,
				};
			},
		},
	);

	expect(compressCalls).toBe(1);
	expect(items).toHaveLength(1);
	expect(items[0].width).toBe(854);
	expect(items[0].height).toBe(480);
	expect(items[0].duration).toBe(600);
	expect(items[0].thumbnail).toBeInstanceOf(InputFile);
	assert(items[0].media instanceof InputFile);
	expect(items[0].media.filename).toBe("large.mp4");
	expect(await items[0].media.toRaw()).toBe(compressedBytes);
});

test("compresses oversized videos inside mixed albums while keeping photos untouched", async () => {
	const photoBytes = new Uint8Array(100);
	const photo = new InputFile(photoBytes, "photo.jpg");
	const bigVideoBytes = new Uint8Array(900);
	const shrunkVideoBytes = new Uint8Array(300);

	const items = await prepareDownloadedRichMedia(
		{
			kind: "images",
			files: [
				{
					kind: "image",
					file: photo,
					media: {
						data: photoBytes,
						extension: "jpg",
						filename: "photo.jpg",
						mediaKind: "image",
					},
				},
				{
					kind: "video",
					file: new InputFile(bigVideoBytes, "clip.mp4"),
					media: {
						data: bigVideoBytes,
						duration: 90,
						extension: "mp4",
						filename: "clip.mp4",
						height: 1080,
						mediaKind: "video",
						width: 1920,
					},
				},
			],
		},
		{
			maxBytes: 500,
			compressVideo: async () => ({
				data: shrunkVideoBytes,
				width: 1280,
				height: 720,
				duration: 90,
			}),
		},
	);

	expect(items[0]).toEqual({ kind: "image", media: photo });
	expect(items[1].width).toBe(1280);
	expect(items[1].height).toBe(720);
	assert(items[1].media instanceof InputFile);
	expect(await items[1].media.toRaw()).toBe(shrunkVideoBytes);
});

test("rejects oversized non-video media and uncompressible videos with 413", async () => {
	const bigImage = new Uint8Array(1000);
	await expect(
		prepareDownloadedRichMedia(
			{
				kind: "image",
				file: new InputFile(bigImage, "huge.png"),
				bytes: bigImage,
			},
			{
				maxBytes: 500,
				compressVideo: async () => {
					throw new Error("should not be called for images");
				},
			},
		),
	).rejects.toMatchObject({ error_code: 413 });

	const bigVideo = new Uint8Array(1000);
	await expect(
		prepareDownloadedRichMedia(
			{
				kind: "video",
				file: new InputFile(bigVideo, "huge.mp4"),
				bytes: bigVideo,
			},
			{
				maxBytes: 500,
				compressVideo: async () => null,
			},
		),
	).rejects.toMatchObject({ error_code: 413 });
});
