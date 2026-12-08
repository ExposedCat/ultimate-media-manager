import { Composer } from "grammy";
import type { ChatMember, InputRichMessage } from "grammy/types";

import { PLATFORM_EMOJI } from "../services/rich-message.ts";
import type { SourceType } from "../services/sources.ts";
import type { CustomContext } from "../types/context.ts";

const SUPPORTED_PLATFORMS: ReadonlyArray<readonly [SourceType, string]> = [
	["instagram", "Instagram"],
	["tiktok", "TikTok"],
	["twitter", "X (Twitter)"],
	["threads", "Threads"],
	["reddit", "Reddit"],
	["youtube", "YouTube"],
	["youtubeMusic", "YouTube Music"],
	["facebook", "Facebook"],
	["linkedin", "LinkedIn"],
	["pinterest", "Pinterest"],
	["soundcloud", "SoundCloud"],
	["spotify", "Spotify"],
];

const PLATFORMS_HTML = SUPPORTED_PLATFORMS.map(
	([source, label]) => `${PLATFORM_EMOJI[source]} ${label}`,
).join("<br>");

function greetingMessage(ctx: CustomContext): InputRichMessage {
	return {
		html: ctx.i18n.t("greeting", { platforms: PLATFORMS_HTML }),
	};
}

function isChatMember(member: ChatMember): boolean {
	return (
		member.status === "member" ||
		member.status === "administrator" ||
		(member.status === "restricted" && member.is_member)
	);
}

export const startController = new Composer<CustomContext>();

startController.command(["start", "help"], async (ctx) => {
	await ctx.replyWithRichMessage(greetingMessage(ctx));
});

startController.on("my_chat_member", async (ctx) => {
	if (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") {
		return;
	}
	const { old_chat_member, new_chat_member } = ctx.myChatMember;
	if (isChatMember(old_chat_member) || !isChatMember(new_chat_member)) {
		return;
	}
	if (
		new_chat_member.status === "restricted" &&
		!new_chat_member.can_send_messages
	) {
		return;
	}
	try {
		await ctx.replyWithRichMessage(greetingMessage(ctx));
	} catch (error) {
		console.warn("[Start] Failed to send group welcome message", {
			chatId: ctx.chat.id,
			error,
		});
	}
});
