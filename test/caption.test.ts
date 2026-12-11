import { expect, test } from "bun:test";
import assert from "node:assert/strict";

import { buildPostCaption, captionEnabled } from "../src/services/caption.ts";
import type { Settings } from "../src/types/database.ts";

const settings: Settings = {
	languages: ["en"],
	slideshowDelay: 1,
	youtubeClip: { enabled: false, unit: "m", before: 1, after: 1 },
	cleanup: true,
	captionReddit: true,
	captionSoundcloud: true,
	captionInstagram: false,
	captionTiktok: false,
	captionTwitter: false,
	captionYoutube: false,
	captionPinterest: false,
	errors: false,
};

test("reddit caption shows title and a facts line", () => {
	const caption = buildPostCaption("reddit", {
		title: "Seen in the UK",
		subreddit: "pics",
		authorHandle: "Gertrudethecurious",
		likeCount: 9969,
		commentCount: 251,
	});
	expect(caption).toEqual('<blockquote expandable><b>Seen in the UK</b>\n<a href="https://www.reddit.com/r/pics">r/pics</a> <tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji> 9,969 <tg-emoji emoji-id="5994297722574737553">💬</tg-emoji> 251</blockquote>');
});

test("reddit caption is null without a title", () => {
	expect(buildPostCaption("reddit", { likeCount: 5 })).toEqual(null);
});

test("soundcloud caption shows track and artist", () => {
	const caption = buildPostCaption("soundcloud", {
		title: "Không Buông",
		authorName: "Hngle",
	});
	expect(caption).toEqual("<blockquote expandable><b>Không Buông</b> — Hngle</blockquote>");
});

test("text platforms quote the post text and escape HTML", () => {
	const caption = buildPostCaption("tiktok", {
		text: 'hello <b>world</b> & "more"',
	});
	expect(caption).toEqual("<blockquote expandable>hello &lt;b&gt;world&lt;/b&gt; &amp; &quot;more&quot;</blockquote>");
});

test("text platforms render Markdown web links", () => {
	const caption = buildPostCaption("instagram", {
		text: "See [details](https://example.com?a=1&b=2)",
	});
	expect(caption).toEqual('<blockquote expandable>See <a href="https://example.com?a=1&amp;b=2">details</a></blockquote>');
});

test("text platforms without text yield no caption", () => {
	expect(buildPostCaption("twitter", { likeCount: 3 })).toEqual(null);
});

test("long text is truncated with an ellipsis", () => {
	const caption = buildPostCaption("instagram", { text: "a".repeat(2000) });
	assert(caption !== null);
	assert(caption.endsWith("…</blockquote>"));
	assert(caption.length < 1000);
});

test("captionEnabled follows per-platform settings", () => {
	expect(captionEnabled(settings, "reddit")).toEqual(true);
	expect(captionEnabled(settings, "tiktok")).toEqual(false);
	expect(captionEnabled(settings, "facebook")).toEqual(true);
	expect(captionEnabled(settings, "linkedin")).toEqual(true);
	expect(captionEnabled(settings, "youtubeVideo")).toEqual(false);
});

test("captions render emphasis and literal multiline code", () => {
	expect(buildPostCaption("instagram", {
			text: "**bold *italic***\n```\n<b>\n&\n```",
		})).toEqual("<blockquote expandable><b>bold <i>italic</i></b>\n<pre>&lt;b&gt;\n&amp;</pre></blockquote>");
});
