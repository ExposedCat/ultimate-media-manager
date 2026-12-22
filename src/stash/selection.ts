import {
	type SourceType,
	matchDownloadCommandInput,
} from "../services/sources.ts";

export type StashedComment = {
	text: string;
	authorName?: string;
	authorHandle?: string;
	authorAvatar?: string;
	likeCount?: number;
};

type SelectedPost = {
	url: string;
	hasVideo: boolean;
	media: string[];
	comments?: StashedComment[];
};

export type ShareRequest = {
	id: string;
	chatId: number;
	posts: SelectedPost[];
};

export const shareId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const xPostUrl = /^https:\/\/x\.com\/(\w{1,15}|i\/web)\/status\/(\d{1,20})$/;
const ytShortUrl =
	/^https:\/\/(?:(?:www|m)\.)?youtube\.com\/shorts\/([A-Za-z0-9_-]{11})\/?$/;
const ytVideoId = /^[A-Za-z0-9_-]{11}$/;

export function stashSourceType(url: string): SourceType {
	if (xPostUrl.test(url)) return "twitter";
	if (ytShortUrl.test(url)) return "youtube";
	return matchDownloadCommandInput(url).type ?? "twitter";
}

function validMedia(src: unknown): src is string {
	if (typeof src !== "string" || src.length > 2048 || /[\s\\#]/.test(src))
		return false;
	try {
		const url = new URL(src);
		if (url.protocol !== "https:" || url.username || url.password) return false;
		return (
			(url.host === "pbs.twimg.com" &&
				/^\/(media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(
					url.pathname,
				)) ||
			(url.host === "video.twimg.com" && url.pathname.endsWith(".mp4"))
		);
	} catch {
		return false;
	}
}

function normalizeGenericUrl(
	raw: string,
	type: SourceType,
): { key: string; url: string } | null {
	if (raw.length > 2048 || /[\s\\]/.test(raw)) return null;
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
			return null;
		}
		parsed.hash = "";
		if (type === "youtubeVideo" || type === "youtubeMusic") {
			const id = parsed.searchParams.get("v");
			if (id && ytVideoId.test(id)) {
				const host =
					type === "youtubeMusic" ? "music.youtube.com" : "www.youtube.com";
				const canonical = `https://${host}/watch?v=${id}`;
				return { key: `${type}:${id}`, url: canonical };
			}
		}
		const canonical = parsed.href;
		return { key: `${type}:${canonical}`, url: canonical };
	} catch {
		return null;
	}
}

function validAvatarUrl(src: unknown): src is string {
	if (typeof src !== "string" || src.length > 2048 || /[\s\\#]/.test(src))
		return false;
	try {
		const url = new URL(src);
		if (url.protocol !== "https:" || url.username || url.password) return false;
		const host = url.hostname.toLowerCase();
		if (
			!host.includes(".") ||
			host === "localhost" ||
			host.endsWith(".local") ||
			host.endsWith(".internal") ||
			/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) ||
			host.includes(":")
		) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

function parseComments(raw: unknown): StashedComment[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > 20) return null;
	const parsed: StashedComment[] = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") return null;
		const { text, authorName, authorHandle, authorAvatar, likeCount } =
			entry as Record<string, unknown>;
		if (typeof text !== "string") return null;
		const cleanText = text.trim();
		if (!cleanText || cleanText.length > 4000) return null;
		const comment: StashedComment = { text: cleanText };
		if (authorName !== undefined) {
			if (typeof authorName !== "string") return null;
			const clean = authorName.trim().slice(0, 128);
			if (clean) comment.authorName = clean;
		}
		if (authorHandle !== undefined) {
			if (typeof authorHandle !== "string") return null;
			const clean = authorHandle.replace(/^@/, "").trim().slice(0, 128);
			if (clean) comment.authorHandle = clean;
		}
		if (authorAvatar !== undefined) {
			if (!validAvatarUrl(authorAvatar)) return null;
			comment.authorAvatar = authorAvatar;
		}
		if (likeCount !== undefined) {
			if (
				typeof likeCount !== "number" ||
				!Number.isSafeInteger(likeCount) ||
				likeCount < 0
			)
				return null;
			comment.likeCount = likeCount;
		}
		parsed.push(comment);
	}
	return parsed;
}

function mergeComments(
	target: SelectedPost,
	incoming: StashedComment[],
): void {
	if (incoming.length === 0) return;
	const merged = [...(target.comments ?? [])];
	for (const comment of incoming) {
		if (merged.length >= 20) break;
		merged.push(comment);
	}
	target.comments = merged;
}

export function parseShare(value: unknown): ShareRequest | null {
	if (!value || typeof value !== "object") return null;
	const { id, chatId, posts, urls } = value as Record<string, unknown>;
	// Installed copies of the previous extension provide only permalinks.
	const items =
		posts === undefined && Array.isArray(urls)
			? urls.map((url) => ({ url }))
			: posts;
	if (
		typeof id !== "string" ||
		!shareId.test(id) ||
		typeof chatId !== "number" ||
		!Number.isSafeInteger(chatId) ||
		!chatId ||
		!Array.isArray(items) ||
		!items.length ||
		items.length > 20
	)
		return null;
	const selection = new Map<string, SelectedPost>();
	for (const item of items) {
		if (!item || typeof item !== "object") return null;
		const { url, media = [], hasVideo = false, comments } = item as Record<
			string,
			unknown
		>;
		if (typeof url !== "string" || typeof hasVideo !== "boolean") return null;
		if (!Array.isArray(media) || media.length > 4) return null;
		const parsedComments = parseComments(comments);
		if (parsedComments === null) return null;

		const xMatch = xPostUrl.exec(url);
		if (xMatch) {
			if (!media.every(validMedia)) return null;
			const key = `x:${xMatch[2]}`;
			const existing = selection.get(key);
			if (!existing) {
				selection.set(key, {
					url,
					hasVideo:
						hasVideo ||
						media.some(
							(src: string) =>
								!src.startsWith("https://pbs.twimg.com/media/"),
						),
					media,
					...(parsedComments.length > 0 && { comments: parsedComments }),
				});
			} else {
				mergeComments(existing, parsedComments);
			}
			continue;
		}

		const ytMatch = ytShortUrl.exec(url);
		if (ytMatch) {
			if (media.length > 0) return null;
			const key = `yt:${ytMatch[1]}`;
			const existing = selection.get(key);
			if (!existing) {
				selection.set(key, {
					url: `https://www.youtube.com/shorts/${ytMatch[1]}`,
					hasVideo: true,
					media: [],
					...(parsedComments.length > 0 && { comments: parsedComments }),
				});
			} else {
				mergeComments(existing, parsedComments);
			}
			continue;
		}

		const matched = matchDownloadCommandInput(url);
		if (!matched.type || media.length > 0) return null;
		const normalized = normalizeGenericUrl(url, matched.type);
		if (!normalized) return null;
		const existing = selection.get(normalized.key);
		if (!existing) {
			selection.set(normalized.key, {
				url: normalized.url,
				hasVideo,
				media: [],
				...(parsedComments.length > 0 && { comments: parsedComments }),
			});
		} else {
			mergeComments(existing, parsedComments);
		}
	}
	return { id, chatId, posts: [...selection.values()] };
}
