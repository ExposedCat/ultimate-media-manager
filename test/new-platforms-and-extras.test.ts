import { expect, test } from "bun:test";

import { buildRichMessage } from "../src/services/rich-message.ts";

test("renders X poll and Community Note on root tweets without breaking quoted tweets", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this post",
		captionEnabled: true,
		media: [],
		metadata: {
			authorHandle: "alice",
			authorName: "Alice",
			text: "Which runtime?",
			poll: {
				choices: [
					{ label: "Bun", count: 750, percentage: 75 },
					{ label: "Node", count: 250, percentage: 25 },
				],
				totalVotes: 1000,
				ended: true,
			},
			communityNote: "Both runtimes support Web Fetch API.",
		},
		sourceType: "twitter",
	});

	expect(result.html).toContain('<blockquote><tg-emoji emoji-id="5931472654660800739">📊</tg-emoji> <b>Final results</b> · 1,000 votes<br><b>• Bun — 75%</b><br>• Node — 25%</blockquote>');
	expect(result.html).toContain('<blockquote><tg-emoji emoji-id="5879785854284599288">ℹ️</tg-emoji> <b>Readers added context</b><br>Both runtimes support Web Fetch API.</blockquote>');
});

test("renders Bluesky microblog posts with profile links and quoted posts", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this post",
		captionEnabled: true,
		media: [{ kind: "image", media: "photo-1" }],
		metadata: {
			authorHandle: "bsky.app",
			authorName: "Bluesky",
			authorAvatarEmojiId: "12345",
			text: "Hello decentralized world",
			mediaCount: 1,
			quotedPost: {
				authorHandle: "jay.bsky.team",
				authorName: "Jay",
				text: "Original post",
				mediaCount: 0,
			},
		},
		sourceType: "bluesky",
	});

	expect(result.html).toContain('<a href="https://bsky.app/profile/bsky.app"><b>Bluesky</b></a>');
	expect(result.html).toContain('<tg-emoji emoji-id="12345">👤</tg-emoji>');
	expect(result.html).toContain("<blockquote>\n<p><a href=\"https://bsky.app/profile/jay.bsky.team\"><b>Jay</b></a><br>Original post</p>\n</blockquote>");
	expect(result.html).toContain('<tg-emoji emoji-id="5343738467903881821">🦋</tg-emoji> Sender shared this post');
});

test("renders platform comments with author avatars, profile links, and likes on YouTube", () => {
	const result = buildRichMessage({
		baseHtml: "Sender shared this video with comments",
		captionEnabled: true,
		media: [{ kind: "video", media: "video-1" }],
		metadata: {
			text: "Official music video",
			mediaCount: 1,
			comments: [
				{
					authorHandle: "RickAstley",
					authorName: "Rick Astley",
					authorAvatarEmojiId: "999",
					likeCount: 42000,
					text: "Never gonna give you up",
				},
			],
		},
		sourceType: "youtubeVideo",
	});

	expect(result.html).toContain('<video src="tg://video?id=media_0"/>');
	expect(result.html).toContain('<tg-emoji emoji-id="999">👤</tg-emoji> <a href="https://www.youtube.com/@RickAstley"><b>Rick Astley</b></a> · <tg-emoji emoji-id="5992199545151295755">👍</tg-emoji> 42,000');
	expect(result.html).toContain("Never gonna give you up");
});
