import { expect, test } from "bun:test";
import { HttpError } from "grammy";
import { telegramApiRetry } from "../src/config/api-retry.ts";

test("Telegram server errors never repeat a possibly delivered rich message", async () => {
	for (const code of [500, 502, 503, 504]) {
		let attempts = 0;
		const response = {
			ok: false as const,
			error_code: code,
			description: "Server error",
		};
		const result = await telegramApiRetry()(
			async () => {
				attempts++;
				return response;
			},
			"sendRichMessage",
			{ chat_id: 42, rich_message: { html: "video" } },
		);
		expect(result).toBe(response);
		expect(attempts).toEqual(1);
	}
});

test("Telegram network errors never repeat a possibly delivered rich message", async () => {
	let attempts = 0;
	const error = new HttpError(
		"Connection closed after upload",
		new Error("reset"),
	);
	await expect(
		telegramApiRetry()(
			async () => {
				attempts++;
				throw error;
			},
			"sendRichMessage",
			{ chat_id: 42, rich_message: { html: "video" } },
		),
	).rejects.toBe(error);
	expect(attempts).toEqual(1);
});

test("Telegram rate-limit rejections still retry with a bounded attempt count", async () => {
	let attempts = 0;
	const response = {
		ok: false as const,
		error_code: 429,
		description: "Too Many Requests",
		parameters: { retry_after: 0 },
	};
	const result = await telegramApiRetry()(
		async () => {
			attempts++;
			return response;
		},
		"sendRichMessage",
		{ chat_id: 42, rich_message: { html: "video" } },
	);
	expect(result).toBe(response);
	expect(attempts).toEqual(6);
});
