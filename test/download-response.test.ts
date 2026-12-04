import { expect, test } from "bun:test";
import type { PostCaptionMeta } from "../src/services/caption.ts";
import {
	buildDownloadResponseBaseText,
	responseMediaKind,
} from "../src/services/download-response.ts";
import type { CustomContext } from "../src/types/context.ts";

const ctx = {
	i18n: {
		t(key: string, values: Record<string, unknown>) {
			return key === "promoCaption"
				? values.viewUrl
				: `shared this ${values.kind}`;
		},
	},
} as unknown as CustomContext;
const data = {
	sourceType: "twitter" as const,
	url: "https://x.com/a/status/1",
	userId: 42,
	userName: "Sender",
};
test("attribution describes shared X replies and actual attached comments", () => {
	for (const [meta, expected] of [
		[{}, "image"],
		[{ isComment: true }, "image comment"],
		[{ comments: [{ text: "Reply" }] }, "image with comments"],
		[
			{ isComment: true, comments: [{ text: "Reply" }] },
			"image comment with comments",
		],
		[{ comments: [] }, "image"],
	] as Array<[PostCaptionMeta, string]>) {
		expect(buildDownloadResponseBaseText(
				ctx,
				{ ...data, comments: 5 },
				"image",
				undefined,
				meta,
			)).toEqual(`shared this ${expected}`);
	}
	expect(buildDownloadResponseBaseText(ctx, data, null, undefined, {
			isComment: true,
		})).toEqual("shared this post comment");
	expect(buildDownloadResponseBaseText(
			ctx,
			{ ...data, sourceType: "reddit" },
			"video",
			undefined,
			{ comments: [{ text: "Reply" }] },
		)).toEqual("shared this video with comments");
	expect(buildDownloadResponseBaseText(
			ctx,
			{ ...data, sourceType: "threads" },
			"image",
			undefined,
			{ isComment: true, comments: [{ text: "Reply" }] },
		)).toEqual("shared this image comment with comments");
	expect(responseMediaKind("threads", {
			kind: "images",
			items: [
				{ kind: "video", fileId: "root" },
				{ kind: "image", fileId: "quoted" },
			],
			metadata: { mediaCount: 1 },
		})).toEqual("video");
});

test("Reddit attribution counts root media separately from comment attachments", () => {
	expect(responseMediaKind("reddit", {
			kind: "image",
			fileId: "comment",
			metadata: { mediaCount: 0 },
		})).toEqual(null);
	expect(responseMediaKind("reddit", {
			kind: "images",
			items: [
				{ kind: "video", fileId: "root" },
				{ kind: "image", fileId: "comment" },
			],
			metadata: { mediaCount: 1 },
		})).toEqual("video");
});

test("Instagram attribution removes rpxt and preserves other query parameters", () => {
	const linkContext = {
		i18n: {
			t(key: string, values: Record<string, unknown>) {
				return key === "promoCaption" ? values.viewUrl : values.postUrl;
			},
		},
	} as unknown as CustomContext;
	for (const kind of ["video", null] as const) {
		expect(buildDownloadResponseBaseText(
				linkContext,
				{
					...data,
					sourceType: "instagram",
					url: "https://www.instagram.com/reel/abc/?rpxt=sender&foo=bar&rpxt=other#fragment",
				},
				kind,
			)).toEqual("https://www.instagram.com/reel/abc/?foo=bar#fragment");
	}
	expect(buildDownloadResponseBaseText(
			linkContext,
			{
				...data,
				url: "https://x.com/a/status/1?rpxt=keep",
			},
			"video",
		)).toEqual("https://x.com/a/status/1?rpxt=keep");
});
