import type {
	InputRichMessageWithoutUpload,
	MessageEntity,
} from "grammy/types";

import {
	type InlineReplacement,
	entitiesToRichHtml,
} from "../helpers/entities.ts";
import { escapeHtml } from "../helpers/html.ts";
import type { CustomContext } from "../types/context.ts";
import { cacheDownloadedMedia } from "./cache-media.ts";
import { downloadMediaForUrl } from "./download-media.ts";
import { classifyMediaSendFailure, isCachedMediaInvalid } from "./failure.ts";
import { responseLanguages } from "./languages.ts";
import { deleteCachedMedia, getCachedMedia } from "./media-file-cache.ts";
import {
	type RichMessageData,
	buildRichContent,
	buildSenderCredit,
} from "./rich-message.ts";
import { responseSlideshowDelay } from "./slideshow.ts";
import {
	type SourceType,
	matchDownloadCommandInput,
	normalizeInputUrl,
} from "./sources.ts";
import { cachedMediaItems } from "./url-download.ts";

/** A `{link}` or `{link:caption}` mark in a channel post. */
export type ChannelPostMark = {
	offset: number;
	length: number;
	url: string;
	sourceType: SourceType;
	caption: boolean;
};

export type ChannelPostContent = {
	html: string;
	media: NonNullable<InputRichMessageWithoutUpload["media"]>;
};

type ChannelPost = {
	chat: { id: number };
	message_id: number;
	text: string;
	entities?: MessageEntity[];
};

const MARK_PATTERN = /\{\s*([^{}\s]+?)(?:\s*:\s*(caption))?\s*\}/gi;

export function findChannelPostMarks(
	text: string,
	entities: MessageEntity[] = [],
): ChannelPostMark[] {
	const marks: ChannelPostMark[] = [];
	for (const match of text.matchAll(MARK_PATTERN)) {
		const token = match[1];
		const tokenStart = match.index + match[0].indexOf(token);
		const tokenEnd = tokenStart + token.length;
		// `{text}` may also wrap a hyperlink instead of a visible URL.
		const link = entities.find(
			(entity): entity is MessageEntity.TextLinkMessageEntity =>
				entity.type === "text_link" &&
				entity.offset < tokenEnd &&
				entity.offset + entity.length > tokenStart,
		);
		const url = normalizeInputUrl(link?.url ?? token);
		const { type } = matchDownloadCommandInput(url);
		if (!type) continue;
		marks.push({
			offset: match.index,
			length: match[0].length,
			url,
			sourceType: type,
			caption: match[2] !== undefined,
		});
	}
	return marks;
}

export function buildChannelLink(ctx: CustomContext, mark: ChannelPostMark) {
	return buildSenderCredit(
		mark.sourceType,
		`<a href="${escapeHtml(mark.url)}">${ctx.i18n.t(`channelLink.${mark.sourceType}`)}</a>`,
	);
}

/** Rebuild the post, showing each mark as its link or, once downloaded, its content. */
export function buildChannelPostMessage(
	text: string,
	entities: MessageEntity[],
	marks: ChannelPostMark[],
	links: string[],
	contents: Array<ChannelPostContent | null>,
): InputRichMessageWithoutUpload {
	const replacements: InlineReplacement[] = marks.flatMap((mark, index) =>
		contents[index] ? [] : [{ ...mark, html: links[index] }],
	);
	const blocks: string[] = [];
	const media: ChannelPostContent["media"] = [];
	let cursor = 0;
	marks.forEach((mark, index) => {
		const content = contents[index];
		if (!content) return;
		blocks.push(
			entitiesToRichHtml(text, entities, {
				start: cursor,
				end: mark.offset,
				replacements,
			}),
			content.html,
		);
		media.push(...content.media);
		cursor = mark.offset + mark.length;
	});
	blocks.push(
		entitiesToRichHtml(text, entities, { start: cursor, replacements }),
	);
	return {
		html: blocks.filter(Boolean).join("\n"),
		...(media.length > 0 && { media }),
	};
}

async function resolveMarkData(
	ctx: CustomContext,
	mark: ChannelPostMark,
	useCache: boolean,
): Promise<{ data: RichMessageData<string>; cached: boolean } | null> {
	const delay = responseSlideshowDelay(ctx);
	const languages = responseLanguages(ctx);
	const base = {
		baseHtml: "",
		captionEnabled: mark.caption,
		sourceType: mark.sourceType,
	};
	const cached = useCache ? getCachedMedia(mark.url, delay, languages) : null;
	if (cached) {
		return {
			data: {
				...base,
				media: cachedMediaItems(cached),
				metadata: cached.metadata,
			},
			cached: true,
		};
	}

	const { media, metadata, error, reason } = await downloadMediaForUrl(
		mark.url,
		{ slideshowDelay: delay, languages },
	);
	if (media) {
		const uploaded = await cacheDownloadedMedia(ctx, media, mark.url);
		return uploaded
			? {
					data: {
						...base,
						media: cachedMediaItems(uploaded),
						metadata: media.metadata,
					},
					cached: false,
				}
			: null;
	}
	if (metadata) {
		return { data: { ...base, media: [], metadata }, cached: false };
	}
	console.warn("[ChannelPost] Download failed; keeping link", {
		url: mark.url,
		sourceType: mark.sourceType,
		error,
		reason,
	});
	return null;
}

function emitTelemetry(
	ctx: CustomContext,
	mark: ChannelPostMark,
	result: boolean,
) {
	try {
		ctx.telemetry.event("download", {
			platform: mark.sourceType,
			url: mark.url,
			result,
		});
	} catch (error) {
		console.warn("[ChannelPost] Failed to emit telemetry event", { error });
	}
}

/**
 * Replace `{link}` marks in a text channel post with a link immediately, then
 * with the downloaded content one by one. `{link:caption}` also quotes the
 * post text below its content. Failed downloads keep their link.
 */
export async function processChannelPost(
	ctx: CustomContext,
	post: ChannelPost,
) {
	const entities = post.entities ?? [];
	const marks = findChannelPostMarks(post.text, entities);
	if (marks.length === 0) return;

	const logData = {
		chatId: post.chat.id,
		messageId: post.message_id,
		markCount: marks.length,
	};
	console.info("[ChannelPost] Processing marks", logData);
	const links = marks.map((mark) => buildChannelLink(ctx, mark));
	const contents: Array<ChannelPostContent | null> = marks.map(() => null);
	const edit = () =>
		ctx.api.editMessageText(
			post.chat.id,
			post.message_id,
			buildChannelPostMessage(post.text, entities, marks, links, contents),
		);

	try {
		await edit();
	} catch (error) {
		console.error("[ChannelPost] Failed to replace marks with links", {
			...logData,
			error,
		});
		return;
	}

	for (const [index, mark] of marks.entries()) {
		emitTelemetry(
			ctx,
			mark,
			await injectMark(ctx, mark, index, contents, edit),
		);
	}
}

async function injectMark(
	ctx: CustomContext,
	mark: ChannelPostMark,
	index: number,
	contents: Array<ChannelPostContent | null>,
	edit: () => Promise<unknown>,
): Promise<boolean> {
	let useCache = true;
	for (;;) {
		let resolved: Awaited<ReturnType<typeof resolveMarkData>>;
		try {
			resolved = await resolveMarkData(ctx, mark, useCache);
		} catch (error) {
			console.error("[ChannelPost] Failed to download content", {
				url: mark.url,
				error,
			});
			return false;
		}
		if (!resolved) return false;

		const { data, cached } = resolved;
		const attempts = data.captionEnabled
			? [data, { ...data, captionEnabled: false }]
			: [data];
		for (const attempt of attempts) {
			const content = buildRichContent(attempt, `link${index}`);
			if (!content.html) break;
			contents[index] = content;
			try {
				await edit();
				return true;
			} catch (error) {
				contents[index] = null;
				if (cached && isCachedMediaInvalid(error)) {
					deleteCachedMedia(
						mark.url,
						responseSlideshowDelay(ctx),
						responseLanguages(ctx),
					);
					useCache = false;
					break;
				}
				const failure = classifyMediaSendFailure(error);
				console.warn("[ChannelPost] Failed to inject content", {
					url: mark.url,
					caption: attempt.captionEnabled,
					error,
				});
				// Retrying without the caption helps only after an explicit rejection.
				if (failure.code !== "400" || failure.reason !== "captionInvalid") {
					return false;
				}
			}
		}
		if (useCache || !cached) return false;
	}
}
