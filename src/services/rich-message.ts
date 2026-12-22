import type { InputFile } from "grammy";
import type {
	InputRichMessage,
	InputRichMessageWithoutUpload,
} from "grammy/types";

import { escapeHtml } from "../helpers/html.ts";
import { renderMarkdown } from "../helpers/markdown.ts";
import { truncateText as truncate } from "../helpers/text.ts";
import type { PostCaptionMeta, PostPollMeta } from "./caption.ts";
import { commentSections } from "./comment-sections.ts";
import {
	type MicroblogSourceType,
	type SourceType,
	isMicroblogSource,
	supportsComments,
} from "./sources.ts";

export type RichMediaKind = "image" | "video" | "audio";
export type RichMediaItem<T = string | InputFile> = {
	kind: RichMediaKind;
	media: T;
	duration?: number;
	height?: number;
	thumbnail?: Extract<T, InputFile>;
	width?: number;
};

export type RichMessageData<T = string | InputFile> = {
	baseHtml: string;
	baseHtmlWithoutComments?: string;
	captionEnabled: boolean;
	customEmoji?: boolean;
	expandComments?: boolean;
	media: RichMediaItem<T>[];
	mediaCaptionHtml?: string;
	metadata?: PostCaptionMeta | null;
	sourceType: SourceType;
};

const MAX_RICH_TEXT_LENGTH = 30_000;
const MAX_TITLE_LENGTH = 256;
const REDDIT_EMOJI = '<tg-emoji emoji-id="5343641195484560502">👽</tg-emoji>';
const UPVOTE_EMOJI = '<tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji>';
const COMMENT_EMOJI = '<tg-emoji emoji-id="5994297722574737553">💬</tg-emoji>';
const POLL_EMOJI = '<tg-emoji emoji-id="5931472654660800739">📊</tg-emoji>';
const NOTE_EMOJI = '<tg-emoji emoji-id="5879785854284599288">ℹ️</tg-emoji>';
const LIKE_EMOJI = '<tg-emoji emoji-id="5992199545151295755">👍</tg-emoji>';
export const PLATFORM_EMOJI: Record<SourceType, string> = {
	bluesky: '<tg-emoji emoji-id="5343738467903881821">🦋</tg-emoji>',
	coub: '<tg-emoji emoji-id="5285437409301935089">🔁</tg-emoji>',
	facebook: '<tg-emoji emoji-id="5454340696183943190">📘</tg-emoji>',
	imgur: '<tg-emoji emoji-id="5285274157595013087">🖼</tg-emoji>',
	instagram: '<tg-emoji emoji-id="5454400924510334242">📸</tg-emoji>',
	linkedin: '<tg-emoji emoji-id="5454158271743012602">💼</tg-emoji>',
	pinterest: '<tg-emoji emoji-id="5467420297529401124">📌</tg-emoji>',
	reddit: REDDIT_EMOJI,
	redgifs: '<tg-emoji emoji-id="5283037119583922267">🎞</tg-emoji>',
	soundcloud: '<tg-emoji emoji-id="5454046508104035795">☁️</tg-emoji>',
	spotify: '<tg-emoji emoji-id="5431766850587347346">🎵</tg-emoji>',
	streamable: '<tg-emoji emoji-id="5282850361520991830">📹</tg-emoji>',
	threads: '<tg-emoji emoji-id="5273863760929372027">🧵</tg-emoji>',
	tiktok: '<tg-emoji emoji-id="5454351124364542651">🎵</tg-emoji>',
	twitch: '<tg-emoji emoji-id="5188263611021145152">🎮</tg-emoji>',
	twitter: '<tg-emoji emoji-id="5334651953488080684">🐦</tg-emoji>',
	vimeo: '<tg-emoji emoji-id="5285139780953224034">🎬</tg-emoji>',
	youtube: '<tg-emoji emoji-id="5454010052421626926">▶️</tg-emoji>',
	youtubeVideo: '<tg-emoji emoji-id="5454010052421626926">▶️</tg-emoji>',
	youtubeMusic: '<tg-emoji emoji-id="5404657863123550178">🎵</tg-emoji>',
};
const VERIFIED_EMOJI = '<tg-emoji emoji-id="5951665890079544884">✅</tg-emoji>';
const POST_DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
export function buildRichMessage(
	data: RichMessageData<string>,
): InputRichMessageWithoutUpload;
export function buildRichMessage(data: RichMessageData): InputRichMessage;
export function buildRichMessage(input: RichMessageData): InputRichMessage {
	const { html, media } = buildRichContent(input);
	return {
		html,
		...(media.length > 0 && { media }),
	};
}

type RichContent<M> = { html: string; media: NonNullable<M> };

/** Build rich HTML and media whose IDs start with `mediaIdPrefix`, for embedding. */
export function buildRichContent(
	input: RichMessageData<string>,
	mediaIdPrefix?: string,
): RichContent<InputRichMessageWithoutUpload["media"]>;
export function buildRichContent(
	input: RichMessageData,
	mediaIdPrefix?: string,
): RichContent<InputRichMessage["media"]>;
export function buildRichContent(
	input: RichMessageData,
	mediaIdPrefix = "media",
): RichContent<InputRichMessage["media"]> {
	const data = selectRichMessageComments(input);
	const { tags: mediaTags, media } = buildMedia(data.media, mediaIdPrefix);
	return { html: buildRichHtml(data, mediaTags), media };
}

function buildRichHtml(data: RichMessageData, mediaTags: string[]) {
	const { baseHtml, captionEnabled, mediaCaptionHtml, metadata, sourceType } =
		data;
	const customEmoji = data.customEmoji ?? true;
	const senderCredit = buildSenderCredit(sourceType, baseHtml, customEmoji);
	const isMicroblog = isMicroblogSource(sourceType);
	if (isMicroblog || (supportsComments(sourceType) && metadata?.comments?.length)) {
		const postMediaCount = mediaTags.length - commentMediaCount(data);
		const postMedia = mediaTags.slice(0, postMediaCount);
		const postContent =
			metadata && (captionEnabled || isMicroblog)
				? isMicroblog
					? buildTwitterHtml(
							metadata,
							postMedia,
							captionEnabled,
							sourceType,
							customEmoji,
							mediaCaptionHtml,
						)
					: sourceType === "reddit"
						? buildRedditHtml(
								metadata,
								postMedia,
								"",
								customEmoji,
								mediaCaptionHtml,
							)
						: joinBlocks(
								buildPostMedia(
									postMedia,
									metadata.linkPreviewCount,
									mediaCaptionHtml,
								),
								metadataQuote(metadata, sourceType, ""),
							)
				: buildPostMedia(postMedia, metadata?.linkPreviewCount, mediaCaptionHtml);
		const content = joinBlocks(
			postContent,
			buildComments(
				metadata?.comments ?? [],
				mediaTags.slice(postMediaCount),
				sourceType,
				data.expandComments,
				customEmoji,
			),
		);
		return joinBlocks(
			content,
			senderCredit && !content.includes("<details>") ? "<hr>" : "",
			paragraph(senderCredit),
		);
	}
	const mediaHtml = buildPostMedia(
		mediaTags,
		metadata?.linkPreviewCount,
		mediaCaptionHtml,
	);
	if (!captionEnabled || !metadata) {
		return joinBlocks(mediaHtml, paragraph(senderCredit));
	}

	if (sourceType === "reddit") {
		return buildRedditHtml(
			metadata,
			mediaTags,
			senderCredit,
			customEmoji,
			mediaCaptionHtml,
		);
	}

	return joinBlocks(
		mediaHtml,
		metadataQuote(
			metadata,
			sourceType,
			!mediaHtml && mediaCaptionHtml ? "" : senderCredit,
		),
		!mediaHtml && mediaCaptionHtml ? `<footer>${mediaCaptionHtml}</footer>` : "",
		!mediaHtml && mediaCaptionHtml ? paragraph(senderCredit) : "",
	);
}

function buildRedditHtml(
	meta: PostCaptionMeta,
	mediaTags: string[],
	senderCredit: string,
	customEmoji = true,
	mediaCaptionHtml = "",
) {
	const content = meta.text ? truncate(meta.text, MAX_RICH_TEXT_LENGTH) : "";
	const facts = buildRedditFacts(meta, customEmoji);
	const previewCount = Math.min(mediaTags.length, meta.linkPreviewCount ?? 0);
	const attachmentCount = mediaTags.length - previewCount;
	const attachments = mediaTags.slice(0, attachmentCount);
	const previews = mediaTags.slice(attachmentCount);
	const attachmentHtml = mediaBlock(
		attachments,
		attachments.length > 0 ? mediaCaptionHtml : "",
	);
	const previewHtml =
		attachments.length === 0 && previews.length > 0 && mediaCaptionHtml
			? joinBlocks(
					...previews.slice(0, -1),
					mediaBlock([previews[previews.length - 1]], mediaCaptionHtml),
				)
			: previews.join("\n");
	const sourceFooter =
		mediaTags.length === 0 && mediaCaptionHtml
			? `<footer>${mediaCaptionHtml}</footer>`
			: "";
	return joinBlocks(
		meta.title
			? `<h5>${escapeHtml(truncate(meta.title, MAX_TITLE_LENGTH))}</h5>`
			: "",
		attachmentHtml,
		buildQuote(content),
		previewHtml,
		paragraph(facts),
		sourceFooter,
		paragraph(senderCredit),
	);
}

function buildRedditFacts(meta: PostCaptionMeta, customEmoji = true) {
	const facts = [];
	if (meta.subreddit) {
		const subreddit = escapeHtml(meta.subreddit);
		facts.push(
			`<a href="https://www.reddit.com/r/${subreddit}">r/${subreddit}</a>`,
		);
	}
	if (meta.likeCount !== undefined) {
		facts.push(
			`${customEmoji ? UPVOTE_EMOJI : "🔼"} ${formatCount(meta.likeCount)}`,
		);
	}
	if (meta.commentCount !== undefined) {
		facts.push(
			`${customEmoji ? COMMENT_EMOJI : "💬"} ${formatCount(meta.commentCount)}`,
		);
	}
	return facts.join(" ");
}

function buildTwitterHtml(
	meta: PostCaptionMeta,
	mediaTags: string[],
	captionEnabled = true,
	platform: MicroblogSourceType = "twitter",
	customEmoji = true,
	mediaCaptionHtml = "",
) {
	const assignedMediaCount =
		meta.mediaCount === undefined ? mediaTags.length : twitterMediaCount(meta);
	const rootMediaCount =
		(meta.mediaCount ?? mediaTags.length) +
		Math.max(0, mediaTags.length - assignedMediaCount);
	const { html } = buildTwitterPost(
		meta,
		mediaTags,
		0,
		rootMediaCount,
		false,
		false,
		captionEnabled,
		platform,
		customEmoji,
		mediaCaptionHtml,
	);
	return html;
}

function buildTwitterPost(
	meta: PostCaptionMeta,
	mediaTags: string[],
	start: number,
	mediaCount = meta.mediaCount ?? 0,
	quoted = true,
	unlimitedText = false,
	captionEnabled = true,
	platform: MicroblogSourceType = "twitter",
	customEmoji = true,
	mediaCaptionHtml = "",
): { html: string; next: number } {
	let next = start;
	let parentHtml = "";
	if (meta.parentPost) {
		const parent = buildTwitterPost(
			meta.parentPost,
			mediaTags,
			next,
			undefined,
			true,
			false,
			captionEnabled,
			platform,
			customEmoji,
		);
		parentHtml = parent.html;
		next = parent.next;
	}
	const previewCount = Math.min(mediaCount, meta.linkPreviewCount ?? 0);
	const ownAttachmentTags = mediaTags.slice(
		next,
		next + mediaCount - previewCount,
	);
	const ownCaption = ownAttachmentTags.length > 0 ? mediaCaptionHtml : "";
	const ownMedia = mediaBlock(ownAttachmentTags, ownCaption);
	next += mediaCount - previewCount;
	const remainingCaption = ownCaption ? "" : mediaCaptionHtml;
	let quotedHtml = "";
	let quotedUsedCaption = false;
	if (meta.quotedPost) {
		const passCaptionToQuote =
			!captionEnabled && Boolean(remainingCaption) && previewCount === 0;
		const quoted = buildTwitterPost(
			meta.quotedPost,
			mediaTags,
			next,
			undefined,
			true,
			false,
			captionEnabled,
			platform,
			customEmoji,
			passCaptionToQuote ? remainingCaption : "",
		);
		quotedHtml = quoted.html;
		quotedUsedCaption =
			passCaptionToQuote && quotedHtml.includes("<figcaption>");
		next = quoted.next;
	}
	const previewTags = mediaTags.slice(next, next + previewCount);
	const previewCaption =
		!quotedUsedCaption && previewTags.length > 0 ? remainingCaption : "";
	const previewHtml = previewCaption
		? joinBlocks(
				...previewTags.slice(0, -1),
				mediaBlock([previewTags[previewTags.length - 1]], previewCaption),
			)
		: previewTags.join("\n");
	next += previewCount;
	let commentsHtml = "";
	if (quoted && meta.comments?.length) {
		const rendered: string[] = [];
		for (const child of meta.comments) {
			const result = buildTwitterPost(
				child,
				mediaTags,
				next,
				undefined,
				true,
				true,
				captionEnabled,
				platform,
				customEmoji,
			);
			if (result.html) rendered.push(result.html);
			next = result.next;
		}
		commentsHtml = rendered.join("\n");
	}
	const text = meta.text ?? "";
	const textHtml = renderPostText(
		text,
		unlimitedText ? Number.POSITIVE_INFINITY : MAX_RICH_TEXT_LENGTH,
	);
	const author = twitterAuthor(meta, platform, customEmoji);
	const date = meta.createdAt ? new Date(meta.createdAt) : null;
	const dateLabel =
		date && !Number.isNaN(date.getTime()) ? POST_DATE.format(date) : "";
	const header = [author, dateLabel].filter(Boolean).join(" · ");
	const heading = [header, textHtml].filter(Boolean).join("<br>");
	const pollHtml =
		captionEnabled && meta.poll?.choices?.length
			? buildPollHtml(meta.poll, quoted, customEmoji)
			: "";
	const communityNoteHtml =
		captionEnabled && meta.communityNote
			? buildCommunityNoteHtml(meta.communityNote, quoted, customEmoji)
			: "";
	const bodyBlocks = [
		parentHtml,
		captionEnabled && heading ? paragraph(heading) : "",
		ownMedia,
		pollHtml,
		quotedHtml,
		previewHtml,
		communityNoteHtml,
		commentsHtml,
	].filter(Boolean);
	const fallbackFooter =
		!quoted &&
		bodyBlocks.length > 0 &&
		remainingCaption &&
		!quotedUsedCaption &&
		!previewCaption
			? `<footer>${remainingCaption}</footer>`
			: "";
	const blocks = fallbackFooter
		? [...bodyBlocks, fallbackFooter]
		: bodyBlocks;

	return {
		html:
			blocks.length > 0
				? quoted && captionEnabled
					? `<blockquote>\n${blocks.join("\n")}\n</blockquote>`
					: blocks.join("\n")
				: "",
		next,
	};
}

function buildPollHtml(
	poll: PostPollMeta,
	inline: boolean,
	customEmoji = true,
): string {
	const maxPct = Math.max(...poll.choices.map((c) => c.percentage));
	const lines = poll.choices.map((choice) => {
		const label = escapeHtml(choice.label);
		const pct = `${choice.percentage}%`;
		const winner = poll.ended && choice.percentage === maxPct && maxPct > 0;
		return winner ? `<b>• ${label} — ${pct}</b>` : `• ${label} — ${pct}`;
	});
	const title = poll.ended ? "Final results" : "Poll";
	const icon = customEmoji ? POLL_EMOJI : "📊";
	const meta = [
		`${icon} <b>${title}</b>`,
		poll.totalVotes > 0 ? `${formatCount(poll.totalVotes)} votes` : "",
	]
		.filter(Boolean)
		.join(" · ");
	const body = [meta, ...lines].join("<br>");
	return inline ? paragraph(body) : `<blockquote>${body}</blockquote>`;
}

function buildCommunityNoteHtml(
	note: string,
	inline: boolean,
	customEmoji = true,
): string {
	const trimmed = note.trim();
	if (!trimmed) return "";
	const icon = customEmoji ? NOTE_EMOJI : "ℹ️";
	const body = `${icon} <b>Readers added context</b><br>${renderPostText(trimmed)}`;
	return inline ? paragraph(body) : `<blockquote>${body}</blockquote>`;
}

function twitterAuthor(
	meta: PostCaptionMeta,
	platform: MicroblogSourceType = "twitter",
	customEmoji = true,
) {
	const name = meta.authorName?.trim();
	const handle = meta.authorHandle?.replace(/^@/, "").trim();
	const label = name || handle;
	if (!label) {
		return "";
	}
	const nameHtml = `<b>${escapeHtml(label)}</b>`;
	const profileUrl =
		platform === "threads"
			? `https://www.threads.com/@${encodeURIComponent(handle ?? "")}`
			: platform === "bluesky"
				? `https://bsky.app/profile/${encodeURIComponent(handle ?? "")}`
				: `https://x.com/${encodeURIComponent(handle ?? "")}`;
	const author = handle ? `<a href="${profileUrl}">${nameHtml}</a>` : nameHtml;
	if (!customEmoji) {
		return author;
	}
	const verified = meta.authorVerified === true ? VERIFIED_EMOJI : "";
	if (meta.authorAvatarEmojiId) {
		const avatar = `<tg-emoji emoji-id="${escapeHtml(meta.authorAvatarEmojiId)}">👤</tg-emoji>`;
		return `${avatar} ${author}${verified ? ` ${verified}` : ""}`;
	}
	return `${verified ? `${verified} ` : ""}${author}`;
}

export function twitterMediaCount(
	meta: PostCaptionMeta,
	includeComments = false,
): number {
	return (
		(meta.parentPost ? twitterMediaCount(meta.parentPost, false) : 0) +
		(meta.mediaCount ?? 0) +
		(meta.quotedPost ? twitterMediaCount(meta.quotedPost, false) : 0) +
		(includeComments
			? (meta.comments ?? []).reduce(
					(sum, child) => sum + twitterMediaCount(child, true),
					0,
				)
			: 0)
	);
}

function twitterTreeText(meta: PostCaptionMeta, includeComments = false): string {
	return [
		meta.parentPost ? twitterTreeText(meta.parentPost, false) : "",
		meta.text ?? "",
		meta.quotedPost ? twitterTreeText(meta.quotedPost, false) : "",
		...(includeComments
			? (meta.comments ?? []).map((child) => twitterTreeText(child, true))
			: []),
	]
		.filter(Boolean)
		.join("\n");
}

function commentSectionInfo(
	comment: PostCaptionMeta,
	platform: SourceType = "twitter",
) {
	if (!isMicroblogSource(platform)) return comment;
	return {
		text: twitterTreeText(comment, true),
		mediaCount: twitterMediaCount(comment, true),
	};
}

function metadataQuote(
	meta: PostCaptionMeta,
	sourceType: SourceType,
	senderCredit: string,
) {
	const content =
		sourceType === "soundcloud"
			? (meta.title ?? meta.text ?? "")
			: (meta.text ?? meta.title ?? "");
	return buildQuote(content, senderCredit);
}

export function buildSenderCredit(
	sourceType: SourceType,
	baseHtml: string,
	customEmoji = true,
) {
	if (!baseHtml) {
		return "";
	}
	return customEmoji
		? `${PLATFORM_EMOJI[sourceType]} ${baseHtml}`
		: baseHtml;
}

function buildQuote(content: string, creditHtml = "") {
	const trimmed = content.trim();
	if (!trimmed && !creditHtml) {
		return "";
	}
	if (!trimmed) {
		return paragraph(creditHtml);
	}
	const body = renderPostText(trimmed);
	return joinBlocks(
		`<blockquote expandable>${body}</blockquote>`,
		paragraph(creditHtml),
	);
}

function renderPostText(text: string, maxLength = MAX_RICH_TEXT_LENGTH) {
	// Rich HTML collapses literal newlines; encode post line breaks explicitly.
	return renderMarkdown(truncate(text, maxLength)).replace(
		/<pre>[\s\S]*?<\/pre>|\r\n|\r|\n/g,
		(match) => (match.startsWith("<pre>") ? match : "<br>"),
	);
}

function paragraph(html: string) {
	return html ? `<p>${html}</p>` : "";
}

function joinBlocks(...blocks: string[]) {
	return blocks.filter(Boolean).join("\n");
}

function buildMedia(items: RichMediaItem[], prefix = "media") {
	const media = items.map((item, index) => {
		const id = `${prefix}_${index}`;
		return {
			id,
			media:
				item.kind === "video"
					? {
							type: "video" as const,
							media: item.media,
							supports_streaming: true,
							...(item.duration !== undefined && { duration: item.duration }),
							...(item.height !== undefined && { height: item.height }),
							...(item.thumbnail && { thumbnail: item.thumbnail }),
							...(item.width !== undefined && { width: item.width }),
						}
					: {
							type:
								item.kind === "image" ? ("photo" as const) : ("audio" as const),
							media: item.media,
						},
		};
	});
	const tags = items.map((item, index) => {
		const scheme = item.kind === "image" ? "photo" : item.kind;
		const tag = item.kind === "image" ? "img" : item.kind;
		return `<${tag} src="tg://${scheme}?id=${prefix}_${index}"/>`;
	});

	return { tags, media };
}

function mediaBlock(tags: string[], captionHtml = "") {
	const caption = captionHtml ? `<figcaption>${captionHtml}</figcaption>` : "";
	if (tags.length > 1) {
		return `<tg-slideshow>${tags.join("")}${caption}</tg-slideshow>`;
	}
	const tag = tags[0] ?? "";
	if (!tag || !caption) return tag;
	const element = tag.replace(/^<(video|audio)([^>]*)\/>$/, "<$1$2></$1>");
	return `<figure>${element}${caption}</figure>`;
}

function buildPostMedia(
	tags: string[],
	linkPreviewCount = 0,
	captionHtml = "",
) {
	const attachmentCount = tags.length - Math.min(tags.length, linkPreviewCount);
	const attachments = tags.slice(0, attachmentCount);
	const previews = tags.slice(attachmentCount);
	if (attachments.length > 0) {
		return joinBlocks(mediaBlock(attachments, captionHtml), previews.join("\n"));
	}
	if (previews.length > 0 && captionHtml) {
		return joinBlocks(
			...previews.slice(0, -1),
			mediaBlock([previews[previews.length - 1]], captionHtml),
		);
	}
	return previews.join("\n");
}

function formatCount(value: number) {
	return value.toLocaleString("en-US");
}

function commentItemMediaCount(
	comment: PostCaptionMeta,
	platform: SourceType,
): number {
	return isMicroblogSource(platform)
		? twitterMediaCount(comment, true)
		: (comment.mediaCount ?? 0);
}

function commentMediaCount<T>(data: RichMessageData<T>): number {
	if (!supportsComments(data.sourceType)) return 0;
	const platform = data.sourceType;
	return (data.metadata?.comments ?? []).reduce(
		(sum, comment) => sum + commentItemMediaCount(comment, platform),
		0,
	);
}

function buildComments(
	comments: PostCaptionMeta[],
	mediaTags: string[],
	platform: SourceType,
	expandComments = false,
	customEmoji = true,
): string {
	const microblog = isMicroblogSource(platform);
	let offset = 0;
	const entries = comments.map((comment) => {
		const count = commentItemMediaCount(comment, platform);
		const media = microblog
			? mediaTags.slice(offset, offset + count)
			: mediaTags.slice(offset, offset + Math.min(1, count));
		offset += count;
		return { comment, media };
	});
	const renderEntry = ({
		comment,
		media,
	}: {
		comment: PostCaptionMeta;
		media: string[];
	}) =>
		microblog
			? buildTwitterPost(
					comment,
					media,
					0,
					comment.mediaCount ?? 0,
					true,
					true,
					true,
					platform,
					customEmoji,
				).html
			: platform === "reddit"
				? buildRedditComment(comment, media)
				: buildPlatformComment(comment, media, platform, customEmoji);
	if (expandComments && microblog) {
		return entries.map(renderEntry).filter(Boolean).join("\n");
	}
	const sections = commentSections(entries, ({ comment }) =>
		commentSectionInfo(comment, platform),
	).map((entries) => entries.map(renderEntry).join("\n"));
	if (sections.length < 2) return sections[0] ?? "";
	let html = sections[sections.length - 1];
	for (let i = sections.length - 2; i >= 0; i--) {
		html = `${sections[i]}\n<details><summary>More</summary>\n${html}\n</details>`;
	}
	return `<details><summary>Comments</summary>\n${html}\n</details>`;
}

// Drop attachments along with omitted comments so they are never uploaded or
// accidentally reassigned to the root post by the media fallback logic.
export function selectRichMessageComments<T>(
	data: RichMessageData<T>,
	limit = Number.POSITIVE_INFINITY,
): RichMessageData<T> {
	if (!supportsComments(data.sourceType) || !data.metadata?.comments?.length)
		return data;
	const platform = data.sourceType;
	const microblog = isMicroblogSource(platform);
	const comments = data.metadata.comments;
	const rootCount = Math.max(0, data.media.length - commentMediaCount(data));
	const media = data.media.slice(0, rootCount);
	let offset = rootCount;
	const selected = (
		data.expandComments && microblog
			? comments
			: commentSections(comments, (comment) =>
					commentSectionInfo(comment, platform),
				).flat()
	).slice(0, limit);
	const normalized = selected.map((comment) => {
		const count = commentItemMediaCount(comment, platform);
		if (!microblog) {
			const item = count > 0 ? data.media[offset] : undefined;
			if (item) media.push(item);
			offset += count;
			return { ...comment, mediaCount: item ? 1 : 0 };
		}
		const items = data.media.slice(offset, offset + count);
		media.push(...items);
		offset += count;
		return items.length === count
			? comment
			: { ...comment, mediaCount: Math.min(comment.mediaCount ?? 0, items.length) };
	});
	return {
		...data,
		baseHtml: selected.length
			? data.baseHtml
			: (data.baseHtmlWithoutComments ?? data.baseHtml),
		media,
		metadata: { ...data.metadata, comments: normalized },
	};
}

function buildRedditComment(
	meta: PostCaptionMeta,
	mediaTags: string[],
): string {
	const handle = meta.authorHandle;
	const author = handle
		? `<a href="https://www.reddit.com/user/${encodeURIComponent(handle)}"><b>${escapeHtml(`u/${handle}`)}</b></a>`
		: "";
	const date = meta.createdAt ? new Date(meta.createdAt) : null;
	const dateLabel =
		date && !Number.isNaN(date.getTime()) ? POST_DATE.format(date) : "";
	const header = [author, dateLabel].filter(Boolean).join(" · ");
	const text = renderPostText(meta.text ?? "", Number.POSITIVE_INFINITY);
	const content = joinBlocks(
		paragraph([header, text].filter(Boolean).join("<br>")),
		mediaBlock(mediaTags),
	);
	return content ? `<blockquote>\n${content}\n</blockquote>` : "";
}

function commentAuthorProfileUrl(
	platform: SourceType,
	handle: string,
): string | null {
	const clean = handle.replace(/^@/, "").trim();
	if (!clean) return null;
	switch (platform) {
		case "youtube":
		case "youtubeVideo":
			return `https://www.youtube.com/@${encodeURIComponent(clean)}`;
		case "instagram":
			return `https://www.instagram.com/${encodeURIComponent(clean)}/`;
		case "tiktok":
			return `https://www.tiktok.com/@${encodeURIComponent(clean)}`;
		case "soundcloud":
			return `https://soundcloud.com/${encodeURIComponent(clean)}`;
		default:
			return null;
	}
}

function buildPlatformComment(
	meta: PostCaptionMeta,
	mediaTags: string[],
	platform: SourceType,
	customEmoji = true,
): string {
	const name = meta.authorName?.trim();
	const handle = meta.authorHandle?.replace(/^@/, "").trim();
	const label = name || handle;
	const nameHtml = label ? `<b>${escapeHtml(label)}</b>` : "";
	const profileUrl = handle ? commentAuthorProfileUrl(platform, handle) : null;
	const linkedAuthor =
		nameHtml && profileUrl ? `<a href="${profileUrl}">${nameHtml}</a>` : nameHtml;
	const avatar =
		customEmoji && meta.authorAvatarEmojiId
			? `<tg-emoji emoji-id="${escapeHtml(meta.authorAvatarEmojiId)}">👤</tg-emoji>`
			: "";
	const author = [avatar, linkedAuthor].filter(Boolean).join(" ");
	const likes =
		meta.likeCount !== undefined && meta.likeCount > 0
			? `${customEmoji ? LIKE_EMOJI : "👍"} ${formatCount(meta.likeCount)}`
			: "";
	const date = meta.createdAt ? new Date(meta.createdAt) : null;
	const dateLabel =
		date && !Number.isNaN(date.getTime()) ? POST_DATE.format(date) : "";
	const header = [author, likes, dateLabel].filter(Boolean).join(" · ");
	const text = renderPostText(meta.text ?? "", Number.POSITIVE_INFINITY);
	const content = joinBlocks(
		paragraph([header, text].filter(Boolean).join("<br>")),
		mediaBlock(mediaTags),
	);
	return content ? `<blockquote>\n${content}\n</blockquote>` : "";
}
