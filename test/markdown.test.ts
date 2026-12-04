import { expect, test } from "bun:test";

import { renderMarkdown } from "../src/helpers/markdown.ts";

test("renders Markdown web links as safe Telegram HTML", () => {
	expect(renderMarkdown(
			'See [this <post>](https://example.com/watch?a=1&b=2) & "enjoy"',
		)).toEqual('See <a href="https://example.com/watch?a=1&amp;b=2">this &lt;post&gt;</a> &amp; &quot;enjoy&quot;');
});

test("supports balanced parentheses and escaped Markdown punctuation", () => {
	expect(renderMarkdown("Read [the \\[docs\\]](https://example.com/a_(b\\))) now")).toEqual('Read <a href="https://example.com/a_(b))">the [docs]</a> now');
});

test("leaves malformed and unsafe Markdown links as escaped text", () => {
	expect(renderMarkdown(
			"[unsafe](javascript:alert(1)) [relative](/page) [broken](https://example.com",
		)).toEqual("[unsafe](javascript:alert(1)) [relative](/page) [broken](https://example.com");
});

test("renders nested emphasis and leaves unmatched markers literal", () => {
	expect(renderMarkdown("**bold *italic*** and *italic **bold***, **open")).toEqual("<b>bold <i>italic</i></b> and <i>italic <b>bold</b></i>, **open");
});

test("escapes code without interpreting its Markdown", () => {
	expect(renderMarkdown("`**<b>&**`\n\n```js\n*literal* <b>&\n```\nend")).toEqual("<code>**&lt;b&gt;&amp;**</code>\n\n<pre>*literal* &lt;b&gt;&amp;</pre>\nend");
});

test("escapes HTML and retains unsupported block and image syntax", () => {
	expect(renderMarkdown(
			"# Title\n\n- **item**\n\n![image](https://example.com/a)\n<b>raw</b>",
		)).toEqual("# Title\n\n- <b>item</b>\n\n![image](https://example.com/a)\n&lt;b&gt;raw&lt;/b&gt;");
});

test("preserves line breaks and escapes text inside formatted links", () => {
	expect(renderMarkdown(
			"first\n\n[*<label>*](https://example.com/?a=1&b=2)\nlast\n",
		)).toEqual('first\n\n<a href="https://example.com/?a=1&amp;b=2"><i>&lt;label&gt;</i></a>\nlast\n');
});
