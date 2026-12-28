import { Composer } from "grammy";
import type { ChatMember, InputRichMessageWithoutUpload } from "grammy/types";

import { parseGuestCommand } from "../services/context-message.ts";
import { answerGuestRich } from "../services/guest-reply.ts";
import { PLATFORM_EMOJI } from "../services/rich-message.ts";
import type { SourceType } from "../services/sources.ts";
import type { CustomContext } from "../types/context.ts";

const SUPPORTED_PLATFORMS: readonly SourceType[] = [
	"instagram",
	"tiktok",
	"twitter",
	"threads",
	"bluesky",
	"reddit",
	"youtube",
	"youtubeMusic",
	"facebook",
	"linkedin",
	"pinterest",
	"soundcloud",
	"spotify",
	"twitch",
	"vimeo",
	"coub",
	"streamable",
	"redgifs",
	"imgur",
];

const PLATFORMS_HTML = SUPPORTED_PLATFORMS.map(
	(source) => PLATFORM_EMOJI[source],
).join(" ");

function greetingMessage(ctx: CustomContext): InputRichMessageWithoutUpload {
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

async function handleGreetingCommand(ctx: CustomContext) {
	const message = greetingMessage(ctx);
	if (ctx.guestMessage) {
		await answerGuestRich(ctx, message);
		return;
	}
	await ctx.replyWithRichMessage(message);
}

startController.command(["start", "help"], handleGreetingCommand);

startController.on(
	["guest_message:text", "guest_message:caption"],
	async (ctx, next) => {
		const parsed = parseGuestCommand(ctx.guestMessage, ctx.me.username);
		if (parsed?.command !== "start" && parsed?.command !== "help") {
			await next();
			return;
		}
		await handleGreetingCommand(ctx);
	},
);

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
