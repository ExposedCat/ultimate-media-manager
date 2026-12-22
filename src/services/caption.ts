import { escapeHtml } from "../helpers/html.ts";
import { renderMarkdown } from "../helpers/markdown.ts";
import { truncateText as truncate } from "../helpers/text.ts";
import type { Settings } from "../types/database.ts";
import type { SourceType } from "./sources.ts";

// Normalized, transport-agnostic subset of postfetch metadata that the caption
// renderer needs. Mapped from the library result at the resolver boundary so the
// library's own types never leak deeper into the bot.
export type PostPollChoiceMeta = {
	label: string;
	count: number;
	percentage: number;
};

export type PostPollMeta = {
	choices: PostPollChoiceMeta[];
	totalVotes: number;
	ended: boolean;
	endsAt?: string;
};

export type PostCaptionMeta = {
	postId?: string;
	replyToId?: string;
	isComment?: boolean;
	comments?: PostCaptionMeta[];
	title?: string;
	youtubeUrl?: string;
	youtubeLiveFallback?: boolean;
	text?: string;
	authorHandle?: string;
	authorName?: string;
	authorVerified?: boolean;
	authorAvatar?: string;
	authorAvatarEmojiId?: string;
	createdAt?: string;
	likeCount?: number;
	commentCount?: number;
	mediaCount?: number;
	/** Trailing website preview images included in mediaCount, outside the attachment gallery. */
	linkPreviewCount?: number;
	quotedPost?: PostCaptionMeta;
	parentPost?: PostCaptionMeta;
	subreddit?: string;
	communityNote?: string;
	poll?: PostPollMeta;
};

export type CaptionSetting = Extract<keyof Settings, `caption${string}`>;

// Sources without a dedicated setting remain enabled so their Postfetch
// metadata can still be rendered.
export const CAPTION_SETTING: Partial<Record<SourceType, CaptionSetting>> = {
	reddit: "captionReddit",
	soundcloud: "captionSoundcloud",
	instagram: "captionInstagram",
	tiktok: "captionTiktok",
	twitter: "captionTwitter",
	pinterest: "captionPinterest",
	youtube: "captionYoutube",
	youtubeVideo: "captionYoutube",
	youtubeMusic: "captionYoutube",
};

const MAX_TITLE_LENGTH = 256;
// Telegram caption hard limit (visible characters); the rest of the budget is
// reserved for the attribution line, facts, emoji fallbacks and newlines.
const CAPTION_LIMIT = 1024;
const RESERVE = 128;

// Telegram custom emoji; the inner glyph is the fallback shown to non-premium users.
const UPVOTE_EMOJI = '<tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji>';
const COMMENT_EMOJI = '<tg-emoji emoji-id="5994297722574737553">💬</tg-emoji>';

export function captionEnabled(settings: Settings, sourceType: SourceType) {
	const setting = CAPTION_SETTING[sourceType];
	return setting ? settings[setting] : true;
}

// Renders an expandable Telegram blockquote that goes above the attribution line.
// Reddit and SoundCloud get a structured header (title + facts); everyone else
// quotes the post text (caption/tweet/description). Returns null when there is
// nothing worth showing.
export function buildPostCaption(
	sourceType: SourceType,
	meta: PostCaptionMeta,
): string | null {
	const body =
		sourceType === "reddit"
			? redditBody(meta)
			: sourceType === "soundcloud"
				? soundcloudBody(meta)
				: textBody(meta);
	return body ? `<blockquote expandable>${body}</blockquote>` : null;
}

function redditBody(meta: PostCaptionMeta): string | null {
	if (!meta.title) {
		return null;
	}
	const facts: string[] = [];
	if (meta.subreddit) {
		const sub = escapeHtml(meta.subreddit);
		facts.push(`<a href="https://www.reddit.com/r/${sub}">r/${sub}</a>`);
	}
	if (meta.likeCount !== undefined) {
		facts.push(`${UPVOTE_EMOJI} ${formatCount(meta.likeCount)}`);
	}
	if (meta.commentCount !== undefined) {
		facts.push(`${COMMENT_EMOJI} ${formatCount(meta.commentCount)}`);
	}
	const title = truncate(meta.title, MAX_TITLE_LENGTH);
	const head = [`<b>${escapeHtml(title)}</b>`, facts.join(" ")]
		.filter(Boolean)
		.join("\n");
	const budget = CAPTION_LIMIT - RESERVE - title.length;
	if (!meta.text || budget <= 0) {
		return head;
	}
	return `${head}\n\n${renderMarkdown(truncate(meta.text, budget))}`;
}

function soundcloudBody(meta: PostCaptionMeta): string | null {
	if (!meta.title) {
		return null;
	}
	const head = `<b>${escapeHtml(truncate(meta.title, MAX_TITLE_LENGTH))}</b>`;
	const artist = meta.authorName ?? meta.authorHandle;
	return artist ? `${head} — ${escapeHtml(artist)}` : head;
}

function textBody(meta: PostCaptionMeta): string | null {
	return meta.text
		? renderMarkdown(truncate(meta.text, CAPTION_LIMIT - RESERVE))
		: null;
}

function formatCount(value: number): string {
	return value.toLocaleString("en-US");
}
