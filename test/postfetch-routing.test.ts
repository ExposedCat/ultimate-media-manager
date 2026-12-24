import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { APP_ENV } from "../src/config/env.ts";
import { downloadWithPostfetch } from "../src/services/postfetch.ts";

const id = "1dxbCgNcuuQcqdJopqhv2N";
const url = `https://open.spotify.com/track/${id}?si=tracking&utm_source=copy-link`;
const videoId = "c-0S68_ZLL8";
const mediaUrl = "https://cdn.test/video.mp4";
const botCheck = "Sign in to confirm you’re not a bot";

// A tiny real MP4 exercises the final media download and normalization as well
// as resolution, so mixing proxy and direct routes cannot pass unnoticed.
const video = (() => {
	try {
		return Bun.spawnSync(
			[
				APP_ENV.FFMPEG_PATH,
				"-hide_banner",
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=red:s=160x120:r=1:d=1",
				"-an",
				"-c:v",
				"mpeg4",
				"-pix_fmt",
				"yuv420p",
				"-movflags",
				"frag_keyframe+empty_moov",
				"-f",
				"mp4",
				"pipe:1",
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
	} catch {
		return null;
	}
})();

function fixture(options: { blocked?: boolean; noMatch?: boolean } = {}) {
	const requests: string[] = [];
	const fetcher: typeof fetch = (async (input) => {
		const requested = String(input);
		requests.push(requested);
		if (requested === `https://open.spotify.com/embed/track/${id}`) {
			return new Response(
				`<script id="__NEXT_DATA__">${JSON.stringify({
					props: {
						pageProps: {
							state: {
								data: {
									entity: {
										id,
										type: "track",
										title: "Лишь однажды",
										artists: [{ name: "Valentin Strykalo" }],
										duration: 172546,
									},
								},
							},
						},
					},
				})}</script>`,
			);
		}
		if (requested.startsWith("https://www.youtube.com/results?")) {
			return new Response(
				`<script>var ytInitialData = ${JSON.stringify({
					contents: {
						items: options.noMatch
							? []
							: [
									{
										videoRenderer: {
											videoId,
											title: { simpleText: "Лишь однажды" },
											ownerText: { simpleText: "Valentin Strykalo - Topic" },
											lengthText: { simpleText: "2:53" },
										},
									},
								],
					},
				})};</script>`,
			);
		}
		if (requested.startsWith("https://www.youtube.com/watch?")) {
			return new Response(
				'"visitorData":"visitor","jsUrl":"/s/player/test/base.js"',
			);
		}
		if (requested.includes("/s/player/")) {
			return new Response("signatureTimestamp:20000");
		}
		if (requested.includes("/youtubei/v1/player")) {
			return Response.json(
				options.blocked
					? {
							playabilityStatus: { status: "LOGIN_REQUIRED", reason: botCheck },
						}
					: {
							playabilityStatus: { status: "OK" },
							videoDetails: {
								title: "Лишь однажды",
								author: "Valentin Strykalo",
							},
							streamingData: {
								formats: [
									{
										url: mediaUrl,
										mimeType: "video/mp4",
										height: 120,
									},
								],
							},
						},
			);
		}
		if (requested === mediaUrl) {
			assert(video?.success, "ffmpeg must be available for media fixtures");
			return new Response(new Uint8Array(video.stdout), {
				headers: { "content-length": String(video.stdout.length) },
			});
		}
		throw new Error(`Unexpected request: ${requested}`);
	}) as typeof fetch;
	return { fetch: fetcher, requests };
}

for (const blocked of [true, false]) {
	test.skipIf(!video?.success)(
		blocked
			? "Spotify retries a WARP YouTube bot check with direct resolution and media download"
			: "Spotify keeps successful resolution and media download on WARP",
		async () => {
		const originalFetch = globalThis.fetch;
		const proxy = fixture({ blocked });
		const direct = fixture();
		globalThis.fetch = direct.fetch;
		try {
			const result = await downloadWithPostfetch(url, {}, proxy.fetch);
			assert(result?.type === "single");
			expect(result.mediaKind).toEqual("video");
			assert(result.file.data.length > 0);
			assert(result.file.thumbnail && result.file.thumbnail.length > 0);
			expect(result.metadata?.title).toEqual("Лишь однажды");
			expect(result.metadata?.youtubeUrl).toEqual(`https://www.youtube.com/watch?v=${videoId}`);
			expect(proxy.requests.includes(mediaUrl)).toEqual(!blocked);
			expect(direct.requests.includes(mediaUrl)).toEqual(blocked);
			expect(direct.requests.filter((request) => request.includes("/embed/track/"))
					.length).toEqual(blocked ? 1 : 0);
			if (!blocked) expect(direct.requests).toEqual([]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
}

test("Spotify does not retry missing matches through a different route", async () => {
	const originalFetch = globalThis.fetch;
	let directRequests = 0;
	globalThis.fetch = (() => {
		directRequests++;
		throw new Error("Unexpected direct retry");
	}) as unknown as typeof fetch;
	try {
		await expect(
			downloadWithPostfetch(url, {}, fixture({ noMatch: true }).fetch),
		).rejects.toMatchObject({ reason: "noMatch" });
		expect(directRequests).toEqual(0);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("Spotify stops after one direct retry when both routes are bot-blocked", async () => {
	const originalFetch = globalThis.fetch;
	const direct = fixture({ blocked: true });
	globalThis.fetch = direct.fetch;
	try {
		await expect(downloadWithPostfetch(url, {}, fixture({ blocked: true }).fetch)).rejects.toThrow(`YouTube resolution failed: ${botCheck}`);
		expect(direct.requests.filter((request) => request.includes("/embed/track/"))
				.length).toEqual(1);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("Reddit retries denied WARP access directly once, and skips direct retry on 404", async () => {
	const redditId = "1xo45dd";
	const redditUrl = `https://www.reddit.com/r/teenagers/comments/${redditId}/haircut/`;
	const imageUrl = "https://i.redd.it/photo.jpeg";
	const redditFixture = (status = 200) => {
		const requests: string[] = [];
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			const target = String(input);
			requests.push(target);
			if (target.endsWith("/access_token"))
				return Response.json({ access_token: "test-token" });
			if (target.startsWith("https://oauth.reddit.com/")) {
				return status === 200
					? Response.json([
							{
								data: {
									children: [
										{
											data: {
												id: redditId,
												title: "Haircut",
												post_hint: "image",
												url: imageUrl,
											},
										},
									],
								},
							},
						])
					: new Response(null, { status });
			}
			if (target === redditUrl || target.endsWith("/.rss?limit=1"))
				return new Response(null, { status: 403 });
			if (target === imageUrl)
				return new Response(
					init?.method === "HEAD" ? null : Uint8Array.of(255, 216, 255, 217),
					{ headers: { "content-length": "4", "content-type": "image/jpeg" } },
				);
			throw new Error(`Unexpected request: ${target}`);
		}) as typeof fetch;
		return { fetch: fetcher, requests };
	};

	const original = globalThis.fetch;
	try {
		const directOk = redditFixture(200);
		globalThis.fetch = directOk.fetch;
		const res = await downloadWithPostfetch(
			redditUrl,
			{},
			redditFixture(403).fetch,
		);
		assert(res?.type === "single");
		expect(res.metadata?.title).toEqual("Haircut");
		expect(directOk.requests).toContain(imageUrl);

		const directUnused = redditFixture(200);
		globalThis.fetch = directUnused.fetch;
		await expect(
			downloadWithPostfetch(redditUrl, {}, redditFixture(404).fetch),
		).rejects.toThrow("Reddit post failed: 404");
		expect(directUnused.requests).toEqual([]);
	} finally {
		globalThis.fetch = original;
	}
});
