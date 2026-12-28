import { expect, test } from "bun:test";
import type { PostfetchResult } from "@postfetch/core";

import { buildCacheScope, toCaptionMeta } from "../src/services/postfetch.ts";

test("preserves nested X metadata and media ownership", () => {
	const result: PostfetchResult = {
		comments: [],
		archiveFilename: "twitter_100.zip",
		id: "100",
		items: [
			{
				filename: "twitter_100_1.jpg",
				headers: {},
				id: "100",
				kind: "image",
				mime: "image/jpeg",
				platform: "twitter",
				url: "https://pbs.twimg.com/outer.jpg",
			},
			{
				filename: "twitter_90_1.mp4",
				headers: {},
				id: "90",
				kind: "video",
				mime: "video/mp4",
				platform: "twitter",
				url: "https://video.twimg.com/quoted.mp4",
			},
		],
		metadata: {
			text: "Outer text",
			author: {
				handle: "outer",
				name: "Outer Name",
				avatar: "https://pbs.twimg.com/profile_images/1/outer_200x200.jpg",
			},
			extra: {
				quotedTweet: {
					id: "90",
					metadata: {
						text: "Quoted text",
						author: { handle: "quoted", name: "Quoted Name" },
					},
				},
			},
		},
		platform: "twitter",
	};

	expect(toCaptionMeta(result)).toEqual({
		postId: result.id,
		replyToId: undefined,
		title: undefined,
		text: "Outer text",
		authorHandle: "outer",
		authorName: "Outer Name",
		authorVerified: undefined,
		authorAvatar: "https://pbs.twimg.com/profile_images/1/outer_200x200.jpg",
		createdAt: undefined,
		parentPost: undefined,
		likeCount: undefined,
		commentCount: undefined,
		mediaCount: 1,
		quotedPost: {
			postId: "90",
			replyToId: undefined,
			title: undefined,
			text: "Quoted text",
			authorHandle: "quoted",
			authorName: "Quoted Name",
			authorVerified: undefined,
			createdAt: undefined,
			parentPost: undefined,
			likeCount: undefined,
			commentCount: undefined,
			mediaCount: 1,
			quotedPost: undefined,
		},
	});
});

test("maps parent metadata and dates without assigning reply media to it", () => {
	const result: PostfetchResult = {
		comments: [],
		platform: "twitter",
		id: "100",
		archiveFilename: "twitter_100.zip",
		items: [],
		metadata: {
			text: "Reply",
			createdAt: "2020-07-03T07:20:31.000Z",
			extra: {
				lang: "en",
				...{
					parentTweet: {
						id: "90",
						metadata: {
							text: "Parent",
							author: { name: "Parent author", verified: true },
							createdAt: "2020-07-02T17:07:02.000Z",
						},
					},
				},
			},
		},
	};
	const meta = toCaptionMeta(result);
	expect(meta?.createdAt).toEqual("2020-07-03T07:20:31.000Z");
	expect(meta?.parentPost?.text).toEqual("Parent");
	expect(meta?.isComment).toEqual(true);
	expect(meta?.parentPost?.authorVerified).toEqual(true);
	expect(meta?.parentPost?.createdAt).toEqual("2020-07-02T17:07:02.000Z");
	expect(meta?.parentPost?.mediaCount).toEqual(0);
});

test("identifies an X reply from its parent ID even without parent text", () => {
	const result: PostfetchResult = {
		platform: "twitter",
		id: "123",
		archiveFilename: "x.zip",
		items: [],
		comments: [],
		metadata: { text: "Reply", extra: { replyToId: "122" } },
	};
	expect(toCaptionMeta(result)?.isComment).toEqual(true);
});

test("preserves Threads metadata, quoted post ownership, and reply flags", () => {
	const result = {
		platform: "threads",
		id: "Outer1",
		archiveFilename: "threads_Outer1.zip",
		comments: [],
		items: [
			{
				filename: "threads_Outer1.mp4",
				headers: {},
				id: "Outer1",
				kind: "video",
				mime: "video/mp4",
				platform: "threads",
				url: "https://cdn.test/outer.mp4",
			},
			{
				filename: "threads_Quoted1.jpg",
				headers: {},
				id: "Quoted1",
				kind: "image",
				mime: "image/jpeg",
				platform: "threads",
				url: "https://cdn.test/quoted.jpg",
			},
		],
		metadata: {
			text: "Outer Threads post",
			author: { handle: "outer", name: "Outer Name", verified: true },
			createdAt: "2026-11-26T21:50:01.000Z",
			extra: {
				isReply: true,
				quotedPost: {
					id: "Quoted1",
					metadata: {
						text: "Quoted Threads post",
						author: { handle: "quoted", name: "Quoted Name" },
					},
				},
			},
		},
	} as unknown as PostfetchResult;

	expect(toCaptionMeta(result)).toEqual({
		postId: "Outer1",
		title: undefined,
		text: "Outer Threads post",
		authorHandle: "outer",
		authorName: "Outer Name",
		authorVerified: true,
		createdAt: "2026-11-26T21:50:01.000Z",
		likeCount: undefined,
		commentCount: undefined,
		isComment: true,
		mediaCount: 1,
		quotedPost: {
			postId: "Quoted1",
			title: undefined,
			text: "Quoted Threads post",
			authorHandle: "quoted",
			authorName: "Quoted Name",
			authorVerified: undefined,
			createdAt: undefined,
			likeCount: undefined,
			commentCount: undefined,
			mediaCount: 1,
			quotedPost: undefined,
		},
	});
});

test("buildCacheScope only includes settings that affect the resolved media", () => {
	const base = {
		archiveFilename: "post.zip",
		comments: [],
		id: "1",
	};

	const igReel: PostfetchResult = {
		...base,
		platform: "instagram",
		items: [
			{
				filename: "reel.mp4",
				headers: {},
				id: "1",
				kind: "video",
				mime: "video/mp4",
				platform: "instagram",
				url: "https://cdn.test/reel.mp4",
			},
		],
		metadata: { text: "Reel" },
	};
	expect(
		buildCacheScope(igReel, { slideshowDelay: 3, languages: ["ru", "en"] }),
	).toEqual({});

	const tiktokSlideshow: PostfetchResult = {
		...base,
		platform: "tiktok",
		items: [
			{
				filename: "slide1.jpg",
				headers: {},
				id: "1",
				kind: "image",
				mime: "image/jpeg",
				platform: "tiktok",
				url: "https://cdn.test/1.jpg",
			},
			{
				filename: "audio.mp3",
				headers: {},
				id: "1",
				kind: "audio",
				mime: "audio/mpeg",
				platform: "tiktok",
				url: "https://cdn.test/audio.mp3",
			},
		],
		metadata: { text: "Slideshow" },
	};
	expect(
		buildCacheScope(tiktokSlideshow, {
			slideshowDelay: 3,
			languages: ["ru", "en"],
		}),
	).toEqual({ slideshowDelay: 3 });
	expect(
		buildCacheScope(tiktokSlideshow, {
			slideshowDelay: 0,
			languages: ["en"],
		}),
	).toEqual({ slideshowDelay: 0 });

	const untranslatedX: PostfetchResult = {
		...base,
		platform: "twitter",
		items: [
			{
				filename: "clip.mp4",
				headers: {},
				id: "1",
				kind: "video",
				mime: "video/mp4",
				platform: "twitter",
				url: "https://video.twimg.com/clip.mp4",
			},
		],
		metadata: {
			text: "English post",
			extra: {
				lang: "en",
				quotedTweet: {
					id: "2",
					metadata: { text: "Russian quote", extra: { lang: "ru" } },
				},
			},
		},
	};
	expect(
		buildCacheScope(untranslatedX, {
			slideshowDelay: 3,
			languages: ["ru", "en"],
		}),
	).toEqual({ untranslatedLanguages: ["en", "ru"] });

	const translatedX: PostfetchResult = {
		...base,
		platform: "twitter",
		items: [],
		metadata: {
			text: "Translated text",
			extra: { lang: "ja", translatedLang: "ru" },
		},
	};
	expect(
		buildCacheScope(translatedX, {
			slideshowDelay: 3,
			languages: ["ru", "en"],
		}),
	).toEqual({ languages: ["ru", "en"] });

	const originalX: PostfetchResult = {
		...base,
		platform: "twitter",
		items: [],
		metadata: {
			text: "日本語の投稿",
			extra: { lang: "ja" },
		},
	};
	expect(
		buildCacheScope(originalX, {
			slideshowDelay: 3,
			languages: [],
		}),
	).toEqual({ untranslatedLanguages: ["ja"] });

	const undOriginalX: PostfetchResult = {
		...base,
		platform: "twitter",
		items: [],
		metadata: {
			text: "Unknown lang text",
			extra: { lang: "und" },
		},
	};
	expect(
		buildCacheScope(undOriginalX, {
			slideshowDelay: 3,
			languages: [],
		}),
	).toEqual({ languages: [] });
});
