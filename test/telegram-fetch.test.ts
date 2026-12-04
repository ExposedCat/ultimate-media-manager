import { expect, test } from "bun:test";
import { Bot, InputFile } from "grammy";
import { createTelegramFetch } from "../src/config/telegram-fetch.ts";

test("createTelegramFetch streams JSON and multipart uploads through Bun fetch and propagates aborts", async () => {
	const received: Array<{
		path: string;
		contentType: string;
		connection: string | null;
		bytes: number;
	}> = [];
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path.endsWith("/getUpdates")) {
				await Bun.sleep(1_000);
			}
			const body = await request.arrayBuffer();
			received.push({
				path,
				contentType: request.headers.get("content-type") ?? "",
				connection: request.headers.get("connection"),
				bytes: body.byteLength,
			});
			return Response.json({ ok: true, result: { path } });
		},
	});

	const telegramFetch = createTelegramFetch();
	try {
		const bot = new Bot("123:test", {
			client: {
				apiRoot: `http://127.0.0.1:${server.port}`,
				baseFetchConfig: {},
				fetch: telegramFetch.fetch,
			},
		});

		await bot.api.raw.getMe();
		await bot.api.raw.sendPhoto({
			chat_id: 1,
			photo: new InputFile(new Uint8Array([1, 2, 3, 4, 5]), "sample.jpg"),
		});

		expect(received.length).toBe(2);
		expect(received[0].path).toBe("/bot123:test/getMe");
		expect(received[0].contentType).toBe("application/json");
		expect(received[1].path).toBe("/bot123:test/sendPhoto");
		expect(received[1].contentType.startsWith("multipart/form-data;")).toBe(
			true,
		);
		expect(received[1].bytes).toBeGreaterThan(5);

		const abortController = new AbortController();
		setTimeout(() => abortController.abort(), 30);
		await expect(
			bot.api.raw.getUpdates(
				{},
				abortController.signal as unknown as Parameters<
					typeof bot.api.raw.getUpdates
				>[1],
			),
		).rejects.toThrow();
	} finally {
		await server.stop();
	}
});
