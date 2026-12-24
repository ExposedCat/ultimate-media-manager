import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { buildPostCaption, captionEnabled } from "../src/services/caption.ts";
import { DEFAULT_SETTINGS } from "../src/services/chat.ts";
import type { Settings } from "../src/types/database.ts";

const settings: Settings = {
	...DEFAULT_SETTINGS,
	youtubeClip: false,
	captionInstagram: false,
	captionTiktok: false,
	captionTwitter: false,
	captionYoutube: false,
	captionPinterest: false,
};

test("reddit caption shows title and facts, or null without a title", () => {
	const caption = buildPostCaption("reddit", {
		title: "Seen in the UK",
		subreddit: "pics",
		authorHandle: "Gertrudethecurious",
		likeCount: 9969,
		commentCount: 251,
	});
	assert(caption);
	expect(caption).toContain("<b>Seen in the UK</b>");
	expect(caption).toContain('<a href="https://www.reddit.com/r/pics">r/pics</a>');
	expect(caption).toContain("9,969");
	expect(caption).toContain("251");
	expect(buildPostCaption("reddit", { likeCount: 5 })).toEqual(null);
});

test("soundcloud caption shows track and artist", () => {
	expect(
		buildPostCaption("soundcloud", {
			title: "Không Buông",
			authorName: "Hngle",
		}),
	).toEqual("<blockquote expandable><b>Không Buông</b> — Hngle</blockquote>");
});

test("text platforms escape HTML, truncate long text, and return null when empty", () => {
	expect(
		buildPostCaption("tiktok", { text: 'hello <b>world</b> & "more"' }),
	).toEqual(
		"<blockquote expandable>hello &lt;b&gt;world&lt;/b&gt; &amp; &quot;more&quot;</blockquote>",
	);
	expect(buildPostCaption("twitter", { likeCount: 3 })).toEqual(null);
	const long = buildPostCaption("instagram", { text: "a".repeat(2000) });
	assert(long !== null);
	assert(long.endsWith("…</blockquote>"));
	assert(long.length < 1000);
});

test("captionEnabled follows per-platform settings", () => {
	expect(captionEnabled(settings, "reddit")).toEqual(true);
	expect(captionEnabled(settings, "tiktok")).toEqual(false);
	expect(captionEnabled(settings, "facebook")).toEqual(true);
	expect(captionEnabled(settings, "linkedin")).toEqual(true);
	expect(captionEnabled(settings, "youtubeVideo")).toEqual(false);
});
