import type { InputFile } from "grammy";
import type { DownloadContext } from "../types/context.ts";
import { cacheDownloadedMedia } from "./cache-media.ts";
import {
	type DownloadedMedia,
	downloadMediaForUrl,
	toDownloadedMedia,
} from "./download-media.ts";
import { responseLanguages } from "./languages.ts";
import {
	type MediaCacheScope,
	deleteCachedMedia,
	getCachedMedia,
} from "./media-file-cache.ts";
import {
	downloadResolvedPostfetch,
	resolvePostfetch,
	toCaptionMeta,
} from "./postfetch.ts";
import { prepareDownloadedRichMedia } from "./rich-media-upload.ts";
import type { RichMessageData } from "./rich-message.ts";
import { responseSlideshowDelay } from "./slideshow.ts";
import { cachedMediaItems } from "./url-download.ts";

type LinkContext = Pick<
	DownloadContext,
	"api" | "chat" | "guestMessage" | "objects"
>;
type LinkMedia<T = string> = Pick<RichMessageData<T>, "media" | "metadata"> & {
	cached: boolean;
	cacheScope?: MediaCacheScope;
};

// X serves the same photo in several display sizes and URL spellings.
function attachmentKey(src: string) {
	const url = new URL(src);
	if (
		url.origin === "https://pbs.twimg.com" &&
		url.pathname.startsWith("/media/")
	)
		return url.origin + url.pathname.replace(/\.(?:jpg|jpeg|png|webp)$/i, "");
	return src;
}

async function resolveLinkBase(
	ctx: LinkContext,
	url: string,
	useCache: boolean,
	browserMedia?: string[],
	requireVideo = false,
): Promise<
	| { kind: "ready"; value: LinkMedia<string> }
	| { kind: "downloaded"; media: DownloadedMedia }
	| null
> {
	const options = {
		slideshowDelay: responseSlideshowDelay(ctx),
		languages: responseLanguages(ctx),
	};
	const cached = useCache && getCachedMedia(url, options);
	if (cached) {
		const media = cachedMediaItems(cached);
		if (!requireVideo || media.some((item) => item.kind === "video"))
			return {
				kind: "ready",
				value: { media, metadata: cached.metadata, cached: true },
			};
		deleteCachedMedia(url, options);
	}

	let downloaded: Awaited<ReturnType<typeof downloadMediaForUrl>>;
	if (browserMedia?.length) {
		// Resolve the same post, translations, quote tree and attachments as a pasted link.
		// A browser URL can replace a binary transfer only for that actual attachment.
		const result = await resolvePostfetch(url, options);
		const metadata = toCaptionMeta(result);
		if (requireVideo && !result.items.some((item) => item.kind === "video"))
			throw new Error("The X resolver did not return a playable video");
		const available = new Set(browserMedia.map(attachmentKey));
		if (
			result.items.every(
				(item) =>
					!item.audio && !item.hls && available.has(attachmentKey(item.url)),
			)
		) {
			return {
				kind: "ready",
				value: {
					metadata,
					media: result.items.map((item) => ({
						kind: item.kind,
						media: item.url,
					})),
					cached: false,
				},
			};
		}
		const files = await downloadResolvedPostfetch(result, options);
		downloaded =
			files.type === "text"
				? { media: null, metadata: files.metadata }
				: { media: toDownloadedMedia(files) };
	} else {
		downloaded = await downloadMediaForUrl(url, options);
	}
	if (downloaded.media) {
		return { kind: "downloaded", media: downloaded.media };
	}
	return !requireVideo && downloaded.metadata
		? {
				kind: "ready",
				value: { media: [], metadata: downloaded.metadata, cached: false },
			}
		: null;
}

export async function resolveLinkMedia(
	ctx: LinkContext,
	url: string,
	useCache: boolean,
	browserMedia?: string[],
	requireVideo = false,
): Promise<LinkMedia<string> | null> {
	const resolved = await resolveLinkBase(
		ctx,
		url,
		useCache,
		browserMedia,
		requireVideo,
	);
	if (!resolved) return null;
	if (resolved.kind === "ready") return resolved.value;

	const uploaded = await cacheDownloadedMedia(ctx, resolved.media, url);
	if (!uploaded) return null;
	const media = cachedMediaItems(uploaded);
	if (requireVideo && !media.some((item) => item.kind === "video"))
		throw new Error("Missing video attachment");
	return { media, metadata: resolved.media.metadata, cached: false };
}

export async function resolveDirectLinkMedia(
	ctx: LinkContext,
	url: string,
	useCache: boolean,
	browserMedia?: string[],
	requireVideo = false,
): Promise<LinkMedia<string | InputFile> | null> {
	const resolved = await resolveLinkBase(
		ctx,
		url,
		useCache,
		browserMedia,
		requireVideo,
	);
	if (!resolved) return null;
	if (resolved.kind === "ready") return resolved.value;

	const media = await prepareDownloadedRichMedia(resolved.media);
	if (requireVideo && !media.some((item) => item.kind === "video"))
		throw new Error("Missing video attachment");
	return {
		media,
		metadata: resolved.media.metadata,
		cached: false,
		cacheScope: resolved.media.cacheScope,
	};
}
