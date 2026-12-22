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
import { responseCacheQuery } from "./cache-media.ts";
import type { PostCaptionMeta } from "./caption.ts";
import { attributionMediaKind } from "./download-response.ts";
import { classifyMediaSendFailure, isCachedMediaInvalid } from "./failure.ts";
import { resolveLinkMedia } from "./link-media.ts";
import { deleteCachedMedia } from "./media-file-cache.ts";
import {
	type RichMediaItem,
	type RichMessageData,
	buildRichContent,
} from "./rich-message.ts";
import {
	type SourceType,
	isMicroblogSource,
	matchDownloadCommandInput,
	normalizeInputUrl,
} from "./sources.ts";

/** A `{link}` mark in a channel post with optional `:caption` and `:source` flags. */
export type ChannelPostMark = {
	offset: number;
	length: number;
	url: string;
	sourceType: SourceType;
	caption: boolean;
	source: boolean;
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

const MARK_PATTERN =
	/\{\s*([^{}\s]+?)((?:\s*:\s*(?:caption|source))*)\s*\}/gi;

const PLATFORM_NAMES: Record<SourceType, string> = {
	bluesky: "Bluesky",
	coub: "Coub",
	facebook: "Facebook",
	imgur: "Imgur",
	instagram: "Instagram",
	linkedin: "LinkedIn",
	pinterest: "Pinterest",
	reddit: "Reddit",
	redgifs: "RedGifs",
	soundcloud: "SoundCloud",
	spotify: "Spotify",
	streamable: "Streamable",
	threads: "Threads",
	tiktok: "TikTok",
	twitch: "Twitch",
	twitter: "X",
	vimeo: "Vimeo",
	youtube: "YouTube",
	youtubeMusic: "YouTube",
	youtubeVideo: "YouTube",
};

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
		const flags = new Set(
			match[2]
				.toLowerCase()
				.split(":")
				.map((flag) => flag.trim())
				.filter(Boolean),
		);
		marks.push({
			offset: match.index,
			length: match[0].length,
			url,
			sourceType: type,
			caption: flags.has("caption"),
			source: flags.has("source"),
		});
	}
	return marks;
}

export function buildChannelLink(ctx: CustomContext, mark: ChannelPostMark) {
	return `<a href="${escapeHtml(mark.url)}">${ctx.i18n.t(`channelLink.${mark.sourceType}`)}</a>`;
}

export function buildChannelSourceLink(
	mark: ChannelPostMark,
	media: RichMediaItem<string>[],
	metadata?: PostCaptionMeta | null,
): string {
	const rawKind = media.length > 1 ? "images" : (media[0]?.kind ?? null);
	const resolvedKind = attributionMediaKind(
		mark.sourceType,
		rawKind,
		media[0]?.kind,
		metadata,
	);
	let kind: string;
	if (!resolvedKind) {
		kind = mark.sourceType === "pinterest" ? "pin" : "post";
	} else if (
		mark.sourceType === "spotify" ||
		mark.sourceType === "youtubeMusic"
	) {
		kind = "song";
	} else if (mark.sourceType === "soundcloud" && resolvedKind === "audio") {
		kind = "track";
	} else if (mark.sourceType === "youtube" && resolvedKind === "video") {
		kind = "short";
	} else if (mark.sourceType === "twitch" && resolvedKind === "video") {
		kind = "clip";
	} else if (resolvedKind === "images") {
		kind = "slider";
	} else {
		kind = resolvedKind;
	}
	const suffix =
		isMicroblogSource(mark.sourceType) && metadata?.isComment
			? " comment"
			: "";
	return `<a href="${escapeHtml(mark.url)}">${PLATFORM_NAMES[mark.sourceType]} ${kind}${suffix}</a>`;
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
	const resolved = await resolveLinkMedia(ctx, mark.url, useCache);
	if (!resolved) return null;
	return {
		cached: resolved.cached,
		data: {
			baseHtml: "",
			captionEnabled: mark.caption,
			customEmoji: false,
			...(mark.source && {
				mediaCaptionHtml: buildChannelSourceLink(
					mark,
					resolved.media,
					resolved.metadata,
				),
			}),
			sourceType: mark.sourceType,
			media: resolved.media,
			metadata: resolved.metadata,
		},
	};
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

const CHANNEL_RESOLVE_CONCURRENCY = 4;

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

	type PrefetchResult =
		| { ok: true; value: Awaited<ReturnType<typeof resolveMarkData>> }
		| { ok: false; error: unknown };
	const prefetched = marks.map(() => Promise.withResolvers<PrefetchResult>());
	let nextIndex = 0;
	const prefetchWorker = async () => {
		while (nextIndex < marks.length) {
			const index = nextIndex++;
			try {
				const value = await resolveMarkData(ctx, marks[index], true);
				prefetched[index].resolve({ ok: true, value });
			} catch (error) {
				prefetched[index].resolve({ ok: false, error });
			}
		}
	};
	const prefetching = Promise.all(
		Array.from(
			{ length: Math.min(CHANNEL_RESOLVE_CONCURRENCY, marks.length) },
			prefetchWorker,
		),
	);

	try {
		for (const [index, mark] of marks.entries()) {
			emitTelemetry(
				ctx,
				mark,
				await injectMark(
					ctx,
					mark,
					index,
					contents,
					edit,
					prefetched[index].promise,
				),
			);
		}
	} finally {
		await prefetching;
	}
}

async function injectMark(
	ctx: CustomContext,
	mark: ChannelPostMark,
	index: number,
	contents: Array<ChannelPostContent | null>,
	edit: () => Promise<unknown>,
	initial?: Promise<
		| { ok: true; value: Awaited<ReturnType<typeof resolveMarkData>> }
		| { ok: false; error: unknown }
	>,
): Promise<boolean> {
	let useCache = true;
	let pendingInitial = initial;
	for (;;) {
		let resolved: Awaited<ReturnType<typeof resolveMarkData>>;
		try {
			if (pendingInitial) {
				const prefetched = await pendingInitial;
				pendingInitial = undefined;
				if (!prefetched.ok) throw prefetched.error;
				resolved = prefetched.value;
			} else {
				resolved = await resolveMarkData(ctx, mark, useCache);
			}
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
					deleteCachedMedia(mark.url, responseCacheQuery(ctx));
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
