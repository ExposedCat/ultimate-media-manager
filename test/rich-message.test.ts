import { expect, test } from "bun:test";

import { buildRichMessage } from "../src/services/rich-message.ts";

test("reddit rich messages put an h5 title above a media slideshow", () => {
	const result = buildRichMessage({
		baseHtml:
			'<a href="tg://user?id=42">Sender</a> shared <a href="https://reddit.com/post">this slider</a>',
		captionEnabled: true,
		media: [
			{ kind: "image", media: "photo-file" },
			{ kind: "video", media: "video-file" },
		],
		metadata: {
			title: "Seen in <the UK>",
			text: "Post <body>",
			subreddit: "pics",
			authorHandle: "Gertrudethecurious",
			likeCount: 9969,
			commentCount: 251,
		},
		sourceType: "reddit",
	});

	expect(result.html).toEqual('<h5>Seen in &lt;the UK&gt;</h5>\n<tg-slideshow><img src="tg://photo?id=media_0"/><video src="tg://video?id=media_1"/></tg-slideshow>\n<blockquote expandable>Post &lt;body&gt;</blockquote>\n<p><a href="https://www.reddit.com/r/pics">r/pics</a> <tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji> 9,969 <tg-emoji emoji-id="5994297722574737553">💬</tg-emoji> 251</p>\n<p><tg-emoji emoji-id="5343641195484560502">👽</tg-emoji> <a href="tg://user?id=42">Sender</a> shared <a href="https://reddit.com/post">this slider</a></p>');
	expect(result.html?.includes("Gertrudethecurious")).toEqual(false);
	expect(result.media).toEqual([
		{ id: "media_0", media: { type: "photo", media: "photo-file" } },
		{
			id: "media_1",
			media: {
				type: "video",
				media: "video-file",
				supports_streaming: true,
			},
		},
	]);
});

test("hashtags stay quoted and sender attribution appears below", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this video",
		captionEnabled: true,
		media: [{ kind: "video", media: "video-file" }],
		metadata: {
			text: "blah & more #tag1 #tag2",
			authorHandle: "fallback-handle",
			authorName: "Creator <Name>",
			authorVerified: true,
		},
		sourceType: "instagram",
	});
	expect(result.html).toEqual('<video src="tg://video?id=media_0"/>\n<blockquote expandable>blah &amp; more #tag1 #tag2</blockquote>\n<p><tg-emoji emoji-id="5454400924510334242">📸</tg-emoji> Sender shared this video</p>');
	expect(result.html?.includes("Creator")).toEqual(false);

	const tiktok = buildRichMessage({
		baseHtml: "Sender shared this video",
		captionEnabled: true,
		media: [{ kind: "video", media: "video-file" }],
		metadata: {
			text: "TikTok caption #fyp #video",
			authorHandle: "creator",
		},
		sourceType: "tiktok",
	});
	expect(tiktok.html).toEqual('<video src="tg://video?id=media_0"/>\n<blockquote expandable>TikTok caption #fyp #video</blockquote>\n<p><tg-emoji emoji-id="5454351124364542651">🎵</tg-emoji> Sender shared this video</p>');
	expect(tiktok.html?.includes("creator")).toEqual(false);
});

test("Markdown links in platform bodies render as Telegram links", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [{ kind: "image", media: "photo-file" }],
		metadata: {
			text: "Read [the post](https://example.com/post?id=1&source=feed)",
		},
		sourceType: "facebook",
	});

	expect(result.html ?? "").toContain('<blockquote expandable>Read <a href="https://example.com/post?id=1&amp;source=feed">the post</a></blockquote>');
});

test("tag-only captions keep hashtags in the non-empty quote body", () => {
	for (const sourceType of ["instagram", "tiktok", "youtube"] as const) {
		const result = buildRichMessage({
			baseHtml: "attribution",
			captionEnabled: true,
			media: [{ kind: "image", media: "photo-file" }],
			metadata: { text: "#tag1 #tag2", authorName: "Creator" },
			sourceType,
		});
		expect(result.html ?? "").toContain("<blockquote expandable>#tag1 #tag2</blockquote>\n<p>");
	}
});

test("all Postfetch providers put their icon and sender in the credit", () => {
	const providers = [
		["facebook", "5454340696183943190"],
		["instagram", "5454400924510334242"],
		["linkedin", "5454158271743012602"],
		["pinterest", "5467420297529401124"],
		["soundcloud", "5454046508104035795"],
		["threads", "5273863760929372027"],
		["tiktok", "5454351124364542651"],
		["twitter", "5334651953488080684"],
		["youtube", "5454010052421626926"],
		["youtubeVideo", "5454010052421626926"],
	] as const;

	for (const [sourceType, emojiId] of providers) {
		const result = buildRichMessage({
			baseHtml: "Sender shared this video",
			captionEnabled: true,
			media: [],
			metadata: {
				text: "Post body",
				authorName: "Display name",
				authorVerified: false,
			},
			sourceType,
		});
		expect(result.html ?? "").toContain(`emoji-id="${emojiId}"`);
		expect(result.html ?? "").toContain("Sender shared this video");
		expect(result.html?.includes("<cite>")).toEqual(false);
		expect(result.html?.includes("Display name")).toEqual(sourceType === "twitter" || sourceType === "threads");
		expect(result.html?.includes("5951665890079544884")).toEqual(false);
	}
});

test("author-only metadata renders sender attribution without a quote", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [],
		metadata: { authorName: "Page name" },
		sourceType: "facebook",
	});
	expect(result.html).toEqual('<p><tg-emoji emoji-id="5454340696183943190">📘</tg-emoji> Sender shared this image</p>');
});

test("Reddit without a quote body renders facts above the sender", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [{ kind: "image", media: "photo-file" }],
		metadata: {
			title: "Post title",
			subreddit: "pics",
			authorHandle: "post-author",
			likeCount: 10,
		},
		sourceType: "reddit",
	});
	expect(result.html).toEqual('<h5>Post title</h5>\n<img src="tg://photo?id=media_0"/>\n<p><a href="https://www.reddit.com/r/pics">r/pics</a> <tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji> 10</p>\n<p><tg-emoji emoji-id="5343641195484560502">👽</tg-emoji> Sender shared this image</p>');
	expect(result.html?.includes("post-author")).toEqual(false);
});

test("non-X post author names and verification are omitted from credits", () => {
	const facebook = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [],
		metadata: {
			text: "Post body",
			authorName: "Page name",
			authorVerified: true,
		},
		sourceType: "facebook",
	});
	expect(facebook.html?.includes("Page name")).toEqual(false);
	expect(facebook.html?.includes("5951665890079544884")).toEqual(false);
});

test("Twitter preserves genuine trailing links supplied by Postfetch", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [{ kind: "image", media: "photo-file" }],
		metadata: { text: "hello https://t.co/abc123" },
		sourceType: "twitter",
	});
	expect(result.html).toEqual('<p>hello https://t.co/abc123</p>\n<img src="tg://photo?id=media_0"/>\n<hr>\n<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> Sender shared this image</p>');
});

test("X posts preserve line breaks and blank lines in rich HTML", () => {
	for (const newline of ["\n", "\r\n", "\r"]) {
		for (const authorName of [undefined, "Author"]) {
			const result = buildRichMessage({
				baseHtml: "",
				captionEnabled: true,
				media: [],
				metadata: {
					authorName,
					text: `First <line>${newline}${newline}[Second](https://example.com/?a=1&b=2)${newline}Third`,
					quotedPost: {
						authorName: "Quoted",
						text: `Quoted & first${newline}Quoted second`,
					},
				},
				sourceType: "twitter",
			});
			expect(result.html).toEqual(`<p>${authorName ? "<b>Author</b><br>" : ""}First &lt;line&gt;<br><br><a href="https://example.com/?a=1&amp;b=2">Second</a><br>Third</p>\n<blockquote>\n<p><b>Quoted</b><br>Quoted &amp; first<br>Quoted second</p>\n</blockquote>`);
		}
	}
});

test("X quote posts nest each author, text, and media", () => {
	const result = buildRichMessage({
		baseHtml:
			'<a href="tg://user?id=42">Sender</a> shared <a href="https://x.com/outer/status/100">this slider</a>',
		captionEnabled: true,
		media: [
			{ kind: "image", media: "outer-photo" },
			{ kind: "video", media: "quoted-video" },
		],
		metadata: {
			text: "Outer text",
			authorName: "Outer Name",
			authorHandle: "outer",
			mediaCount: 1,
			quotedPost: {
				text: "Quoted text",
				authorName: "Quoted Name",
				authorHandle: "quoted",
				mediaCount: 1,
			},
		},
		sourceType: "twitter",
	});

	expect(result.html).toEqual('<p><a href="https://x.com/outer"><b>Outer Name</b></a><br>Outer text</p>\n<img src="tg://photo?id=media_0"/>\n<blockquote>\n<p><a href="https://x.com/quoted"><b>Quoted Name</b></a><br>Quoted text</p>\n<video src="tg://video?id=media_1"/>\n</blockquote>\n<hr>\n<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> <a href="tg://user?id=42">Sender</a> shared <a href="https://x.com/outer/status/100">this slider</a></p>');
	expect(result.html?.includes("@outer")).toEqual(false);
	expect(result.html?.includes("@quoted")).toEqual(false);
	expect(result.media).toEqual([
		{ id: "media_0", media: { type: "photo", media: "outer-photo" } },
		{
			id: "media_1",
			media: {
				type: "video",
				media: "quoted-video",
				supports_streaming: true,
			},
		},
	]);
});

test("disabled captions still embed media before the attribution", () => {
	const result = buildRichMessage({
		baseHtml: '<a href="https://example.com">post</a>',
		captionEnabled: false,
		media: [{ kind: "image", media: "photo-file" }],
		metadata: { text: "hidden caption" },
		sourceType: "instagram",
	});
	expect(result.html).toEqual('<img src="tg://photo?id=media_0"/>\n<p><tg-emoji emoji-id="5454400924510334242">📸</tg-emoji> <a href="https://example.com">post</a></p>');
	expect(result.html ?? "").toContain("tg://photo?id=media_0");
});

test("sender attribution names only the media kind", async () => {
	const locale = JSON.parse(
		await Bun.file(new URL("../src/locales/en.json", import.meta.url)).text(),
	) as { viewOn: Record<string, string> };
	const genericAttribution =
		'<a href="tg://user?id=${userId}">${userName}</a> shared <a href="${postUrl}">this ${kind}</a>';

	for (const sourceType of [
		"facebook",
		"instagram",
		"linkedin",
		"tiktok",
		"youtube",
		"twitter",
		"threads",
		"pinterest",
		"soundcloud",
		"reddit",
	]) {
		expect(locale.viewOn[sourceType]).toEqual(genericAttribution);
	}
});

test("X reply parents appear above replies with verified, dated author lines", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this post",
		captionEnabled: true,
		media: [],
		sourceType: "twitter",
		metadata: {
			authorName: "Reply",
			authorVerified: true,
			createdAt: "2020-07-03T07:20:31.000Z",
			text: "Reply text",
			parentPost: {
				authorName: "Parent",
				authorVerified: true,
				createdAt: "2020-07-02T17:07:02.000Z",
				text: "Parent text",
			},
			quotedPost: {
				authorName: "Quote",
				authorVerified: true,
				createdAt: "invalid",
				text: "Quote text",
			},
		},
	});
	const badge = '<tg-emoji emoji-id="5951665890079544884">✅</tg-emoji> ';
	expect(result.html).toEqual(`<blockquote>\n<p>${badge}<b>Parent</b> · Jul 2, 2020<br>Parent text</p>\n</blockquote>\n<p>${badge}<b>Reply</b> · Jul 3, 2020<br>Reply text</p>\n<blockquote>\n<p>${badge}<b>Quote</b><br>Quote text</p>\n</blockquote>\n<hr>\n<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> Sender shared this post</p>`);
});
test("X separates sender credit even with captions disabled", () => {
	const result = buildRichMessage({
		baseHtml: "Sender",
		captionEnabled: false,
		media: [],
		sourceType: "twitter",
	});
	expect(result.html ?? "").toContain("<hr>\n<p>");
});

test("comments form a nested Comments / More chain, or render directly", () => {
	const render = (lengths: number[]) =>
		buildRichMessage({
			baseHtml: "",
			captionEnabled: true,
			sourceType: "twitter",
			media: [],
			metadata: {
				text: "root",
				comments: lengths.map((length, i) => ({
					text: String.fromCharCode(97 + i).repeat(length),
				})),
			},
		}).html ?? "";
	expect(render([250, 250, 250]).includes("<details>")).toEqual(false);
	const two = render([250, 250, 500]);
	expect((two.match(/<details>/g) ?? []).length).toEqual(2);
	expect(two).toContain("<details><summary>Comments</summary>");
	expect(two).toContain("<details><summary>More</summary>");
	expect(two.indexOf("b".repeat(250)) < two.indexOf("More")).toEqual(true);
	expect(two.indexOf("c".repeat(500)) > two.indexOf("More")).toEqual(true);
	expect(render([10000])).toContain("a".repeat(10000));
	expect(render([31000])).toContain("a".repeat(31000));
	const max = render(Array(11).fill(751));
	expect((max.match(/<details>/g) ?? []).length).toEqual(10);
	expect(max.includes("k".repeat(751))).toEqual(false);
});

test("comment media stays in its own section, separate from root and quote media", () => {
	const result = buildRichMessage({
		baseHtml: "",
		captionEnabled: true,
		sourceType: "twitter",
		media: [
			{ kind: "image", media: "root" },
			{ kind: "video", media: "quote" },
			{ kind: "image", media: "reply" },
		],
		metadata: {
			text: "root",
			mediaCount: 1,
			quotedPost: { text: "quote", mediaCount: 1 },
			comments: [
				{ text: "first" },
				{ text: "with media", mediaCount: 1 },
				{ text: "last" },
			],
		},
	});
	const html = result.html ?? "";
	expect((html.match(/<details>/g) ?? []).length).toEqual(3);
	expect(html.indexOf("media_1") < html.indexOf("Comments")).toEqual(true);
	expect(html.indexOf("media_2") > html.indexOf("More")).toEqual(true);
	expect(html.includes("tg-slideshow")).toEqual(false);
	expect(result.media?.length).toEqual(3);
});

test("explicitly requested comments still render with post captions disabled", () => {
	const result = buildRichMessage({
		baseHtml: "",
		captionEnabled: false,
		sourceType: "twitter",
		media: [],
		metadata: { text: "hidden root", comments: [{ text: "visible reply" }] },
	});
	expect(result.html?.includes("hidden root")).toEqual(false);
	expect(result.html ?? "").toContain("visible reply");
});

test("X comments are quoted before the sender, with a manual divider only without details", () => {
	for (const captionEnabled of [true, false]) {
		for (const length of [10, 751]) {
			const result = buildRichMessage({
				baseHtml: "Sender credit",
				captionEnabled,
				sourceType: "twitter",
				media: [],
				metadata: {
					text: "Root text",
					comments: [
						{ text: "a".repeat(length) },
						{ text: "b".repeat(length) },
					],
				},
			});
			const html = result.html ?? "";
			expect((html.match(/<blockquote>/g) ?? []).length).toEqual(2);
			expect(html).toContain(`<blockquote>\n<p>${"a".repeat(length)}</p>\n</blockquote>`);
			expect(html).toContain(`<blockquote>\n<p>${"b".repeat(length)}</p>\n</blockquote>`);
			if (length === 10) {
				expect((html.match(/<hr>/g) ?? []).length).toEqual(1);
				expect(html.indexOf("<hr>") > html.lastIndexOf("</blockquote>")).toEqual(true);
				expect(html.indexOf("Sender credit") > html.indexOf("<hr>")).toEqual(true);
			} else {
				expect(html.includes("<hr>")).toEqual(false);
				expect(html.indexOf("Sender credit") > html.lastIndexOf("</details>")).toEqual(true);
			}
			expect(html.endsWith("Sender credit</p>")).toEqual(true);
		}
	}
});

test("a media comment quotes both its text and its attachment", () => {
	const result = buildRichMessage({
		baseHtml: "Sender",
		captionEnabled: true,
		sourceType: "twitter",
		media: [{ kind: "image", media: "comment-photo" }],
		metadata: {
			mediaCount: 0,
			comments: [{ text: "Photo comment", mediaCount: 1 }],
		},
	});
	expect(result.html ?? "").toContain('<blockquote>\n<p>Photo comment</p>\n<img src="tg://photo?id=media_0"/>\n</blockquote>\n<hr>');
});

test("Reddit comments use quotes, Reddit author links and the same nested disclosures", () => {
	const result = buildRichMessage({
		baseHtml: "Sender",
		captionEnabled: true,
		sourceType: "reddit",
		media: [
			{ kind: "image", media: "root" },
			{ kind: "image", media: "reply" },
		],
		metadata: {
			title: "Post title",
			text: "Root",
			subreddit: "pics",
			mediaCount: 1,
			comments: [
				{ authorHandle: "reader", text: "A comment", mediaCount: 1 },
				{ text: "Another comment" },
			],
		},
	});
	const html = result.html ?? "";
	expect(html).toContain('<a href="https://www.reddit.com/user/reader"><b>u/reader</b></a>');
	expect(html.includes("https://x.com/reader")).toEqual(false);
	expect((html.match(/<details>/g) ?? []).length).toEqual(2);
	expect(html).toContain("<summary>Comments</summary>");
	expect(html).toContain("<summary>More</summary>");
	expect(html).toContain('<img src="tg://photo?id=media_1"/>\n</blockquote>');
	expect(html.indexOf("media_0") < html.indexOf("<details>")).toEqual(true);
	expect(html.includes("<hr>")).toEqual(false);
	expect(html.indexOf("Sender</p>") > html.lastIndexOf("</details>")).toEqual(true);
	expect(html.endsWith("Sender</p>")).toEqual(true);
});

test("Markdown formatting and code preserve rich post line breaks", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		media: [{ kind: "image", media: "photo-file" }],
		metadata: { text: "**bold *italic***\n```\n<b>\nhttps://example.com\n```" },
		sourceType: "facebook",
	});
	expect(result.html ?? "").toContain("<b>bold <i>italic</i></b><br><pre>&lt;b&gt;\nhttps://example.com</pre>");
});

test("Threads posts link to threads.com profiles and nest quotes and comments", () => {
	const result = buildRichMessage({
		baseHtml:
			'<a href="tg://user?id=42">Sender</a> shared <a href="https://www.threads.com/share/BADl3Yd6fC">this video</a>',
		captionEnabled: true,
		media: [
			{ kind: "video", media: "post-video" },
			{ kind: "image", media: "quoted-photo" },
			{ kind: "image", media: "reply-photo" },
		],
		metadata: {
			authorName: "Maksym Trach",
			authorHandle: "maksym.trach",
			authorVerified: true,
			createdAt: "2026-11-26T21:50:01.000Z",
			text: "First line\nSecond line",
			mediaCount: 1,
			quotedPost: {
				authorName: "Quoted",
				authorHandle: "quoted.user",
				text: "Quoted body",
				mediaCount: 1,
			},
			comments: [
				{
					authorName: "Reply Author",
					authorHandle: "reply.user",
					text: "Nice!",
					mediaCount: 1,
				},
			],
		},
		sourceType: "threads",
	});

	const badge = '<tg-emoji emoji-id="5951665890079544884">✅</tg-emoji> ';
	expect(result.html).toEqual(`<p>${badge}<a href="https://www.threads.com/@maksym.trach"><b>Maksym Trach</b></a> · Nov 26, 2026<br>First line<br>Second line</p>\n<video src="tg://video?id=media_0"/>\n<blockquote>\n<p><a href="https://www.threads.com/@quoted.user"><b>Quoted</b></a><br>Quoted body</p>\n<img src="tg://photo?id=media_1"/>\n</blockquote>\n<blockquote>\n<p><a href="https://www.threads.com/@reply.user"><b>Reply Author</b></a><br>Nice!</p>\n<img src="tg://photo?id=media_2"/>\n</blockquote>\n<hr>\n<p><tg-emoji emoji-id="5273863760929372027">🧵</tg-emoji> <a href="tg://user?id=42">Sender</a> shared <a href="https://www.threads.com/share/BADl3Yd6fC">this video</a></p>`);
});

test("X posts render media inside parent posts, deeply nested quotes, and nested comment replies", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this post with comments",
		captionEnabled: true,
		sourceType: "twitter",
		media: [
			{ kind: "image", media: "parent-photo" },
			{ kind: "image", media: "inner-quote-photo" },
			{ kind: "image", media: "comment-photo" },
			{ kind: "video", media: "comment-quote-video" },
			{ kind: "image", media: "nested-reply-photo" },
		],
		metadata: {
			authorName: "Cinna",
			text: "Root",
			mediaCount: 0,
			quotedPost: {
				authorName: "Taelin",
				text: "Quoted reply",
				mediaCount: 0,
				parentPost: {
					authorName: "Ahmad",
					text: "Parent",
					mediaCount: 1,
					quotedPost: {
						authorName: "Layton",
						text: "Inner quote",
						mediaCount: 1,
					},
				},
			},
			comments: [
				{
					authorName: "Jason",
					text: "Comment",
					mediaCount: 1,
					quotedPost: {
						authorName: "Cited",
						text: "Comment quote",
						mediaCount: 1,
					},
					comments: [
						{
							authorName: "Nested",
							text: "Reply to comment",
							mediaCount: 1,
						},
					],
				},
			],
		},
	});

	expect(result.html).toEqual(
		`<p><b>Cinna</b><br>Root</p>
<blockquote>
<blockquote>
<p><b>Ahmad</b><br>Parent</p>
<img src="tg://photo?id=media_0"/>
<blockquote>
<p><b>Layton</b><br>Inner quote</p>
<img src="tg://photo?id=media_1"/>
</blockquote>
</blockquote>
<p><b>Taelin</b><br>Quoted reply</p>
</blockquote>
<blockquote>
<p><b>Jason</b><br>Comment</p>
<img src="tg://photo?id=media_2"/>
<blockquote>
<p><b>Cited</b><br>Comment quote</p>
<video src="tg://video?id=media_3"/>
</blockquote>
<blockquote>
<p><b>Nested</b><br>Reply to comment</p>
<img src="tg://photo?id=media_4"/>
</blockquote>
</blockquote>
<hr>
<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> Sender shared this post with comments</p>`,
	);

	const expanded = buildRichMessage({
		baseHtml: "Sender shared this image with comments",
		captionEnabled: true,
		expandComments: true,
		sourceType: "twitter",
		media: [
			{ kind: "image", media: "root-photo" },
			{ kind: "image", media: "first-photo" },
		],
		metadata: {
			authorName: "Layton",
			text: "First",
			mediaCount: 1,
			comments: [
				{ authorName: "Ahmad", text: "Second", mediaCount: 1 },
				{ authorName: "Taelin", text: "Third", mediaCount: 0 },
			],
		},
	});
	expect(expanded.html?.includes("<details>")).toEqual(false);
	expect(expanded.html).toEqual(
		`<p><b>Layton</b><br>First</p>
<img src="tg://photo?id=media_0"/>
<blockquote>
<p><b>Ahmad</b><br>Second</p>
<img src="tg://photo?id=media_1"/>
</blockquote>
<blockquote>
<p><b>Taelin</b><br>Third</p>
</blockquote>
<hr>
<p><tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji> Sender shared this image with comments</p>`,
	);
});

test("customEmoji: false omits tg-emoji tags in credit, verified badge, and Reddit stats", () => {
	const xPost = buildRichMessage({
		baseHtml: "Sender shared this post",
		captionEnabled: true,
		customEmoji: false,
		media: [],
		metadata: {
			authorHandle: "alice",
			authorName: "Alice",
			authorVerified: true,
			text: "Hello",
		},
		sourceType: "twitter",
	});
	expect(xPost.html).toEqual(
		'<p><a href="https://x.com/alice"><b>Alice</b></a><br>Hello</p>\n<hr>\n<p>Sender shared this post</p>',
	);

	const redditPost = buildRichMessage({
		baseHtml: "Sender shared this image",
		captionEnabled: true,
		customEmoji: false,
		media: [{ kind: "image", media: "photo-1" }],
		metadata: {
			title: "Title",
			subreddit: "pics",
			likeCount: 10,
			commentCount: 2,
		},
		sourceType: "reddit",
	});
	expect(redditPost.html).toEqual(
		'<h5>Title</h5>\n<img src="tg://photo?id=media_0"/>\n<p><a href="https://www.reddit.com/r/pics">r/pics</a> 🔼 10 💬 2</p>\n<p>Sender shared this image</p>',
	);
});

test("mediaCaptionHtml wraps single media in figure, attaches to slideshows, and falls back to footer for text-only posts", () => {
	const singleVideo = buildRichMessage({
		baseHtml: "",
		captionEnabled: false,
		customEmoji: false,
		media: [{ kind: "video", media: "vid-1" }],
		mediaCaptionHtml: '<a href="https://x.com/u/status/1">X video</a>',
		sourceType: "twitter",
	});
	expect(singleVideo.html).toEqual(
		'<figure><video src="tg://video?id=media_0"></video><figcaption><a href="https://x.com/u/status/1">X video</a></figcaption></figure>',
	);

	const slideshow = buildRichMessage({
		baseHtml: "",
		captionEnabled: false,
		customEmoji: false,
		media: [
			{ kind: "image", media: "img-1" },
			{ kind: "image", media: "img-2" },
		],
		mediaCaptionHtml: '<a href="https://www.instagram.com/p/1">Instagram slider</a>',
		sourceType: "instagram",
	});
	expect(slideshow.html).toEqual(
		'<tg-slideshow><img src="tg://photo?id=media_0"/><img src="tg://photo?id=media_1"/><figcaption><a href="https://www.instagram.com/p/1">Instagram slider</a></figcaption></tg-slideshow>',
	);

	const textOnlyX = buildRichMessage({
		baseHtml: "",
		captionEnabled: true,
		customEmoji: false,
		media: [],
		mediaCaptionHtml: '<a href="https://x.com/u/status/2">X post</a>',
		metadata: { authorHandle: "u", authorName: "User", text: "Just text" },
		sourceType: "twitter",
	});
	expect(textOnlyX.html).toEqual(
		'<p><a href="https://x.com/u"><b>User</b></a><br>Just text</p>\n<footer><a href="https://x.com/u/status/2">X post</a></footer>',
	);
});

test("renders author avatar custom emoji before name and moves verified check after name", () => {
	const verifiedWithAvatar = buildRichMessage({
		baseHtml: "",
		captionEnabled: true,
		media: [],
		metadata: {
			authorHandle: "alice",
			authorName: "Alice",
			authorVerified: true,
			authorAvatarEmojiId: "111222333",
			text: "Hello",
			quotedPost: {
				authorHandle: "bob",
				authorName: "Bob",
				authorAvatarEmojiId: "444555666",
				text: "Quoted",
			},
		},
		sourceType: "twitter",
	});
	expect(verifiedWithAvatar.html).toEqual(
		'<p><tg-emoji emoji-id="111222333">👤</tg-emoji> <a href="https://x.com/alice"><b>Alice</b></a> <tg-emoji emoji-id="5951665890079544884">✅</tg-emoji><br>Hello</p>\n<blockquote>\n<p><tg-emoji emoji-id="444555666">👤</tg-emoji> <a href="https://x.com/bob"><b>Bob</b></a><br>Quoted</p>\n</blockquote>',
	);

	const channelWithoutCustomEmoji = buildRichMessage({
		baseHtml: "",
		captionEnabled: true,
		customEmoji: false,
		media: [],
		metadata: {
			authorHandle: "alice",
			authorName: "Alice",
			authorVerified: true,
			authorAvatarEmojiId: "111222333",
			text: "Hello",
		},
		sourceType: "twitter",
	});
	expect(channelWithoutCustomEmoji.html).toEqual(
		'<p><a href="https://x.com/alice"><b>Alice</b></a><br>Hello</p>',
	);
});
