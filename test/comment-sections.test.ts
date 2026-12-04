import { expect, test } from "bun:test";
import { commentSections } from "../src/services/comment-sections.ts";
import { commentsAfterUrl } from "../src/services/context-message.ts";

test("comment groups honor the examples, oversized text and media boundaries", () => {
	const group = (lengths: number[], mediaAt = -1) =>
		commentSections(
			lengths.map((length, i) => ({
				text: "x".repeat(length),
				mediaCount: i === mediaAt ? 1 : 0,
			})),
			(c) => c,
		).map((section) => section.map((c) => c.text.length));
	expect(group([250, 250, 250])).toEqual([[250, 250, 250]]);
	expect(group([250, 250, 500])).toEqual([[250, 250], [500]]);
	expect(group([10000, 1])).toEqual([[10000], [1]]);
	expect(group([100, 100, 100], 1)).toEqual([[100], [100], [100]]);
	expect(group(Array(11).fill(751)).length).toEqual(10);
	expect(group([750, 1])).toEqual([[750], [1]]);
});

test("link comment counts support punctuation, captions, text links, and independent URLs", () => {
	const url = "https://x.com/paularambles/status/2097547797444911520?s=20";
	expect(commentsAfterUrl({ text: `Check this: ${url} 5, cool?` }, url)).toEqual(5);
	expect(commentsAfterUrl({ caption: `${url} 12` }, url)).toEqual(12);
	expect(commentsAfterUrl(
			{
				text: "😀 click 3!",
				entities: [{ type: "text_link", offset: 3, length: 5, url }],
			},
			url,
		)).toEqual(3);
	const other = "https://x.com/other/status/123";
	const message = { text: `${url} 5 and ${other} 2` };
	expect(commentsAfterUrl(message, url)).toEqual(5);
	expect(commentsAfterUrl(message, other)).toEqual(2);
	for (const suffix of [
		"",
		" 0",
		" later 5",
		" -2",
		" 1.5",
		" 5abc",
		" 1e3",
		" 999999999999999999999",
	]) {
		expect(commentsAfterUrl({ text: url + suffix }, url)).toEqual(0);
	}
});
