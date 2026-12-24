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

test("downloadMediaForUrl coalesces concurrent in-flight requests for the same URL", async () => {
	const originalFetch = globalThis.fetch;
	let syndicationCalls = 0;
	const gate = Promise.withResolvers<void>();
	globalThis.fetch = (async (input) => {
		const target = String(input);
		if (target.includes("cdn.syndication.twimg.com")) {
			syndicationCalls++;
			await gate.promise;
			return Response.json({ id_str: "777", text: "Coalesced post" });
		}
		throw new Error(`Unexpected fetch ${target}`);
	}) as typeof fetch;
	try {
		const p1 = downloadMediaForUrl("https://x.com/test/status/777?s=20");
		const p2 = downloadMediaForUrl("https://x.com/test/status/777?s=46");
		gate.resolve();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(syndicationCalls).toEqual(1);
		expect(r1.metadata?.text).toEqual("Coalesced post");
		expect(r2.metadata?.text).toEqual("Coalesced post");
	} finally {
		globalThis.fetch = originalFetch;
	}
});
