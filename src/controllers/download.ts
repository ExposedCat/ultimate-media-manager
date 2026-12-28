import { Composer } from "grammy";

import {
	type MessageLike,
	extractMessageText,
	extractUrlsFromMessage,
	findFirstMatchedUrlSource,
	parseGuestCommand,
} from "../services/context-message.ts";
import { matchDownloadCommandInput } from "../services/sources.ts";
import { downloadMatchedUrl } from "../services/url-download.ts";
import type { CustomContext } from "../types/context.ts";

function getCommandUrlSource(
	message: MessageLike,
	directMatch: string,
): {
	url: string;
	sourceMessage: MessageLike | undefined;
	optionsSuffix?: string;
} | null {
	const directMatched = findFirstMatchedUrlSource(
		[message],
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
			extractUrlsFromMessage(message).length > 0
		) {
			return { url: directUrl, sourceMessage: message };
		}
	}

	const repliedMessage = message.reply_to_message;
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
			sourceMessage: repliedMessage ?? undefined,
			...(directMatch && { optionsSuffix: ` ${directMatch}` }),
		};
	}

	return directMatch
		? { url: directMatch.split(/\s+/)[0], sourceMessage: message }
		: null;
}

export const downloadController = new Composer<CustomContext>();

async function handleDownloadCommand(
	ctx: CustomContext,
	directMatch: string,
	next: () => Promise<void>,
) {
	const message = ctx.message ?? ctx.guestMessage;
	if (!message || !ctx.from || !ctx.chat) {
		await next();
		return;
	}

	const urlSource = getCommandUrlSource(message, directMatch);
	if (!urlSource) {
		console.info("[/download] No URL found in command or reply", {
			userId: ctx.from.id,
			chatId: ctx.chat.id,
			messageId: message.message_id,
		});
		await next();
		return;
	}

	console.info("[/download] Processing URL", {
		userId: ctx.from.id,
		chatId: ctx.chat.id,
		messageId: message.message_id,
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
		messageId: message.message_id,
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

downloadCommands.command("download", (ctx, next) =>
	handleDownloadCommand(ctx, ctx.match.trim(), next),
);

downloadCommands.on(
	["guest_message:text", "guest_message:caption"],
	async (ctx, next) => {
		const parsed = parseGuestCommand(ctx.guestMessage, ctx.me.username);
		if (parsed?.command !== "download") {
			await next();
			return;
		}
		await handleDownloadCommand(ctx, parsed.args, next);
	},
);
