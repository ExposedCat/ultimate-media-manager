import { expect, test } from "bun:test";

import { downloadMediaForUrl } from "../src/services/download-media.ts";

async function withPostfetchResponse(
	tweet: object,
	mediaStatus: number,
	check: () => Promise<void>,
) {
	const originalFetch = globalThis.fetch;
	const originalSpawn = Bun.spawn;
	const originalSpawnSync = Bun.spawnSync;
	let commands = 0;
	globalThis.fetch = ((input: string | URL | Request) => {
		if (String(input).includes("cdn.syndication.twimg.com")) {
			return Promise.resolve(Response.json(tweet));
		}
		return Promise.resolve(
			new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), {
				status: mediaStatus,
				headers: { "content-length": "4" },
			}),
		);
	}) as typeof fetch;
	Bun.spawn = (() => {
		commands++;
		throw new Error("Unexpected external downloader");
	}) as typeof Bun.spawn;
	Bun.spawnSync = (() => {
		commands++;
		throw new Error("Unexpected external downloader");
	}) as typeof Bun.spawnSync;
	try {
		await check();
		expect(commands).toEqual(0);
	} finally {
		globalThis.fetch = originalFetch;
		Bun.spawn = originalSpawn;
		Bun.spawnSync = originalSpawnSync;
	}
}

const photoPost = {
	text: "A photo",
	mediaDetails: [
		{ type: "photo", media_url_https: "https://pbs.twimg.com/test.jpg" },
	],
};

test("Postfetch failures are returned without invoking an external downloader", async () => {
	await withPostfetchResponse(photoPost, 403, async () => {
		const result = await downloadMediaForUrl(
			"https://x.com/example/status/123",
		);
		expect(result.media).toEqual(null);
		expect(result.error ?? "").toContain("download failed: 403");
		expect(result.errorCode).toEqual("502");
	});
});

test("Postfetch errors retain their numeric status code even when absent from the message", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = ((_input: string | URL | Request) =>
		Promise.resolve(new Response("ok", { status: 200 }))) as typeof fetch;
	try {
		const result = await downloadMediaForUrl("https://open.spotify.com/album/123");
		expect(result.media).toEqual(null);
		expect(result.errorCode).toEqual("400");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("Postfetch images retain their bytes and metadata", async () => {
	await withPostfetchResponse(photoPost, 200, async () => {
		const result = await downloadMediaForUrl(
			"https://x.com/example/status/123",
		);
		expect(result.media?.kind).toEqual("image");
		if (result.media?.kind !== "image") throw new Error("Expected an image");
		expect(result.media.bytes).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9));
		expect(result.media.metadata?.text).toEqual("A photo");
	});
});

test("Postfetch text posts retain metadata without attempting another downloader", async () => {
	await withPostfetchResponse({ text: "A text post" }, 200, async () => {
		const result = await downloadMediaForUrl(
			"https://x.com/example/status/123",
		);
		expect(result.media).toEqual(null);
		expect(result.metadata?.text).toEqual("A text post");
		expect(result.error).toEqual(undefined);
	});
});

test("Reddit downloads its image when the comments endpoint returns 403", async () => {
	const originalFetch = globalThis.fetch;
	const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
	const requests: string[] = [];
	globalThis.fetch = ((input) => {
		const url = String(input);
		requests.push(url);
		if (url === "https://www.reddit.com/api/v1/access_token") {
			return Promise.resolve(Response.json({ access_token: "test-token" }));
		}
		if (
			url === "https://oauth.reddit.com/comments/1xchebs?raw_json=1&limit=1"
		) {
			return Promise.resolve(new Response("Blocked", { status: 403 }));
		}
		if (url === "https://oauth.reddit.com/by_id/t3_1xchebs?raw_json=1") {
			return Promise.resolve(
				Response.json({
					data: {
						children: [
							{
								data: {
									id: "1xchebs",
									title: "Apple заблокировала все iPhone Duo",
									selftext: "Post body",
									subreddit: "KafkaFPS",
									post_hint: "image",
									url: "https://i.redd.it/y02w5nv4k0xh1.jpeg",
								},
							},
						],
					},
				}),
			);
		}
		if (url === "https://i.redd.it/y02w5nv4k0xh1.jpeg") {
			return Promise.resolve(new Response(bytes));
		}
		throw new Error(`Unexpected URL: ${url}`);
	}) as typeof fetch;
	try {
		const result = await downloadMediaForUrl(
			"https://www.reddit.com/r/KafkaFPS/comments/1xchebs/",
		);
		expect(result.error).toEqual(undefined);
		expect(result.media?.kind).toEqual("image");
		if (result.media?.kind !== "image") throw new Error("Expected an image");
		expect(result.media.bytes).toEqual(bytes);
		expect(result.media.metadata?.title).toEqual("Apple заблокировала все iPhone Duo");
		expect(result.media.metadata?.text).toEqual("Post body");
		expect(result.media.metadata?.subreddit).toEqual("KafkaFPS");
		expect(requests.filter((url) => url.startsWith("https://oauth.reddit.com/"))).toEqual([
				"https://oauth.reddit.com/comments/1xchebs?raw_json=1&limit=1",
				"https://oauth.reddit.com/by_id/t3_1xchebs?raw_json=1",
			]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
