import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { downloadMediaForUrl } from "../src/services/download-media.ts";

const live = Bun.env.UMM_LIVE === "1";
const platform = Bun.env.UMM_LIVE_PLATFORM;

function runs(name: string): boolean {
	return live && (platform === undefined || platform === name);
}

function liveTest(name: string, target: string, fn: () => Promise<void>) {
	test.skipIf(!runs(target))(name, fn, { timeout: 60_000 });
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
			expect(media.files.map((file) => file.kind)).toEqual(groupKinds);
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
	expect(media).toBeNull();
	assert(metadata?.text, `no text metadata resolved for ${url}`);
	expect(metadata.text).toContain(expectedText);
}

liveTest(
	"reddit share link downloads its original image when OAuth is blocked",
	"reddit",
	() => downloads("https://www.reddit.com/r/teenagers/s/tsStUVox8L", "image"),
);

liveTest("reddit external link downloads its website preview", "reddit", async () => {
	const { media, error } = await downloadMediaForUrl(
		"https://www.reddit.com/r/LocalLLaMA/comments/1xhu3b0/mac_studio_m5_ultra_512gb_starts_at_2229900_usd/",
	);
	assert(media?.kind === "image", error ?? "Expected Reddit link preview");
	assert((media.bytes?.length ?? 0) > 0);
	expect(media.metadata?.linkPreviewCount).toBe(1);
});

liveTest("reddit gallery downloads as a media group", "reddit", () =>
	downloads(
		"https://www.reddit.com/r/aww/comments/1um1cks/i_was_sitting_in_a_field_when_my_horse_came_over/",
		"images",
		["image", "image", "image"],
	),
);

liveTest("reddit hosted video downloads as a muxed video", "reddit", () =>
	downloads(
		"https://www.reddit.com/r/catvideos/comments/ftoeo7/luna_doesnt_want_to_be_bothered_while_shes_napping/",
		"video",
	),
);

liveTest("instagram reel downloads as a video", "instagram", () =>
	downloads("https://www.instagram.com/reel/DZ0ixNxtvYq/", "video"),
);

liveTest(
	"instagram age-restricted post downloads as a video via fallback",
	"instagram",
	() => downloads("https://www.instagram.com/p/Dd6GlX7MYad/", "video"),
);

liveTest("instagram share links download as videos", "instagram", async () => {
	for (const url of [
		"https://www.instagram.com/share/BAS8G6YOty",
		"https://www.instagram.com/share/_8ZlX639_",
		"https://www.instagram.com/share/_2yd87iaB",
	]) {
		await downloads(url, "video");
	}
});

liveTest("tiktok shortlink downloads as a video", "tiktok", () =>
	downloads("https://vt.tiktok.com/ZSxpHvCUM/", "video"),
);

liveTest(
	"tiktok classified shortlink downloads as a video via fallback",
	"tiktok",
	() => downloads("https://vt.tiktok.com/ZSgonwH4F/", "video"),
);

liveTest(
	"x i/status link downloads its video and quoted image as a media group",
	"twitter",
	() =>
		downloads("https://x.com/i/status/2034598055668769263", "images", [
			"video",
			"image",
		]),
);

liveTest(
	"x handle status with /video/1 suffix downloads as a video",
	"twitter",
	() =>
		downloads(
			"https://x.com/klara_sjo/status/2036281665748717831/video/1",
			"video",
		),
);

liveTest("x status with tracking query downloads as a video", "twitter", () =>
	downloads(
		"https://x.com/NothingIsArt/status/2054224375545565681?s=20",
		"video",
	),
);

liveTest("x handle status downloads as a video", "twitter", () =>
	downloads("https://x.com/phantompain281/status/2030252928682905845", "video"),
);

liveTest("threads share link downloads as a video", "threads", () =>
	downloads("https://www.threads.com/share/BADl3Yd6fC", "video"),
);

liveTest("threads text post resolves without media", "threads", () =>
	resolvesText(
		"https://www.threads.com/@coachesandcompany/post/DgQHbkQiD9j",
		"affirmation",
	),
);

liveTest("facebook share link downloads as a video", "facebook", () =>
	downloads("https://www.facebook.com/share/v/19MXsYX58F/", "video"),
);

liveTest("facebook direct reel downloads as a video", "facebook", () =>
	downloads("https://www.facebook.com/reel/1457734772608355", "video"),
);

liveTest("facebook text post resolves without media", "facebook", () =>
	resolvesText(
		"https://www.facebook.com/Engineering/posts/were-sharing-an-early-view-into-how-were-building-private-processing-a-new-techn/1091181673044313/",
		"Private Processing",
	),
);

liveTest("x text post resolves without media", "twitter", () =>
	resolvesText(
		"https://x.com/thsottiaux/status/2095651088502591861",
		"banked reset",
	),
);

liveTest("pinterest video pin downloads as a video", "pinterest", () =>
	downloads("https://www.pinterest.com/pin/3025924746345838/", "video"),
);

liveTest("soundcloud track downloads as audio", "soundcloud", () =>
	downloads(
		"https://soundcloud.com/alexxlofi/khong-buong-lofi-ver-hngle-x",
		"audio",
	),
);

liveTest("youtube watch downloads as a video", "youtube", () =>
	downloads("https://www.youtube.com/watch?v=jNQXAC9IVRw", "video"),
);

liveTest("spotify track downloads its matched YouTube video", "spotify", () =>
	downloads(
		"https://open.spotify.com/track/1dxbCgNcuuQcqdJopqhv2N?si=aeI6zThVTbS3vtdjS6FAKg&utm_source=copy-link",
		"video",
	),
);

liveTest("youtube shorts downloads as a video", "youtube", () =>
	downloads("https://www.youtube.com/shorts/OR9PgMqSjtw", "video"),
);

liveTest("youtu.be shortlink downloads as a video", "youtube", () =>
	downloads("https://youtu.be/VYXAND8enUo", "video"),
);
