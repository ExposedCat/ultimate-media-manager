import { Composer } from "grammy";

import {
	extractMessageText,
	findFirstMatchedUrlSource,
	isBotMentioned,
	optionsWithoutBotMention,
} from "../services/context-message.ts";
import { matchDownloadCommandInput } from "../services/sources.ts";
import { downloadMatchedUrl } from "../services/url-download.ts";
import type { CustomContext } from "../types/context.ts";

function getLogContext(ctx: CustomContext) {
	return {
		userId: ctx.from?.id,
		chatId: ctx.chat?.id,
		messageId: ctx.msg?.message_id,
		isGuestMessage: Boolean(ctx.guestMessage),
		hasReply: Boolean(ctx.msg?.reply_to_message),
	};
}

function isGuestReplyToBotMessage(ctx: CustomContext) {
	return (
		Boolean(ctx.guestMessage) &&
		ctx.msg?.reply_to_message?.from?.id === ctx.me.id &&
		!isBotMentioned(ctx.msg, ctx.me.username)
	);
}

function getContextUrlSource(ctx: CustomContext) {
	const message = ctx.msg;
	if (!message || isGuestReplyToBotMessage(ctx)) {
		return null;
	}

	return findFirstMatchedUrlSource(
		[message, message.reply_to_message],
		matchDownloadCommandInput,
	);
}

export const contextMessageController = new Composer<CustomContext>();

contextMessageController
	.chatType(["supergroup", "private", "group"])
	.on(
		[
			"message:text",
			"message:caption",
			"guest_message:text",
			"guest_message:caption",
		],
		async (ctx, next) => {
			if (!ctx.from || !ctx.chat || !ctx.msg) {
				console.warn(
					"[MentionDownload] Missing context fields",
					getLogContext(ctx),
				);
				await next();
				return;
			}

			if (!ctx.guestMessage && !ctx.msg.reply_to_message) {
				await next();
				return;
			}

			if (!ctx.guestMessage && !isBotMentioned(ctx.msg, ctx.me.username)) {
				await next();
				return;
			}

			const urlSource = getContextUrlSource(ctx);
			if (!urlSource) {
				console.info("[MentionDownload] No URL found in context message", {
					...getLogContext(ctx),
					isBotGuestReply: isGuestReplyToBotMessage(ctx),
					repliedText:
						ctx.msg.reply_to_message?.text ??
						ctx.msg.reply_to_message?.caption ??
						null,
					triggerText: ctx.msg.text ?? ctx.msg.caption ?? null,
				});
				await next();
				return;
			}

			console.info("[MentionDownload] Processing context URL", {
				...getLogContext(ctx),
				url: urlSource.url,
			});

			const guestText = ctx.guestMessage ? extractMessageText(ctx.msg) : null;
			const optionsSuffix =
				urlSource.sourceMessage !== ctx.msg
					? isBotMentioned(ctx.msg, ctx.me.username)
						? optionsWithoutBotMention(ctx.msg, ctx.me.username)
						: guestText
							? ` ${guestText}`
							: null
					: undefined;

			const sent = await downloadMatchedUrl(
				ctx,
				urlSource.url,
				urlSource.matchResult,
				urlSource.sourceMessage,
				optionsSuffix,
			);
			if (!sent) {
				console.info("[MentionDownload] Matched flow did not send a response", {
					...getLogContext(ctx),
					url: urlSource.url,
				});
				await next();
				return;
			}

			console.info("[MentionDownload] Completed", {
				...getLogContext(ctx),
				url: urlSource.url,
			});
		},
	);
