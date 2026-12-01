import { assertEquals } from "jsr:@std/assert@^1";
import type { PostfetchResult } from "@postfetch/core";

import {
	POSTFETCH_MAX_BYTES,
	toCaptionMeta,
} from "../src/services/postfetch.ts";

Deno.test("requests media within the 50 MB Postfetch budget", () => {
	assertEquals(POSTFETCH_MAX_BYTES, 50_000_000);
});

Deno.test("preserves nested X metadata and media ownership", () => {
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
			author: { handle: "outer", name: "Outer Name" },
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

	assertEquals(toCaptionMeta(result), {
		postId: result.id,
		replyToId: undefined,
		title: undefined,
		text: "Outer text",
		authorHandle: "outer",
		authorName: "Outer Name",
		authorVerified: undefined,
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

Deno.test("maps parent metadata and dates without assigning reply media to it", () => {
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
	assertEquals(meta?.createdAt, "2020-07-03T07:20:31.000Z");
	assertEquals(meta?.parentPost?.text, "Parent");
	assertEquals(meta?.isComment, true);
	assertEquals(meta?.parentPost?.authorVerified, true);
	assertEquals(meta?.parentPost?.createdAt, "2020-07-02T17:07:02.000Z");
	assertEquals(meta?.parentPost?.mediaCount, 0);
});

Deno.test("identifies an X reply from its parent ID even without parent text", () => {
	const result: PostfetchResult = {
		platform: "twitter",
		id: "123",
		archiveFilename: "x.zip",
		items: [],
		comments: [],
		metadata: { text: "Reply", extra: { replyToId: "122" } },
	};
	assertEquals(toCaptionMeta(result)?.isComment, true);
});

Deno.test("preserves Threads metadata, quoted post ownership, and reply flags", () => {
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

	assertEquals(toCaptionMeta(result), {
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
