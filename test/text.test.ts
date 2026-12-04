import { expect, test } from "bun:test";

import { sliceUtf16, truncateText } from "../src/helpers/text.ts";

function hasLoneSurrogate(text: string) {
	return !text.isWellFormed();
}

test("sliceUtf16 does not split a surrogate pair at the limit", () => {
	const prefix =
		"Republican leader embarrassed by Ali G film says he plans to sue Sacha Baron Cohen: ‘A liar and a pervert’\nr/politics 🔼 1,689 ";
	const text = `${prefix}💬 512`;
	const sliced = sliceUtf16(text, prefix.length + 1);

	expect(sliced).toEqual(prefix);
	expect(hasLoneSurrogate(sliced)).toEqual(false);
});

test("sliceUtf16 keeps complete pairs and short strings intact", () => {
	expect(sliceUtf16("a💬b", 3)).toEqual("a💬");
	expect(sliceUtf16("a💬", 10)).toEqual("a💬");
	expect(sliceUtf16("💬", 1)).toEqual("");
	expect(sliceUtf16("abc", 0)).toEqual("");
});

test("truncateText never leaves a lone surrogate before the ellipsis", () => {
	for (let max = 2; max < 12; max++) {
		const result = truncateText("ab💬cd🔼ef😢gh", max);
		expect(hasLoneSurrogate(result)).toEqual(false);
	}
});
