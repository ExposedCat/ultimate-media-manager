import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";

import { downloadMediaForUrl } from "../src/services/download-media.ts";

const live = Deno.env.get("UMM_LIVE") === "1";
const platform = Deno.env.get("UMM_LIVE_PLATFORM");

function runs(name: string): boolean {
	return live && (platform === undefined || platform === name);
}

async function downloads(
	url: string,
	kind: "image" | "video" | "audio" | "images",
	groupKinds?: Array<"image" | "video">,
): Promise<void> {
	const { media, error } = await downloadMediaForUrl(url);
	assert(
		media !== null,
		`no media resolved for ${url}: ${error ?? "no error reported"}`,
	);
	assert(media.kind === kind, `expected ${kind}, got ${media.kind} for ${url}`);
	if (media.kind === "images") {
		if (groupKinds) {
			assertEquals(
				media.files.map((file) => file.kind),
				groupKinds,
			);
		}
		for (const file of media.files) {
			assert(file.media.data.length > 0, `empty group item for ${url}`);
		}
	}
	const bytes =
		media.kind === "images"
			? media.files.reduce((total, file) => total + file.media.data.length, 0)
			: (media.bytes?.length ?? 0);
	assert(bytes > 0, `downloaded 0 bytes for ${url}`);
}

async function resolvesText(url: string, expectedText: string): Promise<void> {
	const { media, metadata } = await downloadMediaForUrl(url);
	assertEquals(media, null);
	assert(metadata?.text, `no text metadata resolved for ${url}`);
	assertStringIncludes(metadata.text, expectedText);
}

const options = { sanitizeResources: false, sanitizeOps: false } as const;

Deno.test({
	name: "reddit share link downloads its original image when OAuth is blocked",
	ignore: !runs("reddit"),
	...options,
}, () => downloads("https://www.reddit.com/r/teenagers/s/tsStUVox8L", "image"));

Deno.test({
	name: "reddit external link downloads its website preview",
	ignore: !runs("reddit"),
	...options,
}, async () => {
	const { media, error } = await downloadMediaForUrl(
		"https://www.reddit.com/r/LocalLLaMA/comments/1xhu3b0/mac_studio_m5_ultra_512gb_starts_at_2229900_usd/",
	);
	assert(media?.kind === "image", error ?? "Expected Reddit link preview");
	assert((media.bytes?.length ?? 0) > 0);
	assertEquals(media.metadata?.linkPreviewCount, 1);
});

Deno.test({
	name: "reddit gallery downloads as a media group",
	ignore: !runs("reddit"),
	...options,
}, () =>
	downloads(
		"https://www.reddit.com/r/aww/comments/1um1cks/i_was_sitting_in_a_field_when_my_horse_came_over/",
		"images",
		["image", "image", "image"],
	));

Deno.test({
	name: "reddit hosted video downloads as a muxed video",
	ignore: !runs("reddit"),
	...options,
}, () =>
	downloads(
		"https://www.reddit.com/r/catvideos/comments/ftoeo7/luna_doesnt_want_to_be_bothered_while_shes_napping/",
		"video",
	));

Deno.test({
	name: "instagram reel downloads as a video",
	ignore: !runs("instagram"),
	...options,
}, () => downloads("https://www.instagram.com/reel/DZ0ixNxtvYq/", "video"));

Deno.test({
	name: "instagram share links download as videos",
	ignore: !runs("instagram"),
	...options,
}, async () => {
	for (const url of [
		"https://www.instagram.com/share/BAS8G6YOty",
		"https://www.instagram.com/share/_8ZlX639_",
		"https://www.instagram.com/share/_2yd87iaB",
	]) {
		await downloads(url, "video");
	}
});

Deno.test({
	name: "tiktok shortlink downloads as a video",
	ignore: !runs("tiktok"),
	...options,
}, () => downloads("https://vt.tiktok.com/ZSxpHvCUM/", "video"));

Deno.test({
	name: "tiktok classified shortlink reports that login is required",
	ignore: !runs("tiktok"),
	...options,
}, async () => {
	const result = await downloadMediaForUrl("https://vt.tiktok.com/ZSgonwH4F/");
	assertEquals(result.media, null);
	assertEquals(result.reason, "loginRequired");
});

Deno.test({
	name: "x i/status link downloads its video and quoted image as a media group",
	ignore: !runs("twitter"),
	...options,
}, () =>
	downloads("https://x.com/i/status/2034598055668769263", "images", [
		"video",
		"image",
	]));

Deno.test({
	name: "x handle status with /video/1 suffix downloads as a video",
	ignore: !runs("twitter"),
	...options,
}, () =>
	downloads(
		"https://x.com/klara_sjo/status/2036281665748717831/video/1",
		"video",
	));

Deno.test({
	name: "x status with tracking query downloads as a video",
	ignore: !runs("twitter"),
	...options,
}, () =>
	downloads(
		"https://x.com/NothingIsArt/status/2054224375545565681?s=20",
		"video",
	));

Deno.test({
	name: "x handle status downloads as a video",
	ignore: !runs("twitter"),
	...options,
}, () =>
	downloads(
		"https://x.com/phantompain281/status/2030252928682905845",
		"video",
	));

Deno.test({
	name: "threads share link downloads as a video",
	ignore: !runs("threads"),
	...options,
}, () => downloads("https://www.threads.com/share/BADl3Yd6fC", "video"));

Deno.test({
	name: "threads text post resolves without media",
	ignore: !runs("threads"),
	...options,
}, () =>
	resolvesText(
		"https://www.threads.com/@coachesandcompany/post/DgQHbkQiD9j",
		"affirmation",
	));

Deno.test({
	name: "facebook share link downloads as a video",
	ignore: !runs("facebook"),
	...options,
}, () => downloads("https://www.facebook.com/share/v/19MXsYX58F/", "video"));

Deno.test({
	name: "facebook direct reel downloads as a video",
	ignore: !runs("facebook"),
	...options,
}, () => downloads("https://www.facebook.com/reel/1457734772608355", "video"));

Deno.test({
	name: "facebook text post resolves without media",
	ignore: !runs("facebook"),
	...options,
}, () =>
	resolvesText(
		"https://www.facebook.com/Engineering/posts/were-sharing-an-early-view-into-how-were-building-private-processing-a-new-techn/1091181673044313/",
		"Private Processing",
	));

Deno.test({
	name: "x text post resolves without media",
	ignore: !runs("twitter"),
	...options,
}, () =>
	resolvesText(
		"https://x.com/thsottiaux/status/2095651088502591861",
		"banked reset",
	));

Deno.test({
	name: "pinterest video pin downloads as a video",
	ignore: !runs("pinterest"),
	...options,
}, () => downloads("https://www.pinterest.com/pin/3025924746345838/", "video"));

Deno.test({
	name: "soundcloud track downloads as audio",
	ignore: !runs("soundcloud"),
	...options,
}, () =>
	downloads(
		"https://soundcloud.com/alexxlofi/khong-buong-lofi-ver-hngle-x",
		"audio",
	));

Deno.test({
	name: "youtube watch downloads as a video",
	ignore: !runs("youtube"),
	...options,
}, () => downloads("https://www.youtube.com/watch?v=jNQXAC9IVRw", "video"));

Deno.test({
	name: "spotify track downloads its matched YouTube video",
	ignore: !runs("spotify"),
	...options,
}, () =>
	downloads(
		"https://open.spotify.com/track/1dxbCgNcuuQcqdJopqhv2N?si=aeI6zThVTbS3vtdjS6FAKg&utm_source=copy-link",
		"video",
	));

Deno.test({
	name: "youtube shorts downloads as a video",
	ignore: !runs("youtube"),
	...options,
}, () => downloads("https://www.youtube.com/shorts/OR9PgMqSjtw", "video"));

Deno.test({
	name: "youtu.be shortlink downloads as a video",
	ignore: !runs("youtube"),
	...options,
}, () => downloads("https://youtu.be/VYXAND8enUo", "video"));
