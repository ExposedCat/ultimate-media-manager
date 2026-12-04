import { assert, assertEquals, assertRejects } from "jsr:@std/assert@^1";
import { Bot, InputFile } from "grammy";
import { createTelegramFetch } from "../src/config/telegram-fetch.ts";

Deno.test("createTelegramFetch streams JSON and multipart uploads through Deno fetch and propagates aborts", async () => {
	const received: Array<{
		path: string;
		contentType: string;
		connection: string | null;
		bytes: number;
	}> = [];
	const server = Deno.serve({ port: 0, onListen() {} }, async (request) => {
		const path = new URL(request.url).pathname;
		if (path.endsWith("/getUpdates")) {
			await new Promise((resolve) => setTimeout(resolve, 1_000));
		}
		const body = await request.arrayBuffer();
		received.push({
			path,
			contentType: request.headers.get("content-type") ?? "",
			connection: request.headers.get("connection"),
			bytes: body.byteLength,
		});
		return Response.json({ ok: true, result: { path } });
	});

	const telegramFetch = createTelegramFetch();
	try {
		const bot = new Bot("123:test", {
			client: {
				apiRoot: `http://127.0.0.1:${server.addr.port}`,
				baseFetchConfig: {},
				fetch: telegramFetch.fetch,
			},
		});

		await bot.api.raw.getMe();
		await bot.api.raw.sendPhoto({
			chat_id: 1,
			photo: new InputFile(new Uint8Array([1, 2, 3, 4, 5]), "sample.jpg"),
		});

		assertEquals(received.length, 2);
		assertEquals(received[0].path, "/bot123:test/getMe");
		assertEquals(received[0].contentType, "application/json");
		assertEquals(received[1].path, "/bot123:test/sendPhoto");
		assert(received[1].contentType.startsWith("multipart/form-data;"));
		assert(received[1].bytes > 5);

		const abortController = new AbortController();
		setTimeout(() => abortController.abort(), 30);
		await assertRejects(() =>
			bot.api.raw.getUpdates(
				{},
				abortController.signal as unknown as Parameters<
					typeof bot.api.raw.getUpdates
				>[1],
			),
		);
	} finally {
		telegramFetch.close();
		await server.shutdown();
	}
});
