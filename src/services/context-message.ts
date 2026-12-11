import { type InputMatcher, matchInput } from "./sources.ts";

export type MessageEntityLike = {
	type: string;
	offset: number;
	length: number;
	url?: string;
};

export type MessageForwardOriginLike = {
	type: string;
	sender_user?: {
		is_bot?: boolean;
	};
};

export type MessageLike = {
	text?: string;
	caption?: string;
	from?: {
		id: number;
	};
	forward_origin?: MessageForwardOriginLike;
	entities?: MessageEntityLike[];
	caption_entities?: MessageEntityLike[];
	reply_to_message?: MessageLike | null;
};

function getMessageText(message?: MessageLike | null) {
	return message?.text ?? message?.caption ?? "";
}

function getMessageEntities(message?: MessageLike | null) {
	return message?.entities ?? message?.caption_entities ?? [];
}

function extractEntityText(message: MessageLike, entity: MessageEntityLike) {
	const text = getMessageText(message);
	return text.slice(entity.offset, entity.offset + entity.length);
}

export function extractMessageText(message?: MessageLike | null) {
	const text = getMessageText(message).trim();
	return text.length > 0 ? text : null;
}

export function extractUrlsFromMessage(message?: MessageLike | null) {
	const entities = getMessageEntities(message);
	const urls: string[] = [];

	if (!message) {
		return urls;
	}

	for (const entity of entities) {
		if (entity.type === "url") {
			urls.push(extractEntityText(message, entity));
		} else if (entity.type === "text_link" && entity.url) {
			urls.push(entity.url);
		}
	}

	return urls;
}

/** A bare URL may also include an ad flag and/or the comment count supported by its source. */
export function isStandaloneUrlMessage(message: MessageLike, url: string) {
	const text = getMessageText(message);
	if (text === url) return true;
	if (!text.startsWith(url)) return false;

	const suffix = text.slice(url.length);
	if (/^[ \t]+a\s*$/.test(suffix)) return true;

	const { type } = matchInput(url);
	if (type !== "twitter" && type !== "threads" && type !== "reddit")
		return false;

	const match = suffix.match(/^[ \t]+(?:a[ \t]+(\d+)|(\d+)(?:[ \t]+a)?)\s*$/);
	return Boolean(match && Number.isSafeInteger(Number(match[1] ?? match[2])));
}

export function shouldIgnoreForwardedMessage(
	message: MessageLike | null | undefined,
	chatType: string,
): boolean {
	if (chatType === "private") {
		return false;
	}

	const origin = message?.forward_origin;

	return (
		origin?.type === "channel" ||
		(origin?.type === "user" && origin.sender_user?.is_bot === true)
	);
}

export function findFirstMatchedUrlSource(
	messages: Array<MessageLike | null | undefined>,
	matcher: InputMatcher,
) {
	for (const sourceMessage of messages) {
		if (!sourceMessage) {
			continue;
		}

		for (const url of extractUrlsFromMessage(sourceMessage)) {
			const matchResult = matcher(url);
			if (matchResult.type) {
				return { url, sourceMessage, matchResult };
			}
		}
	}

	return null;
}

export function isBotMentioned(
	message: MessageLike | null | undefined,
	botUsername: string | null | undefined,
) {
	if (!message || !botUsername) {
		return false;
	}

	const normalizedBotUsername = botUsername.replace(/^@/, "").toLowerCase();

	return getMessageEntities(message).some((entity) => {
		if (entity.type !== "mention") {
			return false;
		}

		const mention = extractEntityText(message, entity)
			.replace(/^@/, "")
			.toLowerCase();

		return mention === normalizedBotUsername;
	});
}

export function suffixAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
): string | null {
	const text = getMessageText(message);
	const entity = getMessageEntities(message).find(
		(entity) =>
			(entity.type === "text_link" && entity.url === url) ||
			(entity.type === "url" &&
				message &&
				extractEntityText(message, entity) === url),
	);
	const start = entity ? entity.offset : text.indexOf(url);
	if (start < 0) return null;
	const end = entity ? entity.offset + entity.length : start + url.length;
	return text.slice(end);
}

/** Read a nonnegative integer immediately after this link, including text links. */
export function commentsAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
): number {
	const suffix = suffixAfterUrl(message, url);
	if (suffix === null) return 0;
	const match = suffix.match(
		/^[ \t]+(?:a[ \t]+)?(\d+)(?=$|[\s,;!?)\]}`]|\.(?!\d))/,
	);
	const value = match ? Number(match[1]) : 0;
	return Number.isSafeInteger(value) ? value : 0;
}

/** Detect the trailing `a` flag after a link that forces a developer notice. */
export function forceAdAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
): boolean {
	const suffix = suffixAfterUrl(message, url);
	if (suffix === null) return false;
	return /^[ \t]+(?:(?:\d+[ \t]+)?a|a[ \t]+\d+)\s*$/.test(suffix);
}
