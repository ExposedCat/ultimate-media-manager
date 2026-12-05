import { Composer } from "grammy";

import {
	DEVELOPER_NOTICE_CALLBACK_PATTERN,
	DEVELOPER_NOTICE_ID,
	emitDeveloperNoticeTelemetry,
	parseDeveloperNoticeCallback,
	stripCustomEmojiFromRichMessage,
	stripDeveloperNoticeBlocks,
} from "../services/developer-notice.ts";
import type { CustomContext } from "../types/context.ts";

function isMessageNotModifiedError(error: unknown) {
	return (
		error instanceof Error && error.message.includes("message is not modified")
	);
}

export const developerNoticeController = new Composer<CustomContext>();

developerNoticeController.callbackQuery(
	DEVELOPER_NOTICE_CALLBACK_PATTERN,
	async (ctx) => {
		const parsed = parseDeveloperNoticeCallback(ctx.callbackQuery.data);
		if (!parsed) {
			await ctx.answerCallbackQuery();
			return;
		}

		if (parsed.mode === "group") {
			const message = ctx.callbackQuery.message;
			if (!message || !("rich_message" in message) || !message.rich_message) {
				await ctx.answerCallbackQuery();
				return;
			}

			const stripped = stripDeveloperNoticeBlocks(message.rich_message.blocks);
			if (!stripped.removed) {
				await ctx.answerCallbackQuery();
				return;
			}

			let modified = true;
			try {
				await ctx.editMessageText({
					blocks: stripped.blocks,
					...(message.rich_message.is_rtl && { is_rtl: true }),
				});
			} catch (error) {
				if (isMessageNotModifiedError(error)) {
					modified = false;
				} else {
					console.warn("[DeveloperNotice] Failed to dismiss group notice", {
						chatId: message.chat.id,
						messageId: message.message_id,
						error,
					});
					await ctx.answerCallbackQuery();
					return;
				}
			}

			if (modified) {
				const chatTitle =
					"title" in message.chat && message.chat.title
						? message.chat.title
						: undefined;
				emitDeveloperNoticeTelemetry(ctx.telemetry, {
					notice: DEVELOPER_NOTICE_ID,
					action: "dismissed",
					mode: "group",
					chat_id: String(message.chat.id),
					chat_type: message.chat.type,
					...(chatTitle && { chat_title: chatTitle }),
					user_id: String(ctx.from.id),
					sent_at_ms: parsed.sentAtMs,
					dismiss_delay_ms: Math.max(0, Date.now() - parsed.sentAtMs),
				});
			}

			await ctx.answerCallbackQuery();
			return;
		}

		const inlineMessageId = ctx.callbackQuery.inline_message_id;
		if (!inlineMessageId) {
			await ctx.answerCallbackQuery();
			return;
		}

		let record;
		try {
			record = await ctx.db.developerNotice.findOne({ _id: parsed.noticeId });
		} catch (error) {
			console.warn("[DeveloperNotice] Failed to load guest notice", {
				noticeId: parsed.noticeId,
				error,
			});
			await ctx.answerCallbackQuery();
			return;
		}

		if (!record || record.dismissedAt) {
			await ctx.answerCallbackQuery();
			return;
		}

		let modified = true;
		try {
			await ctx.api.editMessageTextInline(
				inlineMessageId,
				stripCustomEmojiFromRichMessage(record.cleanMessage),
			);
		} catch (error) {
			if (isMessageNotModifiedError(error)) {
				modified = false;
			} else {
				console.warn("[DeveloperNotice] Failed to dismiss guest notice", {
					noticeId: parsed.noticeId,
					chatId: record.chatId,
					error,
				});
				await ctx.answerCallbackQuery();
				return;
			}
		}

		const now = new Date();
		let newlyDismissed = false;
		try {
			const updated = await ctx.db.developerNotice.findOneAndUpdate(
				{ _id: parsed.noticeId, dismissedAt: { $exists: false } },
				{ $set: { dismissedAt: now } },
			);
			newlyDismissed = Boolean(updated.value);
		} catch (error) {
			console.warn("[DeveloperNotice] Failed to mark guest notice dismissed", {
				noticeId: parsed.noticeId,
				error,
			});
		}

		if (modified && newlyDismissed) {
			emitDeveloperNoticeTelemetry(ctx.telemetry, {
				notice: DEVELOPER_NOTICE_ID,
				action: "dismissed",
				mode: "guest",
				chat_id: String(record.chatId),
				chat_type: record.chatType,
				user_id: String(ctx.from.id),
				sent_at_ms: record.sentAt.getTime(),
				dismiss_delay_ms: Math.max(0, now.getTime() - record.sentAt.getTime()),
			});
		}

		await ctx.answerCallbackQuery();
	},
);
