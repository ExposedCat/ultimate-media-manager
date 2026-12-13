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
				{ slideshowDelay: delay },
			);
		}
		for (const delay of [0, 1, 10]) {
			expect(
				getCachedMedia(url.slice(0, -1), {
					slideshowDelay: delay,
					languages: ["ru", "en"],
				}),
			).toEqual({
				kind: delay === 0 ? "image" : "video",
				fileId: `delay-${delay}`,
			});
		}
		expect(getCachedMedia(url, { slideshowDelay: 5 })).toEqual(null);
		deleteCachedMedia(url, { slideshowDelay: 1 });
		expect(getCachedMedia(url, { slideshowDelay: 1 })).toEqual(null);
		expect(getCachedMedia(url, { slideshowDelay: 10 })?.kind).toEqual("video");
	} finally {
		deleteCachedMedia(url);
	}
});

test("non-slideshow media is shared across different slideshowDelay and languages settings", () => {
	const url = "https://www.instagram.com/reel/shared-media/";
	try {
		setCachedMedia(url, { kind: "video", fileId: "reel-video" });
		expect(
			getCachedMedia(url, { slideshowDelay: 0, languages: ["en"] }),
		).toEqual({ kind: "video", fileId: "reel-video" });
		expect(
			getCachedMedia(url, { slideshowDelay: 3, languages: ["ru", "en"] }),
		).toEqual({ kind: "video", fileId: "reel-video" });
		expect(
			getCachedMedia(url, { slideshowDelay: 1, languages: ["de"] }),
		).toEqual({ kind: "video", fileId: "reel-video" });
	} finally {
		deleteCachedMedia(url);
	}
});

test("untranslated Twitter media matches any language list allowing its source languages", () => {
	const url = "https://x.com/DataChaz/status/2131840654187835701";
	try {
		setCachedMedia(
			url,
			{ kind: "video", fileId: "x-video" },
			{ untranslatedLanguages: ["en"] },
		);
		expect(
			getCachedMedia(url, { slideshowDelay: 1, languages: ["en"] }),
		).toEqual({ kind: "video", fileId: "x-video" });
		expect(
			getCachedMedia(url, { slideshowDelay: 3, languages: ["ru", "en"] }),
		).toEqual({ kind: "video", fileId: "x-video" });
		expect(
			getCachedMedia(url, { slideshowDelay: 1, languages: ["ru"] }),
		).toEqual(null);
	} finally {
		deleteCachedMedia(url);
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
	try {
		setCachedMedia(
			url,
			{ kind: "image", fileId: "russian" },
			{ languages: ["ru", "en"] },
		);
		setCachedMedia(
			url,
			{ kind: "image", fileId: "english" },
			{ languages: ["en", "ru"] },
		);
		expect(
			getCachedMedia(url, { slideshowDelay: 1, languages: ["ru", "en"] }),
		).toEqual({
			kind: "image",
			fileId: "russian",
		});
		expect(
			getCachedMedia(url, { slideshowDelay: 5, languages: ["en", "ru"] }),
		).toEqual({
			kind: "image",
			fileId: "english",
		});
		expect(getCachedMedia(url, { slideshowDelay: 1 })).toEqual(null);
	} finally {
		deleteCachedMedia(url);
	}
});
