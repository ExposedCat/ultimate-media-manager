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
