import { APP_ENV } from "../config/env.ts";
import type { DownloadContext } from "../types/context.ts";
import type { DownloadedMedia } from "./download-media.ts";
import { responseLanguages } from "./languages.ts";
import {
	type CachedMedia,
	type MediaCacheQuery,
	getCachedMedia,
	getCachedMediaFromRichMessage,
	setCachedMedia,
} from "./media-file-cache.ts";
import { prepareDownloadedRichMedia } from "./rich-media-upload.ts";
import { buildRichMessage } from "./rich-message.ts";
import { responseSlideshowDelay } from "./slideshow.ts";

export function responseCacheQuery(
	ctx: Pick<DownloadContext, "chat" | "guestMessage" | "objects">,
	languages: string[] = responseLanguages(ctx),
): MediaCacheQuery {
	return {
		slideshowDelay: responseSlideshowDelay(ctx),
		languages,
	};
}

export async function cacheDownloadedMedia(
	ctx: Pick<DownloadContext, "api" | "chat" | "guestMessage" | "objects">,
	media: DownloadedMedia,
	sourceUrl?: string,
	languages?: string[],
): Promise<CachedMedia | null> {
	const cacheUrl = media.metadata?.comments?.length ? undefined : sourceUrl;
	if (cacheUrl) {
		const cachedMedia = getCachedMedia(
			cacheUrl,
			responseCacheQuery(ctx, languages),
		);
		if (cachedMedia) {
			return cachedMedia;
		}
	}

	const richMedia = await prepareDownloadedRichMedia(media);
	const sentMessage = await ctx.api.sendRichMessage(
		APP_ENV.CACHE_CHAT_ID,
		buildRichMessage({
			baseHtml: "",
			captionEnabled: false,
			media: richMedia,
			sourceType: "facebook",
		}),
	);
	const cachedMedia = getCachedMediaFromRichMessage(sentMessage);
	if (!cachedMedia) {
		return null;
	}

	const cachedWithMetadata = {
		...cachedMedia,
		metadata: media.metadata,
	};
	if (cacheUrl) {
		setCachedMedia(cacheUrl, cachedWithMetadata, media.cacheScope);
	}
	return cachedWithMetadata;
}
