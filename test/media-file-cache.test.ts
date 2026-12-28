import { expect, test } from "bun:test";

import {
	deleteCachedMedia,
	getCachedMedia,
	getCachedMediaFromRichMessage,
	normalizeMediaCacheUrl,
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
		expect(
			getCachedMedia(url, { slideshowDelay: 1, languages: [] }),
		).toEqual({ kind: "video", fileId: "x-video" });
	} finally {
		deleteCachedMedia(url);
	}
});

test("original language queries avoid translated entries and isolate undetermined originals", () => {
	const translatedUrl = "https://x.com/i/status/translated-vs-original";
	const undUrl = "https://x.com/i/status/und-original";
	try {
		setCachedMedia(
			translatedUrl,
			{ kind: "image", fileId: "translated-en" },
			{ languages: ["en"] },
		);
		expect(
			getCachedMedia(translatedUrl, { slideshowDelay: 1, languages: [] }),
		).toEqual(null);

		setCachedMedia(
			translatedUrl,
			{ kind: "image", fileId: "original-ja" },
			{ untranslatedLanguages: ["ja"] },
		);
		expect(
			getCachedMedia(translatedUrl, { slideshowDelay: 1, languages: [] }),
		).toEqual({ kind: "image", fileId: "original-ja" });
		expect(
			getCachedMedia(translatedUrl, { slideshowDelay: 1, languages: ["ja"] }),
		).toEqual({ kind: "image", fileId: "original-ja" });
		expect(
			getCachedMedia(translatedUrl, { slideshowDelay: 1, languages: ["en"] }),
		).toEqual({ kind: "image", fileId: "translated-en" });

		setCachedMedia(
			undUrl,
			{ kind: "image", fileId: "und-orig" },
			{ languages: [] },
		);
		expect(getCachedMedia(undUrl, { slideshowDelay: 1, languages: [] })).toEqual(
			{ kind: "image", fileId: "und-orig" },
		);
		expect(
			getCachedMedia(undUrl, { slideshowDelay: 1, languages: ["en"] }),
		).toEqual(null);
	} finally {
		deleteCachedMedia(translatedUrl);
		deleteCachedMedia(undUrl);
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

test("normalizeMediaCacheUrl strips tracking params while preserving content params", () => {
	expect(
		normalizeMediaCacheUrl(
			"https://www.instagram.com/reel/abc/?igsh=xyz123&utm_source=ig_web_copy_link",
		),
	).toEqual("https://www.instagram.com/reel/abc");
	expect(
		normalizeMediaCacheUrl(
			"https://www.instagram.com/p/abc/?img_index=2&igsh=xyz",
		),
	).toEqual("https://www.instagram.com/p/abc?img_index=2");
	expect(
		normalizeMediaCacheUrl("https://x.com/user/status/12345?s=46&t=abcdef"),
	).toEqual("https://x.com/user/status/12345");
	expect(
		normalizeMediaCacheUrl(
			"https://www.youtube.com/watch?v=abc123&si=trackme&t=30",
		),
	).toEqual("https://www.youtube.com/watch?t=30&v=abc123");

	const base = "https://x.com/user/status/99999";
	try {
		setCachedMedia(`${base}?s=20&t=first`, { kind: "image", fileId: "f1" });
		expect(getCachedMedia(`${base}?s=46&t=second`)?.kind).toEqual("image");
	} finally {
		deleteCachedMedia(base);
	}
});
