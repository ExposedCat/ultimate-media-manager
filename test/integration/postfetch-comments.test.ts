import { expect, test } from "bun:test";
import type { InputRichMessage } from "grammy/types";
import {
	deleteCachedMedia,
	getCachedMedia,
	setCachedMedia,
} from "../../src/services/media-file-cache.ts";
import { downloadWithPostfetch } from "../../src/services/postfetch.ts";
import { matchDownloadCommandInput } from "../../src/services/sources.ts";
import { downloadMatchedUrl } from "../../src/services/url-download.ts";
import type { CustomContext } from "../../src/types/context.ts";

const id = "2097547797444911520";
const url = `https://x.com/paularambles/status/${id}?s=20`;
const reply = (n: number, text = `reply-${n}`, media = false) => ({
	id: String(n),
	text,
	author: { screen_name: `reader${n}` },
	replying_to: { status: id },
	media: {
		all: media
			? [
					{ type: "photo", url: `https://pbs.twimg.com/comment-${n}.jpg` },
					{ type: "photo", url: `https://pbs.twimg.com/unused-${n}.jpg` },
				]
			: [],
	},
});

async function withResponses(
	replies: unknown[],
	run: (requests: string[]) => Promise<void>,
	failure?: "lookup" | "media",
) {
	const original = globalThis.fetch;
	const requests: string[] = [];
	globalThis.fetch = ((input) => {
		const target = String(input);
		requests.push(target);
		if (target.includes("syndication"))
			return Promise.resolve(Response.json({ id_str: id, text: "Root text" }));
		if (target.includes("/2/conversation/"))
			return Promise.resolve(
				failure === "lookup"
					? new Response(null, { status: 503 })
					: Response.json({ code: 200, replies }),
			);
		if (target.includes("pbs.twimg.com"))
			return Promise.resolve(
				new Response(Uint8Array.of(255, 216, 255, 217), {
					status: failure === "media" ? 403 : 200,
				}),
			);
		throw new Error(`Unexpected URL: ${target}`);
	}) as typeof fetch;
	try {
		await run(requests);
	} finally {
		globalThis.fetch = original;
	}
}

test("UMM parses the link count, bypasses the root cache, downloads reply media and renders comments", async () => {
	const sent: InputRichMessage[] = [];
	setCachedMedia(url, { kind: "image", fileId: "old-root-cache" });
	try {
		await withResponses(
			[
				reply(1, "a".repeat(250)),
				reply(2, "b".repeat(250)),
				reply(3, "with photo", true),
				reply(4, "d".repeat(10000)),
				reply(5),
				reply(6),
			],
			async (requests) => {
				const ctx = {
					from: { id: 42, first_name: "Tester" },
					telemetry: { event() {} },
					msg: { text: `Check this: ${url} 5, cool?` },
					i18n: { t: () => "Sender" },
					replyWithRichMessage(message: InputRichMessage) {
						sent.push(message);
						return {};
					},
				} as unknown as CustomContext;
				expect(await downloadMatchedUrl(ctx, url)).toEqual(true);
				expect(sent.length).toEqual(1);
				const html = sent[0].html ?? "";
				expect(html).toContain("Root text");
				expect(html).toContain("Comments");
				expect(html).toContain("d".repeat(10000));
				expect(html).toContain("reply-5");
				expect(html.includes("reply-6")).toEqual(false);
				expect(sent[0].media?.length).toEqual(1);
				expect(requests.some((request) => request.includes("comment-3.jpg"))).toEqual(true);
				expect(requests.some((request) => request.includes("unused-3.jpg"))).toEqual(false);
				expect(getCachedMedia(url)).toEqual({
					kind: "image",
					fileId: "old-root-cache",
				});
			},
		);
	} finally {
		deleteCachedMedia(url);
	}
});

test("scheme-less X links download with comments and normalized attribution", async () => {
	const inputUrl = url.replace("https://", "");
	for (const matcher of [undefined, matchDownloadCommandInput(inputUrl)]) {
		await withResponses([reply(1)], async (requests) => {
			const sent: InputRichMessage[] = [];
			const ctx = {
				from: { id: 42, first_name: "Tester" },
				telemetry: { event() {} },
				msg: {
					text: `${inputUrl} 1`,
					entities: [{ type: "url", offset: 0, length: inputUrl.length }],
				},
				i18n: {
					t: (_key: string, data: Record<string, unknown> = {}) =>
						String(data.postUrl ?? data.viewUrl ?? "Sender"),
				},
				replyWithRichMessage(message: InputRichMessage) {
					sent.push(message);
					return {};
				},
			} as unknown as CustomContext;
			expect(await downloadMatchedUrl(ctx, inputUrl, matcher)).toEqual(true);
			expect(sent.length).toEqual(1);
			expect(sent[0].html ?? "").toContain("Root text");
			expect(sent[0].html ?? "").toContain("reply-1");
			expect(sent[0].html ?? "").toContain(url);
			expect(requests.some((request) => request.includes("/2/conversation/"))).toEqual(true);
		});
	}
});

test("UMM drops overflow before downloading attachments", async () => {
	await withResponses(
		Array.from({ length: 20 }, (_, i) => reply(i + 1, `reply-${i + 1}`, true)),
		async (requests) => {
			const result = await downloadWithPostfetch(url, { comments: 20 });
			expect(result?.metadata?.comments?.length).toEqual(10);
			expect(requests.filter((request) => request.includes("pbs.twimg.com")).length).toEqual(10);
		},
	);
});

for (const failure of ["lookup", "media"] as const) {
	test(`UMM returns no comments and keeps the root on ${failure} failure`, async () => {
		await withResponses(
			[reply(1, "photo", true)],
			async () => {
				const result = await downloadWithPostfetch(url, { comments: 5 });
				expect(result?.type).toEqual("text");
				expect(result?.metadata?.text).toEqual("Root text");
				expect(result?.metadata?.comments).toEqual([]);
			},
			failure,
		);
	});
}

test("UMM accepts fewer comments than requested", async () => {
	await withResponses([reply(1)], async () => {
		const result = await downloadWithPostfetch(url, { comments: 10 });
		expect(result?.metadata?.comments?.length).toEqual(1);
	});
});

for (const guest of [false, true]) {
	for (const media of [false, true]) {
		test(`UMM retries ${guest ? "guest" : "chat"} ${media ? "media" : "text"} sending with fewer comments without downloading again`, async () => {
			await withResponses(
				Array.from({ length: 20 }, (_, i) =>
					reply(i + 1, `reply-${i + 1}`, media && i === 19),
				),
				async (requests) => {
					const messages: InputRichMessage[] = [];
					let uploads = 0;
					let firstRequests: string[] = [];
					const send = (message: InputRichMessage) => {
						messages.push(message);
						if (messages.length === 1) firstRequests = [...requests];
						else expect(requests).toEqual(firstRequests);
						if (messages.length < 5) {
							throw {
								error_code: 400,
								description: "Bad Request: can't parse entities",
							};
						}
						return {};
					};
					const ctx = {
						from: { id: 42, first_name: "Tester" },
						telemetry: { event() {} },
						msg: { text: `${url} 20` },
						...(guest && { guestMessage: {} }),
						i18n: {
							t(_key: string, values: Record<string, unknown>) {
								return `Sender shared this ${values.kind}`;
							},
						},
						replyWithRichMessage: send,
						answerGuestQuery(result: {
							input_message_content: { rich_message: InputRichMessage };
						}) {
							return send(result.input_message_content.rich_message);
						},
						api: {
							sendRichMessage() {
								uploads++;
								return {
									rich_message: {
										blocks: [
											{ type: "photo", photo: [{ file_id: "cached-comment" }] },
										],
									},
								};
							},
						},
					} as unknown as CustomContext;
					const prevCacheChat = Bun.env.CACHE_CHAT_ID;
					Bun.env.CACHE_CHAT_ID = "-100123";
					try {
						expect(await downloadMatchedUrl(ctx, url)).toEqual(true);
					} finally {
						if (prevCacheChat === undefined) delete Bun.env.CACHE_CHAT_ID;
						else Bun.env.CACHE_CHAT_ID = prevCacheChat;
					}
					expect(messages.map(
							(message) => (message.html?.match(/<blockquote>/g) ?? []).length,
						)).toEqual([20, 19, 18, 10, 0]);
					for (const message of messages)
						expect(message.html ?? "").toContain("Root text");
					expect(messages.map((message) => message.media?.length ?? 0)).toEqual(media ? [1, 0, 0, 0, 0] : [0, 0, 0, 0, 0]);
					expect(messages[0].html?.includes("with comments")).toEqual(true);
					expect(messages[4].html?.includes("with comments")).toEqual(false);
					expect(uploads).toEqual(guest && media ? 1 : 0);
					expect(requests.filter((request) => request.includes("/2/conversation/"))
							.length).toEqual(1);
					expect(requests.filter((request) => request.includes("pbs.twimg.com"))
							.length).toEqual(media ? 1 : 0);
				},
			);
		});
	}
}

test("Reddit link count fetches comment media and attributes the text post with comments", async () => {
	const original = globalThis.fetch;
	const redditUrl = "https://www.reddit.com/r/pics/comments/abc/title/";
	const messages: InputRichMessage[] = [];
	const requests: string[] = [];
	globalThis.fetch = ((input) => {
		const url = String(input);
		requests.push(url);
		if (url.includes("access_token"))
			return Promise.resolve(Response.json({ access_token: "test-token" }));
		if (url.includes("oauth.reddit.com/comments/"))
			return Promise.resolve(
				Response.json([
					{
						data: {
							children: [
								{
									data: {
										id: "abc",
										selftext: "Root",
										title: "Title",
										subreddit: "pics",
									},
								},
							],
						},
					},
					{
						data: {
							children: [
								{
									kind: "t1",
									data: {
										id: "c1",
										parent_id: "t3_abc",
										author: "reader",
										body: "![img](photo)",
										media_metadata: {
											photo: {
												m: "image/jpeg",
												s: { u: "https://preview.redd.it/photo.jpg" },
											},
										},
									},
								},
							],
						},
					},
				]),
			);
		if (url.includes("preview.redd.it"))
			return Promise.resolve(new Response(Uint8Array.of(255, 216, 255, 217)));
		throw new Error(`Unexpected URL: ${url}`);
	}) as typeof fetch;
	try {
		const ctx = {
			from: { id: 42, first_name: "Sender" },
			telemetry: { event() {} },
			msg: { text: `${redditUrl} 5` },
			i18n: {
				t(_key: string, data: Record<string, unknown>) {
					return `Sender shared this ${data.kind}`;
				},
			},
			replyWithRichMessage(message: InputRichMessage) {
				messages.push(message);
				return {};
			},
		} as unknown as CustomContext;
		expect(await downloadMatchedUrl(ctx, redditUrl)).toEqual(true);
		expect(requests.some((u) => u.includes("limit=5&depth=1&sort=top"))).toEqual(true);
		expect(messages[0].media?.length).toEqual(1);
		expect(messages[0].html ?? "").toContain("shared this post with comments");
		expect(messages[0].html ?? "").toContain("<blockquote>");
		expect(messages[0].html ?? "").toContain("reddit.com/user/reader");
	} finally {
		globalThis.fetch = original;
		deleteCachedMedia(redditUrl);
	}
});
