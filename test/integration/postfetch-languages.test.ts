import { expect, test } from "bun:test";
import { Api, Bot, Context } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { setupControllers } from "../../src/config/bot.ts";
import { DEFAULT_SETTINGS } from "../../src/services/chat.ts";
import { deleteCachedMedia } from "../../src/services/media-file-cache.ts";
import { downloadMatchedUrl } from "../../src/services/url-download.ts";
import type { CustomContext } from "../../src/types/context.ts";
import { BOT_USER as botInfo } from "../helpers.ts";

test("chat languages reach X resolution and the final rich caption", async () => {
	const originalFetch = globalThis.fetch;
	const id = "1234567890";
	const url = `https://x.com/i/status/${id}`;
	try {
		for (const [languages, expected, targets] of [
			[["en", "ru"], "Привет", []],
			[["de"], "Hello", ["de", "en"]],
			[["en"], "Hello", ["en"]],
		] as [string[], string, string[]][]) {
			const requests: string[] = [];
			globalThis.fetch = ((input) => {
				const target = String(input);
				if (target.includes("syndication"))
					return Promise.resolve(
						Response.json({ id_str: id, lang: "ru", text: "Привет" }),
					);
				const language = target.split("/").at(-1) ?? "";
				requests.push(language);
				return Promise.resolve(
					Response.json({
						code: 200,
						tweet: {
							id,
							lang: "ru",
							translation:
								language === "en"
									? { text: "Hello", target_lang: "en", source_lang: "ru" }
									: null,
						},
					}),
				);
			}) as typeof fetch;
			const sent: InputRichMessage[] = [];
			const ctx = {
				from: { id: 42, first_name: "Tester" },
				objects: { chat: { settings: { ...DEFAULT_SETTINGS, languages } } },
				telemetry: { event() {} },
				i18n: { t: () => "Sender" },
				replyWithRichMessage: (message: InputRichMessage) => {
					sent.push(message);
					return {};
				},
			} as unknown as CustomContext;
			expect(await downloadMatchedUrl(ctx, url)).toEqual(true);
			expect(sent[0].html ?? "").toContain(expected);
			expect(requests).toEqual(targets);
		}
	} finally {
		globalThis.fetch = originalFetch;
		deleteCachedMedia(url);
	}
});

test("per-link language and original flags override chat settings in either order with comments", async () => {
	const originalFetch = globalThis.fetch;
	const id = "1234567891";
	const url = `https://x.com/i/status/${id}`;
	try {
		const cases: Array<{
			chatLanguages: string[];
			text: string;
			expectedText: string;
			expectedComment?: string;
			expectedTargets: string[];
		}> = [
			{
				chatLanguages: ["en", "ru"],
				text: `${url} en`,
				expectedText: "Hello",
				expectedTargets: ["en"],
			},
			{
				chatLanguages: ["en", "ru"],
				text: `${url} 2 en`,
				expectedText: "Hello",
				expectedComment: "Translated reply",
				expectedTargets: ["en", "en"],
			},
			{
				chatLanguages: ["en", "ru"],
				text: `${url} en 2`,
				expectedText: "Hello",
				expectedComment: "Translated reply",
				expectedTargets: ["en", "en"],
			},
			{
				chatLanguages: ["en"],
				text: `${url} original`,
				expectedText: "Привет",
				expectedTargets: [],
			},
			{
				chatLanguages: ["en"],
				text: `${url} 2 original`,
				expectedText: "Привет",
				expectedComment: "Ответ",
				expectedTargets: [],
			},
			{
				chatLanguages: ["en"],
				text: `${url} original 2`,
				expectedText: "Привет",
				expectedComment: "Ответ",
				expectedTargets: [],
			},
		];

		for (const testCase of cases) {
			deleteCachedMedia(url);
			const targets: string[] = [];
			globalThis.fetch = ((input) => {
				const target = String(input);
				if (target.includes("syndication")) {
					return Promise.resolve(
						Response.json({ id_str: id, lang: "ru", text: "Привет" }),
					);
				}
				if (target.includes("/2/conversation/")) {
					return Promise.resolve(
						Response.json({
							code: 200,
							replies: [
								{
									id: "999",
									lang: "ru",
									text: "Ответ",
									author: { screen_name: "reader" },
									replying_to: { status: id },
								},
							],
						}),
					);
				}
				const parts = target.split("/");
				const language = parts.at(-1) ?? "";
				const tweetId = parts.at(-2) ?? id;
				targets.push(language);
				return Promise.resolve(
					Response.json({
						code: 200,
						tweet: {
							id: tweetId,
							lang: "ru",
							translation:
								language === "en"
									? {
											text: tweetId === "999" ? "Translated reply" : "Hello",
											target_lang: "en",
											source_lang: "ru",
										}
									: null,
						},
					}),
				);
			}) as typeof fetch;
			const sent: InputRichMessage[] = [];
			const ctx = {
				from: { id: 42, first_name: "Tester" },
				msg: {
					text: testCase.text,
					entities: [{ type: "url", offset: 0, length: url.length }],
				},
				objects: {
					chat: {
						settings: {
							...DEFAULT_SETTINGS,
							languages: testCase.chatLanguages,
						},
					},
				},
				telemetry: { event() {} },
				i18n: { t: () => "Sender" },
				replyWithRichMessage: (message: InputRichMessage) => {
					sent.push(message);
					return {};
				},
			} as unknown as CustomContext;
			expect(await downloadMatchedUrl(ctx, url)).toEqual(true);
			expect(sent[0].html ?? "").toContain(testCase.expectedText);
			if (testCase.expectedComment) {
				expect(sent[0].html ?? "").toContain(testCase.expectedComment);
			}
			expect(targets).toEqual(testCase.expectedTargets);
		}
	} finally {
		globalThis.fetch = originalFetch;
		deleteCachedMedia(url);
	}
});

test("original flag bypasses cached translation and cleans up standalone link messages", async () => {
	const originalFetch = globalThis.fetch;
	const id = "1234567892";
	const url = `https://x.com/i/status/${id}`;
	const bot = new Bot<CustomContext>("test");
	setupControllers(bot);
	let fetches = 0;

	globalThis.fetch = ((input) => {
		const target = String(input);
		fetches++;
		if (target.includes("syndication")) {
			return Promise.resolve(
				Response.json({
					id_str: id,
					lang: "ru",
					text: "Привет",
					mediaDetails: [
						{
							type: "photo",
							media_url_https: "https://pbs.twimg.com/media/photo.jpg",
						},
					],
				}),
			);
		}
		if (target.includes("pbs.twimg.com")) {
			return Promise.resolve(new Response(Uint8Array.of(255, 216, 255, 217)));
		}
		return Promise.resolve(
			Response.json({
				code: 200,
				tweet: {
					id,
					lang: "ru",
					translation: { text: "Hello", target_lang: "en", source_lang: "ru" },
				},
			}),
		);
	}) as typeof fetch;

	try {
		const runMessage = async (
			text: string,
			replyTo?: { text: string; url: string },
		) => {
			const calls: string[] = [];
			const sentHtml: string[] = [];
			const api = new Api("test", {
				fetch: async (input: URL | string, init?: RequestInit) => {
					const method = String(input).split("/").pop() ?? "";
					calls.push(method);
					if (method === "sendRichMessage" && init?.body) {
						const body = init.body;
						if (typeof body === "string") {
							const parsed = JSON.parse(body) as {
								rich_message?: { html?: string };
							};
							sentHtml.push(parsed.rich_message?.html ?? "");
						} else {
							const form = await new Request("https://api.test", {
								method: "POST",
								body,
								headers: init.headers,
							}).formData();
							const raw = form.get("rich_message");
							if (typeof raw === "string") {
								const parsed = JSON.parse(raw) as { html?: string };
								sentHtml.push(parsed.html ?? "");
							}
						}
						return Response.json({
							ok: true,
							result: {
								rich_message: {
									blocks: [
										{ type: "photo", photo: [{ file_id: `file-${fetches}` }] },
									],
								},
							},
						});
					}
					return Response.json({ ok: true, result: true });
				},
			});

			const entities: Array<
				| { type: "url"; offset: number; length: number }
				| { type: "bot_command"; offset: number; length: number }
				| { type: "mention"; offset: number; length: number }
			> = [];
			if (text.startsWith("/download")) {
				entities.push({
					type: "bot_command",
					offset: 0,
					length: "/download".length,
				});
			}
			const mention = `@${botInfo.username}`;
			const mentionIndex = text.indexOf(mention);
			if (mentionIndex >= 0) {
				entities.push({
					type: "mention",
					offset: mentionIndex,
					length: mention.length,
				});
			}
			const urlIndex = text.indexOf(url);
			if (urlIndex >= 0) {
				entities.push({ type: "url", offset: urlIndex, length: url.length });
			}

			const ctx = new Context(
				{
					update_id: 1,
					message: {
						message_id: 2,
						date: 0,
						chat: { id: -42, type: "group", title: "Group" },
						from: { id: 42, is_bot: false, first_name: "User" },
						text,
						entities,
						...(replyTo && {
							reply_to_message: {
								message_id: 1,
								date: 0,
								chat: { id: -42, type: "group", title: "Group" },
								from: { id: 99, is_bot: false, first_name: "Author" },
								reply_to_message: undefined,
								text: replyTo.text,
								entities: [
									...(replyTo.text.includes("https://example.com")
										? [
												{
													type: "url" as const,
													offset: replyTo.text.indexOf("https://example.com"),
													length: "https://example.com".length,
												},
											]
										: []),
									{
										type: "url" as const,
										offset: replyTo.text.indexOf(replyTo.url),
										length: replyTo.url.length,
									},
								],
							},
						}),
					},
				},
				api,
				botInfo,
			) as CustomContext;
			Object.assign(ctx, {
				i18n: { t: (key: string) => key },
				telemetry: { event() {} },
				objects: {
					chat: {
						settings: { ...DEFAULT_SETTINGS, languages: ["en"], cleanup: true },
					},
				},
			});
			await bot.middleware()(ctx, () => Promise.resolve());
			return { calls, html: sentHtml[0] ?? "" };
		};

		const translated = await runMessage(url);
		expect(translated.html).toContain("Hello");
		expect(translated.calls).toContain("deleteMessage");
		const fetchesAfterTranslated = fetches;

		const original = await runMessage(`${url} original`);
		expect(original.html).toContain("Привет");
		expect(original.calls).toContain("deleteMessage");
		expect(fetches).toBeGreaterThan(fetchesAfterTranslated);
		const fetchesAfterOriginal = fetches;

		const cachedOriginal = await runMessage("/download original", {
			text: url,
			url,
		});
		expect(cachedOriginal.html).toContain("Привет");
		expect(fetches).toEqual(fetchesAfterOriginal);

		const cachedOriginalMention = await runMessage(
			`@${botInfo.username} original`,
			{ text: url, url },
		);
		expect(cachedOriginalMention.html).toContain("Привет");
		expect(fetches).toEqual(fetchesAfterOriginal);

		const cachedTranslated = await runMessage("/download en", {
			text: url,
			url,
		});
		expect(cachedTranslated.html).toContain("Hello");
		expect(fetches).toEqual(fetchesAfterOriginal);

		const mentionAtEnd = await runMessage(`original @${botInfo.username}`, {
			text: `See https://example.com and ${url}`,
			url,
		});
		expect(mentionAtEnd.html).toContain("Привет");
		expect(fetches).toEqual(fetchesAfterOriginal);

		const multiUrlDownloadReply = await runMessage("/download original", {
			text: `See https://example.com and ${url}`,
			url,
		});
		expect(multiUrlDownloadReply.html).toContain("Привет");
		expect(fetches).toEqual(fetchesAfterOriginal);
	} finally {
		globalThis.fetch = originalFetch;
		deleteCachedMedia(url);
	}
});

test("/download and @mention replies work on the bot's own rich_message with params in either order", async () => {
	const originalFetch = globalThis.fetch;
	const id = "1234567893";
	const url = `https://x.com/i/status/${id}`;
	const bot = new Bot<CustomContext>("test");
	setupControllers(bot);

	globalThis.fetch = ((input) => {
		const target = String(input);
		if (target.includes("syndication")) {
			return Promise.resolve(
				Response.json({ id_str: id, lang: "ru", text: "Привет" }),
			);
		}
		if (target.includes("/2/conversation/")) {
			return Promise.resolve(
				Response.json({
					code: 200,
					replies: [
						{
							id: "555",
							lang: "ru",
							text: "Ответ",
							author: { screen_name: "reader" },
							replying_to: { status: id },
						},
					],
				}),
			);
		}
		const parts = target.split("/");
		const language = parts.at(-1) ?? "";
		const tweetId = parts.at(-2) ?? id;
		return Promise.resolve(
			Response.json({
				code: 200,
				tweet: {
					id: tweetId,
					lang: "ru",
					translation:
						language === "en"
							? {
									text: tweetId === "555" ? "Translated reply" : "Hello",
									target_lang: "en",
									source_lang: "ru",
								}
							: null,
				},
			}),
		);
	}) as typeof fetch;

	try {
		for (const [text, expectedText, expectedComment] of [
			["/download original", "Привет", undefined],
			["/download 2 original", "Привет", "Ответ"],
			["/download original 2", "Привет", "Ответ"],
			[`@${botInfo.username} original`, "Привет", undefined],
			[`original @${botInfo.username}`, "Привет", undefined],
			[`@${botInfo.username} 2 en`, "Hello", "Translated reply"],
			[`en 2 @${botInfo.username}`, "Hello", "Translated reply"],
		] as const) {
			deleteCachedMedia(url);
			const sentHtml: string[] = [];
			const api = new Api("test", {
				fetch: async (input: URL | string, init?: RequestInit) => {
					const method = String(input).split("/").pop() ?? "";
					if (method === "sendRichMessage" && typeof init?.body === "string") {
						const parsed = JSON.parse(init.body) as {
							rich_message?: { html?: string };
						};
						sentHtml.push(parsed.rich_message?.html ?? "");
					}
					return Response.json({ ok: true, result: true });
				},
			});

			const entities: Array<
				| { type: "bot_command"; offset: number; length: number }
				| { type: "mention"; offset: number; length: number }
			> = [];
			if (text.startsWith("/download")) {
				entities.push({
					type: "bot_command",
					offset: 0,
					length: "/download".length,
				});
			}
			const mention = `@${botInfo.username}`;
			const mentionIndex = text.indexOf(mention);
			if (mentionIndex >= 0) {
				entities.push({
					type: "mention",
					offset: mentionIndex,
					length: mention.length,
				});
			}

			const ctx = new Context(
				{
					update_id: 1,
					message: {
						message_id: 3,
						date: 0,
						chat: { id: -42, type: "group", title: "Group" },
						from: { id: 77, is_bot: false, first_name: "Bob" },
						text,
						entities,
						reply_to_message: {
							message_id: 2,
							date: 0,
							chat: { id: -42, type: "group", title: "Group" },
							from: botInfo,
							reply_to_message: undefined,
							rich_message: {
								blocks: [
									{
										type: "paragraph",
										text: [
											"Quoted ",
											{
												type: "url",
												url: "https://x.com/other/status/999",
												text: "other",
											},
										],
									},
									{ type: "divider" },
									{
										type: "paragraph",
										text: [
											{ type: "url", url: "tg://user?id=42", text: "Alice" },
											" shared ",
											{ type: "url", url, text: "this post" },
										],
									},
								],
							},
						},
					},
				},
				api,
				botInfo,
			) as CustomContext;
			Object.assign(ctx, {
				i18n: {
					t: (key: string, values?: Record<string, unknown>) =>
						key === "viewOn" ? `${values?.userName} shared ${values?.kind}` : key,
				},
				telemetry: { event() {} },
				objects: {
					chat: {
						settings: { ...DEFAULT_SETTINGS, languages: ["en"] },
					},
				},
			});
			await bot.middleware()(ctx, () => Promise.resolve());
			expect(sentHtml).toHaveLength(1);
			expect(sentHtml[0]).toContain(expectedText);
			expect(sentHtml[0]).toContain("Bob shared");
			if (expectedComment) {
				expect(sentHtml[0]).toContain(expectedComment);
			}
		}
	} finally {
		globalThis.fetch = originalFetch;
		deleteCachedMedia(url);
	}
});
