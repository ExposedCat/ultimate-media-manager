import type { MessageEntity } from "grammy/types";

import { escapeHtml } from "./html.ts";

/** A UTF-16 range of the text replaced by ready-made inline HTML. */
export type InlineReplacement = {
	offset: number;
	length: number;
	html: string;
};

type Span = MessageEntity | (InlineReplacement & { type: "replacement" });

const BLOCK_TYPES = new Set(["blockquote", "expandable_blockquote", "pre"]);

/**
 * Convert a slice of a Telegram message with its entities to rich-message
 * HTML. Rich HTML collapses literal newlines, so lines are joined with `<br>`,
 * text becomes paragraphs, and quotes and code blocks become separate blocks.
 */
export function entitiesToRichHtml(
	text: string,
	entities: MessageEntity[] = [],
	options: {
		start?: number;
		end?: number;
		replacements?: InlineReplacement[];
	} = {},
): string {
	const start = options.start ?? 0;
	const end = options.end ?? text.length;
	const spans = nest(
		clip(
			[
				...entities,
				...(options.replacements ?? []).map((replacement) => ({
					...replacement,
					type: "replacement" as const,
				})),
			],
			start,
			end,
		),
	);
	const blocks: string[] = [];
	let cursor = start;
	const pushParagraph = (from: number, to: number) => {
		const html = trimBreaks(
			renderInline(text, clip(spans, from, to), from, to),
		);
		if (html) blocks.push(`<p>${html}</p>`);
	};

	for (const block of topLevelBlocks(spans)) {
		pushParagraph(cursor, block.offset);
		const blockEnd = block.offset + block.length;
		if (block.type === "pre") {
			const code = escapeHtml(text.slice(block.offset, blockEnd));
			blocks.push(
				block.language
					? `<pre><code class="language-${escapeHtml(block.language)}">${code}</code></pre>`
					: `<pre>${code}</pre>`,
			);
		} else {
			const inner = trimBreaks(
				renderInline(
					text,
					clip(
						spans.filter((span) => span !== block),
						block.offset,
						blockEnd,
					),
					block.offset,
					blockEnd,
				),
			);
			if (inner) {
				blocks.push(
					block.type === "expandable_blockquote"
						? `<blockquote expandable>${inner}</blockquote>`
						: `<blockquote>${inner}</blockquote>`,
				);
			}
		}
		cursor = blockEnd;
	}
	pushParagraph(cursor, end);
	return blocks.join("\n");
}

function trimBreaks(html: string) {
	return html.replace(/^(?:<br>|\s)+|(?:<br>|\s)+$/g, "");
}

function clip(spans: Span[], start: number, end: number): Span[] {
	return spans
		.flatMap((span) => {
			const from = Math.max(span.offset, start);
			const to = Math.min(span.offset + span.length, end);
			// A replacement is either kept whole or dropped, never cut in half.
			if (
				span.type === "replacement" &&
				(from !== span.offset || to !== span.offset + span.length)
			) {
				return [];
			}
			return to > from ? [{ ...span, offset: from, length: to - from }] : [];
		})
		.sort((a, b) => a.offset - b.offset || b.length - a.length);
}

/** Split spans that cross an earlier span's end, so all spans nest. */
function nest(input: Span[]): Span[] {
	let spans = input;
	for (let changed = true; changed; ) {
		changed = false;
		spans = spans.flatMap((span): Span[] => {
			if (span.type === "replacement") return [span];
			const end = span.offset + span.length;
			const split = spans.find(
				(other) =>
					other.offset < span.offset &&
					other.offset + other.length > span.offset &&
					other.offset + other.length < end,
			);
			if (!split) return [span];
			changed = true;
			const at = split.offset + split.length;
			return [
				{ ...span, length: at - span.offset },
				{ ...span, offset: at, length: end - at },
			];
		});
	}
	return spans.sort((a, b) => a.offset - b.offset || b.length - a.length);
}

function topLevelBlocks(spans: Span[]) {
	const blocks: Extract<
		Span,
		{ type: "blockquote" | "expandable_blockquote" | "pre" }
	>[] = [];
	let coveredUntil = -1;
	for (const span of spans) {
		if (
			span.offset < coveredUntil ||
			!BLOCK_TYPES.has(span.type) ||
			// A replacement inside a code block cannot be rendered there.
			span.type === "replacement"
		) {
			continue;
		}
		blocks.push(span as (typeof blocks)[number]);
		coveredUntil = span.offset + span.length;
	}
	return blocks;
}

function renderInline(
	text: string,
	spans: Span[],
	start: number,
	end: number,
): string {
	let html = "";
	let cursor = start;
	for (let index = 0; index < spans.length; index++) {
		const span = spans[index];
		if (span.offset < cursor || span.offset >= end) continue;
		const spanEnd = Math.min(span.offset + span.length, end);
		html += plain(text.slice(cursor, span.offset));
		if (span.type === "replacement") {
			html += span.html;
		} else if (span.type === "code" || span.type === "pre") {
			html += `<code>${escapeHtml(text.slice(span.offset, spanEnd))}</code>`;
		} else {
			const children = clip(
				spans.slice(index + 1).filter((child) => child.offset < spanEnd),
				span.offset,
				spanEnd,
			);
			html += wrap(span, renderInline(text, children, span.offset, spanEnd));
		}
		cursor = spanEnd;
	}
	return html + plain(text.slice(cursor, end));
}

function plain(text: string) {
	return escapeHtml(text).replace(/\r\n|\r|\n/g, "<br>");
}

function wrap(entity: MessageEntity, inner: string): string {
	switch (entity.type) {
		case "bold":
			return `<b>${inner}</b>`;
		case "italic":
			return `<i>${inner}</i>`;
		case "underline":
			return `<u>${inner}</u>`;
		case "strikethrough":
			return `<s>${inner}</s>`;
		case "spoiler":
			return `<tg-spoiler>${inner}</tg-spoiler>`;
		case "text_link":
			return `<a href="${escapeHtml(entity.url)}">${inner}</a>`;
		case "text_mention":
			return `<a href="tg://user?id=${entity.user.id}">${inner}</a>`;
		case "custom_emoji":
			return `<tg-emoji emoji-id="${escapeHtml(entity.custom_emoji_id)}">${inner}</tg-emoji>`;
		case "date_time":
			return `<tg-time unix="${entity.unix_time}" format="${escapeHtml(entity.date_time_format)}">${inner}</tg-time>`;
		default:
			// URLs, mentions, hashtags and similar are detected again by Telegram.
			return inner;
	}
}
