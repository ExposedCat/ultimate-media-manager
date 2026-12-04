import { expect, test } from "bun:test";
import { sendRichMessageWithFallback } from "../src/services/rich-message-send.ts";
import {
	type RichMessageData,
	buildRichMessage,
} from "../src/services/rich-message.ts";

for (const sourceType of ["twitter", "reddit"] as const) {
	test(`${sourceType} send retries preserve the post and stop at the first successful reduction`, async () => {
		for (const failures of [0, 1, 2, 3, 4]) {
			const original: RichMessageData<string> = {
				sourceType,
				baseHtml: "Sender shared this post with comments",
				baseHtmlWithoutComments: "Sender shared this post",
				captionEnabled: true,
				media: [
					{ kind: "image", media: "root" },
					{ kind: "video", media: "quote-or-root" },
					{ kind: "image", media: "last-comment" },
				],
				metadata: {
					text: "Root text",
					mediaCount: sourceType === "twitter" ? 1 : 2,
					...(sourceType === "twitter" && {
						quotedPost: { text: "Quoted text", mediaCount: 1 },
					}),
					comments: Array.from({ length: 20 }, (_, i) => ({
						text: `Comment ${i + 1}`,
						mediaCount: i === 19 ? 1 : 0,
					})),
				},
			};
			const snapshot = structuredClone(original);
			const counts: number[] = [];
			const sent = await sendRichMessageWithFallback(original, async (data) => {
				const count = data.metadata?.comments?.length ?? 0;
				counts.push(count);
				expect(data.captionEnabled).toEqual(true);
				expect(data.metadata?.text).toEqual("Root text");
				expect(data.metadata?.quotedPost).toEqual(original.metadata?.quotedPost);
				expect(data.metadata?.comments).toEqual(original.metadata?.comments?.slice(0, count));
				expect(data.media.map((item) => item.media)).toEqual(count === 20
						? ["root", "quote-or-root", "last-comment"]
						: ["root", "quote-or-root"]);
				const message = buildRichMessage(data);
				expect(message.html?.includes("with comments")).toEqual(count > 0);
				expect(message.html?.includes("Root text")).toEqual(true);
				if (counts.length <= failures) {
					throw {
						error_code: 400,
						description: "Bad Request: can't parse entities",
					};
				}
				return "sent";
			});
			expect(sent).toEqual("sent");
			expect(counts).toEqual([20, 19, 18, 10, 0].slice(0, failures + 1));
			expect(original).toEqual(snapshot);
		}
	});
}

test("comment retries round down, skip duplicate counts and propagate the last send error", async () => {
	for (const [count, expected] of [
		[10, [10, 9, 5, 0]],
		[1, [1, 0]],
		[0, [0]],
	] as const) {
		const counts: number[] = [];
		await expect(sendRichMessageWithFallback(
					{
						sourceType: "twitter",
						baseHtml: "Sender",
						captionEnabled: false,
						media: [],
						metadata: {
							comments: Array.from({ length: count }, () => ({
								text: "reply",
							})),
						},
					},
					async (data) => {
						counts.push(data.metadata?.comments?.length ?? 0);
						const error = new Error(`send failed at ${counts.at(-1)} comments`);
						throw Object.assign(error, {
							error_code: 400,
							description: "Bad Request: can't parse entities",
						});
					},
				)).rejects.toThrow("send failed at 0 comments");
		expect(counts).toEqual([...expected]);
	}
});

test("comment fallback never resends after uncertain delivery or unrelated rejections", async () => {
	for (const error of [
		{ error_code: 504, description: "Gateway Timeout" },
		{ error_code: 500, description: "Internal Server Error" },
		{ error_code: 403, description: "Forbidden" },
		{ error_code: 429, description: "Too Many Requests" },
		{ error_code: 400, description: "Bad Request: VIDEO_FILE_INVALID" },
		new Error("Network request failed"),
	]) {
		let attempts = 0;
		let caught: unknown;
		try {
			await sendRichMessageWithFallback(
				{
					sourceType: "twitter",
					baseHtml: "Sender",
					captionEnabled: true,
					media: [{ kind: "video", media: "video" }],
					metadata: {
						comments: Array.from({ length: 20 }, () => ({ text: "reply" })),
					},
				},
				async () => {
					attempts++;
					throw error;
				},
			);
		} catch (error) {
			caught = error;
		}
		expect(caught).toEqual(error);
		expect(attempts).toEqual(1);
	}
});
