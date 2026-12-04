import { expect, test } from "bun:test";

import {
	deleteCachedMedia,
	getCachedMedia,
	getCachedMediaFromRichMessage,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";

test("slideshow cache entries are isolated by delay and off mode", () => {
	const url = "https://www.tiktok.com/@test/photo/123/";
	try {
		for (const delay of [0, 1, 10]) {
			setCachedMedia(
				url,
				{ kind: delay === 0 ? "image" : "video", fileId: `delay-${delay}` },
				delay,
			);
		}
		for (const delay of [0, 1, 10]) {
			expect(getCachedMedia(url.slice(0, -1), delay)).toEqual({
				kind: delay === 0 ? "image" : "video",
				fileId: `delay-${delay}`,
			});
		}
		expect(getCachedMedia(url, 5)).toEqual(null);
		deleteCachedMedia(url, 1);
		expect(getCachedMedia(url, 1)).toEqual(null);
		expect(getCachedMedia(url, 10)?.kind).toEqual("video");
	} finally {
		for (const delay of [0, 1, 10]) deleteCachedMedia(url, delay);
	}
});

test("extracts cached file IDs from a rich slideshow", () => {
	expect(getCachedMediaFromRichMessage({
			rich_message: {
				blocks: [
					{ type: "heading" },
					{
						type: "slideshow",
						blocks: [
							{
								type: "photo",
								photo: [{ file_id: "small" }, { file_id: "large" }],
							},
							{ type: "video", video: { file_id: "video" } },
						],
					},
				],
			},
		})).toEqual({
			kind: "images",
			items: [
				{ kind: "image", fileId: "large" },
				{ kind: "video", fileId: "video" },
			],
		});
});

test("preserves media order through nested quotations", () => {
	expect(getCachedMediaFromRichMessage({
			rich_message: {
				blocks: [
					{
						type: "blockquote",
						blocks: [
							{ type: "photo", photo: [{ file_id: "outer-photo" }] },
							{
								type: "blockquote",
								blocks: [
									{
										type: "video",
										video: { file_id: "quoted-video" },
									},
								],
							},
						],
					},
				],
			},
		})).toEqual({
			kind: "images",
			items: [
				{ kind: "image", fileId: "outer-photo" },
				{ kind: "video", fileId: "quoted-video" },
			],
		});
});

test("cached captions are separate for each ordered language preference", () => {
	const url = "https://x.com/i/status/language-cache";
	setCachedMedia(url, { kind: "image", fileId: "russian" }, 1, ["ru", "en"]);
	setCachedMedia(url, { kind: "image", fileId: "english" }, 1, ["en", "ru"]);
	expect(getCachedMedia(url, 1, ["ru", "en"])).toEqual({
		kind: "image",
		fileId: "russian",
	});
	expect(getCachedMedia(url, 1, ["en", "ru"])).toEqual({
		kind: "image",
		fileId: "english",
	});
	expect(getCachedMedia(url, 1)).toEqual(null);
	deleteCachedMedia(url, 1, ["ru", "en"]);
	deleteCachedMedia(url, 1, ["en", "ru"]);
});
