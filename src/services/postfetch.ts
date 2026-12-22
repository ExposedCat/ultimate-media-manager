import {
	type MediaClip,
	type MediaItem,
	type PostMetadata,
	type PostfetchResult,
	type TwitterExtra,
	downloadBlob,
	postfetch,
} from "@postfetch/core";

import { APP_ENV } from "../config/env.ts";
import type { PostCaptionMeta, PostPollMeta } from "./caption.ts";
import { commentSections } from "./comment-sections.ts";
import { isRedditAccessDenied, isYoutubeBotCheck } from "./failure.ts";
import {
	type DownloadMediaFile,
	type DownloadMediaResult,
	bundle,
} from "./media.ts";
import type { MediaCacheScope } from "./media-file-cache.ts";
import { TELEGRAM_MAX_UPLOAD_BYTES } from "./rich-media-upload.ts";
import { slideshowDelay } from "./slideshow.ts";
import { buildSlideshowWithCounter } from "./slideshow-counter.ts";
import { type SourceType, supportsComments } from "./sources.ts";
import { prepareDownloadedMp4 } from "./video-compress.ts";
import { warpFetch } from "./warp.ts";

export const POSTFETCH_MAX_BYTES = 50_000_000;

export type MediaDownloadOptions = {
	slideshowDelay?: number;
	comments?: number;
	languages?: string[];
	clip?: MediaClip;
};

export async function downloadWithPostfetch(
	url: string,
	options: MediaDownloadOptions = {},
	proxyFetch: typeof fetch | undefined = warpFetch,
): Promise<DownloadMediaResult | null> {
	try {
		return await downloadPostfetchAttempt(url, options, proxyFetch);
	} catch (error) {
		const reason = isYoutubeBotCheck(error)
			? "YouTube bot check"
			: isRedditAccessDenied(error)
				? "Reddit access denied"
				: undefined;
		if (!proxyFetch || !reason) throw error;
		// A shared WARP exit can be blocked while the direct route works.
		// Resolve again and download with the same route: stream URLs can be IP-bound.
		console.warn(`[Postfetch] ${reason} via WARP; retrying directly`, {
			url,
		});
		return await downloadPostfetchAttempt(url, options, globalThis.fetch);
	}
}

async function downloadPostfetchAttempt(
	url: string,
	options: MediaDownloadOptions,
	fetcher: typeof fetch | undefined,
): Promise<DownloadMediaResult | null> {
	try {
		const result = await resolvePostfetch(url, options, fetcher);
		return await downloadResolvedPostfetch(result, options, fetcher);
	} catch (error) {
		console.warn("[Postfetch] Could not resolve", {
			url,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
}

export function resolvePostfetch(
	url: string,
	options: MediaDownloadOptions,
	fetcher = warpFetch,
) {
	return postfetch(url, {
		...(fetcher && { fetch: fetcher }),
		tryMaxBytes: POSTFETCH_MAX_BYTES,
		comments: options.comments,
		languages: options.languages,
		clip: options.clip,
	});
}

export async function downloadResolvedPostfetch(
	result: PostfetchResult,
	options: Pick<MediaDownloadOptions, "slideshowDelay" | "languages">,
	fetcher = warpFetch,
): Promise<DownloadMediaResult> {
	const delay = slideshowDelay(options);
	const meta = toCaptionMeta(result);
	const cacheScope = buildCacheScope(result, options);
	const hasComments =
		Boolean(meta) && supportsComments(result.platform as SourceType);

	const downloadComments = async () => {
		if (!hasComments || !meta) return [] as DownloadMediaFile[];
		if (result.comments.length === 0) {
			meta.comments = [];
			return [] as DownloadMediaFile[];
		}
		try {
			const selected = commentSections(result.comments, (comment) => ({
				text: comment.metadata.text,
				mediaCount: comment.items.length,
			})).flat();
			const downloaded = await Promise.all(
				selected.map(async (comment) => ({
					metadata: {
						...toBaseCaptionMeta(comment.metadata),
						mediaCount: Math.min(1, comment.items.length),
					},
					files: await Promise.all(
						comment.items
							.slice(0, 1)
							.map((item) => downloadItem(item, fetcher)),
					),
				})),
			);
			meta.comments = downloaded.map((comment) => comment.metadata);
			if (meta.mediaCount === undefined) {
				meta.mediaCount = result.items.length;
			}
			return downloaded.flatMap((comment) => comment.files);
		} catch {
			meta.comments = [];
			return [];
		}
	};

	// Download post media and comment attachments concurrently, keeping comment
	// attachments after post/quote attachments in final order.
	const [postFiles, commentFiles] = await Promise.all([
		downloadPostfetchItems(result, options, fetcher),
		downloadComments(),
	]);
	const files = commentFiles.length > 0 ? [...postFiles, ...commentFiles] : postFiles;
	console.info("[Postfetch] Resolved media", {
		id: result.id,
		platform: result.platform,
		itemKinds: result.items.map((item) => item.kind),
		slideshowDelay: delay,
		fileCount: postFiles.length,
	});
	const resolved = bundle(files);
	return resolved
		? { ...resolved, metadata: meta, cacheScope }
		: { type: "text", metadata: meta, cacheScope };
}

export async function downloadPostfetchItems(
	result: PostfetchResult,
	options: { slideshowDelay?: number } = {},
	fetcher: typeof fetch | undefined = warpFetch,
): Promise<DownloadMediaFile[]> {
	const delay = slideshowDelay(options);
	return delay > 0 && isAudioSlideshow(result.items)
		? [await downloadSlideshow(result, delay, fetcher)]
		: await Promise.all(
				result.items.map((item) => downloadItem(item, fetcher)),
			);
}

function isAudioSlideshow(items: MediaItem[]): boolean {
	return (
		items.length >= 2 &&
		items.at(-1)?.kind === "audio" &&
		items
			.slice(0, -1)
			.every((item) => item.kind === "image" || item.kind === "video")
	);
}

async function downloadSlideshow(
	result: PostfetchResult,
	delay: number,
	fetcher: typeof fetch | undefined,
): Promise<DownloadMediaFile> {
	const video = await buildSlideshowWithCounter(result.items, {
		...(fetcher ? { fetch: fetcher } : {}),
		delaySeconds: delay,
		ffmpegPath: APP_ENV.FFMPEG_PATH,
	});
	return {
		contentType: "video/mp4",
		data: video.data,
		duration: video.duration,
		extension: "mp4",
		filename: `${result.archiveFilename.replace(/\.zip$/i, "")}_slideshow.mp4`,
		height: video.height,
		mediaKind: "video",
		thumbnail: video.thumbnail,
		width: video.width,
	};
}

// Accept parent, Community Note, and poll metadata across Postfetch versions.
type TwitterMetadata = PostMetadata & {
	extra?: TwitterExtra & {
		parentTweet?: { id: string; metadata: TwitterMetadata };
		communityNote?: { text: string; urls?: string[] };
		poll?: PostPollMeta;
	};
};

function twitterLanguageScope(
	meta: TwitterMetadata | undefined,
	languages: string[] | undefined,
): Pick<MediaCacheScope, "languages" | "untranslatedLanguages"> {
	if (!meta || !languages?.length) {
		return {};
	}
	const sourceLanguages = new Set<string>();
	const stack: TwitterMetadata[] = [meta];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) continue;
		if (current.extra?.quotedTweet) {
			stack.push(current.extra.quotedTweet.metadata);
		}
		if (current.extra?.parentTweet) {
			stack.push(current.extra.parentTweet.metadata);
		}
		if (!current.text?.trim()) continue;
		if (current.extra?.translatedLang) {
			return { languages };
		}
		const lang = current.extra?.lang?.toLowerCase();
		if (!lang || lang === "und") {
			return { languages };
		}
		sourceLanguages.add(lang);
	}
	return sourceLanguages.size > 0
		? { untranslatedLanguages: [...sourceLanguages].sort() }
		: {};
}

export function buildCacheScope(
	result: PostfetchResult,
	options: Pick<MediaDownloadOptions, "slideshowDelay" | "languages">,
): MediaCacheScope {
	const scope: MediaCacheScope = {};
	if (isAudioSlideshow(result.items)) {
		scope.slideshowDelay = slideshowDelay(options);
	}
	if (result.platform === "twitter") {
		Object.assign(
			scope,
			twitterLanguageScope(
				result.metadata as TwitterMetadata | undefined,
				options.languages,
			),
		);
	}
	return scope;
}

// Accept Threads metadata while deployments transition to the next Postfetch release.
type ThreadsMetadata = PostMetadata & {
	extra?: {
		replyToId?: string;
		isReply?: boolean;
		quoteCount?: number;
		quotedPost?: { id: string; metadata: ThreadsMetadata };
	};
};

export function toCaptionMeta(
	result: PostfetchResult,
): PostCaptionMeta | undefined {
	if (!result.metadata) {
		return undefined;
	}
	if (result.platform === "twitter") {
		return toTwitterCaptionMeta(result.metadata, result.id, result.items);
	}
	if ((result.platform as string) === "threads") {
		return toThreadsCaptionMeta(
			result.metadata as ThreadsMetadata,
			result.id,
			result.items,
		);
	}
	if ((result.platform as string) === "bluesky") {
		return toThreadsCaptionMeta(
			result.metadata as ThreadsMetadata,
			result.id,
			result.items,
		);
	}
	const meta = result.metadata;
	// Read the optional fallback marker while the published dependency catches up.
	const spotifyExtra =
		result.platform === "spotify"
			? (result.metadata.extra as {
					youtubeUrl?: string;
					youtubeLiveFallback?: boolean;
				})
			: undefined;
	return {
		...toBaseCaptionMeta(meta),
		...(result.platform === "spotify" && {
			youtubeUrl: spotifyExtra?.youtubeUrl,
			...(spotifyExtra?.youtubeLiveFallback && { youtubeLiveFallback: true }),
		}),
		...(result.platform === "reddit" && {
			mediaCount: result.items.length,
			...(result.items.some((item) => item.role === "linkPreview") && {
				linkPreviewCount: result.items.filter(
					(item) => item.role === "linkPreview",
				).length,
			}),
		}),
		subreddit:
			result.platform === "reddit"
				? result.metadata?.extra?.subreddit
				: undefined,
	};
}

function toBaseCaptionMeta(meta: PostMetadata): PostCaptionMeta {
	return {
		title: meta.title,
		text: meta.text,
		authorHandle: meta.author?.handle,
		authorName: meta.author?.name,
		authorVerified: meta.author?.verified,
		...(meta.author?.avatar && { authorAvatar: meta.author.avatar }),
		createdAt: meta.createdAt,
		likeCount: meta.likeCount,
		commentCount: meta.commentCount,
	};
}

function toTwitterCaptionMeta(
	meta: TwitterMetadata,
	postId: string,
	items: PostfetchResult["items"],
): PostCaptionMeta {
	const quoted = meta.extra?.quotedTweet;
	const parent = meta.extra?.parentTweet;
	const isComment = !!(parent || meta.extra?.replyToId);
	const ownItems = items.filter((item) => item.id === postId);
	const linkPreviewCount = ownItems.filter(
		(item) => item.role === "linkPreview",
	).length;
	const communityNote = meta.extra?.communityNote?.text?.trim();
	const poll = meta.extra?.poll;
	return {
		...toBaseCaptionMeta(meta),
		postId,
		replyToId: parent?.id ?? meta.extra?.replyToId,
		...(isComment && { isComment: true }),
		mediaCount: ownItems.length,
		...(linkPreviewCount > 0 && { linkPreviewCount }),
		...(communityNote && { communityNote }),
		...(poll?.choices?.length && { poll }),
		parentPost: parent
			? toTwitterCaptionMeta(parent.metadata, parent.id, [])
			: undefined,
		quotedPost: quoted
			? toTwitterCaptionMeta(quoted.metadata, quoted.id, items)
			: undefined,
	};
}

function toThreadsCaptionMeta(
	meta: ThreadsMetadata,
	postId: string,
	items: PostfetchResult["items"],
): PostCaptionMeta {
	const quoted = meta.extra?.quotedPost;
	const isComment = !!(meta.extra?.isReply || meta.extra?.replyToId);
	const ownItems = items.filter((item) => item.id === postId);
	const linkPreviewCount = ownItems.filter(
		(item) => item.role === "linkPreview",
	).length;
	return {
		...toBaseCaptionMeta(meta),
		postId,
		...(meta.extra?.replyToId && { replyToId: meta.extra.replyToId }),
		...(isComment && { isComment: true }),
		mediaCount: ownItems.length,
		...(linkPreviewCount > 0 && { linkPreviewCount }),
		quotedPost: quoted
			? toThreadsCaptionMeta(quoted.metadata, quoted.id, items)
			: undefined,
	};
}

function extensionOf(filename: string): string {
	const extension = filename.split(".").at(-1);
	return extension && extension !== filename ? extension.toLowerCase() : "bin";
}

async function downloadItem(
	item: MediaItem,
	fetcher: typeof fetch | undefined,
): Promise<DownloadMediaFile> {
	const fetchOptions = fetcher ? { fetch: fetcher } : {};
	const blob = await downloadBlob(item, fetchOptions);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	if (item.mime === "video/mp4") {
		const prepared = await prepareDownloadedMp4(bytes, {
			ffmpegPath: APP_ENV.FFMPEG_PATH,
			skipRemuxAboveBytes: TELEGRAM_MAX_UPLOAD_BYTES,
		});
		if (!prepared) {
			throw new Error("MP4 remux or metadata extraction failed");
		}
		return {
			contentType: "video/mp4",
			data: prepared.data,
			duration: prepared.duration,
			extension: "mp4",
			filename: item.filename,
			height: prepared.height,
			mediaKind: "video",
			thumbnail: prepared.thumbnail,
			width: prepared.width,
		};
	}
	return {
		contentType: item.mime,
		data: bytes,
		extension: extensionOf(item.filename),
		filename: item.filename,
		mediaKind: item.kind,
	};
}
