import { Composer } from "grammy";

import {
	type MessageLike,
	extractMessageText,
	extractUrlsFromMessage,
	findFirstMatchedUrlSource,
} from "../services/context-message.ts";
import { matchDownloadCommandInput } from "../services/sources.ts";
import { downloadMatchedUrl } from "../services/url-download.ts";
import type { CustomContext } from "../types/context.ts";

function getCommandUrlSource(ctx: CustomContext): {
	url: string;
	sourceMessage: MessageLike | undefined;
	optionsSuffix?: string;
} | null {
	const directMatch =
		typeof ctx.match === "string" ? ctx.match.trim() : ctx.match?.[0]?.trim();
	const directMatched = findFirstMatchedUrlSource(
		[ctx.message],
		matchDownloadCommandInput,
	);
	if (directMatched) {
		return {
			url: directMatched.url,
			sourceMessage: directMatched.sourceMessage,
		};
	}
	if (directMatch) {
		const directUrl = directMatch.split(/\s+/)[0];
		if (
			matchDownloadCommandInput(directUrl).type ||
			/^https?:\/\//i.test(directUrl) ||
			extractUrlsFromMessage(ctx.message).length > 0
		) {
			return { url: directUrl, sourceMessage: ctx.message };
		}
	}

	const repliedMessage = ctx.message?.reply_to_message;
	const repliedMatched = findFirstMatchedUrlSource(
		[repliedMessage],
		matchDownloadCommandInput,
	);
	const repliedUrl =
		repliedMatched?.url ??
		extractUrlsFromMessage(repliedMessage)[0] ??
		extractMessageText(repliedMessage);

	if (repliedUrl) {
		return {
			url: repliedUrl,
			sourceMessage: repliedMessage,
			...(directMatch && { optionsSuffix: ` ${directMatch}` }),
		};
	}

	return directMatch
		? { url: directMatch.split(/\s+/)[0], sourceMessage: ctx.message }
		: null;
}

export const downloadController = new Composer<CustomContext>();

async function handleDownloadCommand(
	ctx: CustomContext,
	next: () => Promise<void>,
) {
	if (!ctx.message || !ctx.from || !ctx.chat) {
		await next();
		return;
	}

	const urlSource = getCommandUrlSource(ctx);
	if (!urlSource) {
		console.info("[/download] No URL found in command or reply", {
			userId: ctx.from.id,
			chatId: ctx.chat.id,
			messageId: ctx.message.message_id,
		});
		await next();
		return;
	}

	console.info("[/download] Processing URL", {
		userId: ctx.from.id,
		chatId: ctx.chat.id,
		messageId: ctx.message.message_id,
		url: urlSource.url,
	});

	const sent = await downloadMatchedUrl(
		ctx,
		urlSource.url,
		matchDownloadCommandInput,
		urlSource.sourceMessage,
		urlSource.optionsSuffix,
	);

	console.info("[/download] Completed", {
		userId: ctx.from.id,
		chatId: ctx.chat.id,
		messageId: ctx.message.message_id,
		url: urlSource.url,
		sent,
	});
	return true;
}

const downloadCommands = downloadController.chatType([
	"supergroup",
	"private",
	"group",
]);

downloadCommands.command("download", handleDownloadCommand);
