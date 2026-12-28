import { parseLinkLanguage } from "./languages.ts";
import {
	type InputMatcher,
	type SourceType,
	matchInput,
	supportsComments,
	supportsLanguages,
} from "./sources.ts";

export type LinkOptions = {
	comments: number;
	languages?: string[];
};

type ParsedLinkSuffix = {
	comments?: number;
	languages?: string[];
	consumed: number;
};

type MessageEntityLike = {
	type: string;
	offset: number;
	length: number;
	url?: string;
};

type MessageForwardOriginLike = {
	type: string;
	sender_user?: {
		is_bot?: boolean;
	};
};

type RichTextLike =
	| string
	| RichTextLike[]
	| {
			type: string;
			url?: string;
			text?: RichTextLike;
	  };

type RichBlockCaptionLike = {
	text?: RichTextLike;
	credit?: RichTextLike;
};

type RichBlockLike = {
	type?: string;
	text?: RichTextLike;
	credit?: RichTextLike;
	summary?: RichTextLike;
	caption?: RichBlockCaptionLike | RichTextLike;
	blocks?: RichBlockLike[];
	items?: Array<{ blocks?: RichBlockLike[] }>;
	cells?: Array<Array<{ text?: RichTextLike }>>;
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
	rich_message?: {
		blocks?: RichBlockLike[];
	};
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

function collectRichTextUrls(
	node: RichTextLike | undefined,
	urls: string[],
): void {
	if (!node || typeof node === "string") return;
	if (Array.isArray(node)) {
		for (const item of node) {
			collectRichTextUrls(item, urls);
		}
		return;
	}
	if (node.type === "url" && typeof node.url === "string") {
		urls.push(node.url);
	}
	if (node.text !== undefined) {
		collectRichTextUrls(node.text, urls);
	}
}

function collectRichBlockUrls(block: RichBlockLike, urls: string[]): void {
	collectRichTextUrls(block.credit, urls);
	collectRichTextUrls(block.text, urls);
	collectRichTextUrls(block.summary, urls);
	if (block.caption) {
		if (
			typeof block.caption === "object" &&
			!Array.isArray(block.caption) &&
			!("type" in block.caption)
		) {
			collectRichTextUrls(block.caption.credit, urls);
			collectRichTextUrls(block.caption.text, urls);
		} else {
			collectRichTextUrls(block.caption, urls);
		}
	}
	if (block.blocks) {
		for (const child of block.blocks) {
			collectRichBlockUrls(child, urls);
		}
	}
	if (block.items) {
		for (const item of block.items) {
			if (item.blocks) {
				for (const child of item.blocks) {
					collectRichBlockUrls(child, urls);
				}
			}
		}
	}
	if (block.cells) {
		for (const row of block.cells) {
			for (const cell of row) {
				collectRichTextUrls(cell.text, urls);
			}
		}
	}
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

	const richBlocks = message.rich_message?.blocks;
	if (richBlocks?.length) {
		for (let i = richBlocks.length - 1; i >= 0; i--) {
			collectRichBlockUrls(richBlocks[i], urls);
		}
	}

	return urls;
}

function parseSafeCount(token: string): number | null {
	if (!/^\d+$/.test(token)) return null;
	const value = Number(token);
	return Number.isSafeInteger(value) ? value : null;
}

function isLanguageBoundary(
	suffix: string,
	consumed: number,
	nextUrlRelativeOffset?: number,
): boolean {
	const rest = suffix.slice(consumed);
	if (/^[ \t]*(?:$|[\r\n])/.test(rest)) return true;
	if (/^[ \t]*[)\]}](?=$|[\s.,;!?])/.test(rest)) return true;
	if (/^[ \t]+https?:\/\//i.test(rest)) return true;
	if (nextUrlRelativeOffset !== undefined) {
		const spaces = rest.match(/^[ \t]+/)?.[0].length ?? 0;
		if (spaces > 0 && consumed + spaces === nextUrlRelativeOffset) return true;
	}
	return false;
}

function parseLinkSuffix(
	suffix: string,
	options: {
		allowComments: boolean;
		allowLanguages: boolean;
		nextUrlRelativeOffset?: number;
	},
): ParsedLinkSuffix {
	const { allowComments, allowLanguages, nextUrlRelativeOffset } = options;
	const countMatch = allowComments
		? suffix.match(/^[ \t]+(\d+)(?=$|[\s,;!?)\]}`]|\.(?!\d))/)
		: null;
	const leadingCount = countMatch ? parseSafeCount(countMatch[1]) : null;
	if (countMatch && leadingCount !== null) {
		if (allowLanguages) {
			const langMatch = suffix
				.slice(countMatch[0].length)
				.match(/^[ \t]+([a-z0-9-]+)(?=$|[\s)\]}`])/i);
			const languages = langMatch ? parseLinkLanguage(langMatch[1]) : null;
			if (langMatch && languages) {
				const consumed = countMatch[0].length + langMatch[0].length;
				if (isLanguageBoundary(suffix, consumed, nextUrlRelativeOffset)) {
					return { comments: leadingCount, languages, consumed };
				}
			}
		}
		return { comments: leadingCount, consumed: countMatch[0].length };
	}

	if (allowLanguages) {
		const langMatch = suffix.match(/^[ \t]+([a-z0-9-]+)(?=$|[\s)\]}`])/i);
		const languages = langMatch ? parseLinkLanguage(langMatch[1]) : null;
		if (langMatch && languages) {
			const afterLangOffset = langMatch[0].length;
			if (allowComments) {
				const trailingCountMatch = suffix
					.slice(afterLangOffset)
					.match(/^[ \t]+(\d+)(?=$|[\s)\]}`])/);
				const trailingCount = trailingCountMatch
					? parseSafeCount(trailingCountMatch[1])
					: null;
				if (trailingCountMatch && trailingCount !== null) {
					const consumed = afterLangOffset + trailingCountMatch[0].length;
					if (isLanguageBoundary(suffix, consumed, nextUrlRelativeOffset)) {
						return { comments: trailingCount, languages, consumed };
					}
				}
			}
			if (isLanguageBoundary(suffix, afterLangOffset, nextUrlRelativeOffset)) {
				return { languages, consumed: afterLangOffset };
			}
		}
	}

	return { consumed: 0 };
}

/** A bare URL may also include comment count and/or language flags supported by its source. */
export function isStandaloneUrlMessage(message: MessageLike, url: string) {
	const text = getMessageText(message);
	if (text === url) return true;
	if (!text.startsWith(url)) return false;

	const { type } = matchInput(url);
	const allowComments = supportsComments(type);
	const allowLanguages = supportsLanguages(type);
	if (!allowComments && !allowLanguages) return false;

	const suffix = text.slice(url.length);
	const parsed = parseLinkSuffix(suffix, { allowComments, allowLanguages });
	return parsed.consumed > 0 && /^\s*$/.test(suffix.slice(parsed.consumed));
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

export function optionsWithoutBotMention(
	message: MessageLike | null | undefined,
	botUsername: string | null | undefined,
): string | null {
	if (!message || !botUsername) return null;
	const text = getMessageText(message);
	const normalizedBotUsername = botUsername.replace(/^@/, "").toLowerCase();
	const entity = getMessageEntities(message).find(
		(candidate) =>
			candidate.type === "mention" &&
			extractEntityText(message, candidate).replace(/^@/, "").toLowerCase() ===
				normalizedBotUsername,
	);
	if (!entity) return null;
	const remainder = [
		text.slice(0, entity.offset).trim(),
		text.slice(entity.offset + entity.length).trim(),
	]
		.filter(Boolean)
		.join(" ");
	return remainder ? ` ${remainder}` : null;
}

export type ParsedGuestCommand = {
	command: string;
	args: string;
};

function stripSingleBotMention(
	message: MessageLike,
	normalizedBotUsername: string,
): string | null {
	const text = getMessageText(message);
	const entity = getMessageEntities(message).find(
		(candidate) =>
			candidate.type === "mention" &&
			extractEntityText(message, candidate).replace(/^@/, "").toLowerCase() ===
				normalizedBotUsername,
	);

	if (entity) {
		const before = text.slice(0, entity.offset).trim();
		const after = text.slice(entity.offset + entity.length).trim();
		if (before && !before.startsWith("/")) return null;
		return [before, after].filter(Boolean).join(" ");
	}

	const trimmed = text.trim();
	const escaped = normalizedBotUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const leading = trimmed.match(new RegExp(`^@${escaped}(?:\\s+([\\s\\S]*))?$`, "i"));
	if (leading) return (leading[1] ?? "").trim();

	const trailing = trimmed.match(new RegExp(`^([\\s\\S]+?)\\s+@${escaped}$`, "i"));
	if (trailing) return trailing[1].trim();

	return trimmed;
}

export function parseGuestCommand(
	message: MessageLike | null | undefined,
	botUsername: string | null | undefined,
): ParsedGuestCommand | null {
	if (!message || !botUsername) return null;
	const normalizedBotUsername = botUsername.replace(/^@/, "").toLowerCase();
	const body = stripSingleBotMention(message, normalizedBotUsername);
	if (!body) return null;

	const match = body.match(
		/^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*))?$/i,
	);
	if (!match) return null;

	const targetBot = match[2]?.toLowerCase();
	if (targetBot && targetBot !== normalizedBotUsername) return null;

	return {
		command: match[1].toLowerCase(),
		args: (match[3] ?? "").trim(),
	};
}

function urlSuffixContext(
	message: MessageLike | null | undefined,
	url: string,
): { suffix: string; nextUrlRelativeOffset?: number } | null {
	const text = getMessageText(message);
	const entities = getMessageEntities(message);
	const entity = entities.find(
		(entity) =>
			(entity.type === "text_link" && entity.url === url) ||
			(entity.type === "url" &&
				message &&
				extractEntityText(message, entity) === url),
	);
	const start = entity ? entity.offset : text.indexOf(url);
	if (start < 0) return null;
	const end = entity ? entity.offset + entity.length : start + url.length;
	let nextUrlOffset: number | undefined;
	for (const candidate of entities) {
		if (
			(candidate.type === "url" || candidate.type === "text_link") &&
			candidate.offset >= end &&
			(nextUrlOffset === undefined || candidate.offset < nextUrlOffset)
		) {
			nextUrlOffset = candidate.offset;
		}
	}
	return {
		suffix: text.slice(end),
		...(nextUrlOffset !== undefined && {
			nextUrlRelativeOffset: nextUrlOffset - end,
		}),
	};
}

export function suffixAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
): string | null {
	return urlSuffixContext(message, url)?.suffix ?? null;
}

export function linkOptionsAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
	sourceType: SourceType | null | undefined = matchInput(url).type,
	overrideSuffix?: string | null,
): LinkOptions {
	const allowComments = supportsComments(sourceType);
	const allowLanguages = supportsLanguages(sourceType);
	if (!allowComments && !allowLanguages) {
		return { comments: 0 };
	}

	const baseContext = urlSuffixContext(message, url);
	const base = baseContext
		? parseLinkSuffix(baseContext.suffix, {
				allowComments,
				allowLanguages,
				nextUrlRelativeOffset: baseContext.nextUrlRelativeOffset,
			})
		: { consumed: 0 };

	if (!overrideSuffix) {
		return {
			comments: base.comments ?? 0,
			...(base.languages !== undefined && { languages: base.languages }),
		};
	}

	const override = parseLinkSuffix(overrideSuffix, {
		allowComments,
		allowLanguages,
	});
	return {
		comments: override.comments ?? base.comments ?? 0,
		...(override.languages !== undefined
			? { languages: override.languages }
			: base.languages !== undefined && { languages: base.languages }),
	};
}

/** Read a nonnegative integer immediately after this link, including text links. */
export function commentsAfterUrl(
	message: MessageLike | null | undefined,
	url: string,
): number {
	const context = urlSuffixContext(message, url);
	if (!context) return 0;
	return (
		parseLinkSuffix(context.suffix, {
			allowComments: true,
			allowLanguages: true,
			nextUrlRelativeOffset: context.nextUrlRelativeOffset,
		}).comments ?? 0
	);
}
