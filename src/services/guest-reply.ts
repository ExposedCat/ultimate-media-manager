import type { InputRichMessageWithoutUpload } from "grammy/types";

import { sliceUtf16 } from "../helpers/text.ts";
import type { CustomContext } from "../types/context.ts";

export type GuestQueryResult = Parameters<CustomContext["answerGuestQuery"]>[0];

type GuestReplyContext = Pick<CustomContext, "answerGuestQuery">;

function stripHtml(text: string): string {
	return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function buildGuestMetadata(text: string, defaultTitle: string) {
	const plainText = stripHtml(text);
	return {
		title: sliceUtf16(plainText, 64) || defaultTitle,
		description: sliceUtf16(plainText, 128) || undefined,
	};
}

export function buildGuestTextResult(
	text: string,
	defaultTitle = "Result",
): GuestQueryResult {
	const { title, description } = buildGuestMetadata(text, defaultTitle);
	return {
		type: "article",
		id: crypto.randomUUID(),
		title,
		description,
		input_message_content: {
			message_text: text,
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
		},
	};
}

export function buildGuestRichResult(
	richMessage: InputRichMessageWithoutUpload,
	fallbackText = richMessage.html ?? richMessage.markdown ?? "",
	defaultTitle = "Result",
): GuestQueryResult {
	const { title, description } = buildGuestMetadata(fallbackText, defaultTitle);
	return {
		type: "article",
		id: crypto.randomUUID(),
		title,
		description,
		input_message_content: { rich_message: richMessage },
	};
}

export async function answerGuestText(
	ctx: GuestReplyContext,
	text: string,
	defaultTitle?: string,
) {
	return await ctx.answerGuestQuery(buildGuestTextResult(text, defaultTitle));
}

export async function answerGuestRich(
	ctx: GuestReplyContext,
	richMessage: InputRichMessageWithoutUpload,
	fallbackText?: string,
	defaultTitle?: string,
) {
	return await ctx.answerGuestQuery(
		buildGuestRichResult(richMessage, fallbackText, defaultTitle),
	);
}
