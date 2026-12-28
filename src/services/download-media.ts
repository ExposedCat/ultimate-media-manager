import { InputFile } from "grammy";

import type { PostCaptionMeta } from "./caption.ts";
import { getFailureCode, isYoutubeBotCheck } from "./failure.ts";
import type { DownloadMediaFile, DownloadMediaResult } from "./media.ts";
import {
	type MediaCacheScope,
	normalizeMediaCacheUrl,
} from "./media-file-cache.ts";
import {
	type MediaDownloadOptions,
	downloadWithPostfetch,
} from "./postfetch.ts";

const inFlightDownloads = new Map<string, Promise<DownloadMediaResult | null>>();

function inFlightKey(url: string, options: MediaDownloadOptions): string {
	return JSON.stringify([
		normalizeMediaCacheUrl(url),
		options.slideshowDelay ?? null,
		options.languages?.length ? options.languages : null,
		options.comments ?? 0,
		options.clip ?? null,
	]);
}

type DownloadedMediaGroupItem = {
	file: InputFile;
	media: DownloadMediaFile;
	kind: "image" | "video";
};

export type DownloadedMedia =
	| {
			kind: "image" | "video" | "audio";
			file: InputFile;
			bytes?: Uint8Array;
			extension?: string;
			filename?: string;
			duration?: number;
			height?: number;
			title?: string;
			metadata?: PostCaptionMeta;
			cacheScope?: MediaCacheScope;
			thumbnail?: Uint8Array;
			width?: number;
	  }
	| {
			kind: "images";
			files: DownloadedMediaGroupItem[];
			metadata?: PostCaptionMeta;
			cacheScope?: MediaCacheScope;
	  };

// Reads the typed unavailability cause that @postfetch/core attaches to its
// errors; absent on resolvers (or older library versions) that do not set it.
function postfetchReason(error: unknown): string | undefined {
	if (error instanceof Error && "reason" in error) {
		const value = (error as { reason?: unknown }).reason;
		if (typeof value === "string") return value;
	}
	return isYoutubeBotCheck(error) ? "youtubeBotCheck" : undefined;
}

export async function downloadMediaForUrl(
	url: string,
	options: MediaDownloadOptions = {},
): Promise<{
	media: DownloadedMedia | null;
	error?: string;
	errorCode?: string;
	reason?: string;
	metadata?: PostCaptionMeta;
}> {
	let result: DownloadMediaResult | null;
	const key = inFlightKey(url, options);
	let pending = inFlightDownloads.get(key);
	if (!pending) {
		pending = downloadWithPostfetch(url, options).finally(() => {
			if (inFlightDownloads.get(key) === pending) {
				inFlightDownloads.delete(key);
			}
		});
		inFlightDownloads.set(key, pending);
	}
	try {
		result = await pending;
	} catch (caught) {
		const errorCode = getFailureCode(caught);
		return {
			media: null,
			error: caught instanceof Error ? caught.message : String(caught),
			...(errorCode !== "unknown" && { errorCode }),
			reason: postfetchReason(caught),
		};
	}
	if (!result) {
		console.info("[DownloadMedia] Postfetch returned no media", { url });
		return { media: null };
	}
	if (result.type === "text") {
		console.info("[DownloadMedia] Resolved a text post", { url });
		return { media: null, metadata: result.metadata };
	}
	console.info("[DownloadMedia] Downloaded media", {
		url,
		mediaType: result.type,
		mediaKind: result.type === "single" ? result.mediaKind : "multiple",
	});
	return { media: toDownloadedMedia(result) };
}

export function toDownloadedMedia(
	result: Exclude<DownloadMediaResult, { type: "text" }>,
): DownloadedMedia | null {
	if (result.type === "multiple") {
		const files = result.files
			.filter(
				(file): file is DownloadMediaFile & { mediaKind: "image" | "video" } =>
					file.mediaKind === "image" || file.mediaKind === "video",
			)
			.map((file) => ({
				kind: file.mediaKind,
				file: new InputFile(file.data, file.filename),
				media: file,
			}));

		if (files.length === 0) {
			return null;
		}

		if (files.length === 1) {
			const [item] = files;
			return {
				kind: item.kind,
				bytes: item.media.data,
				extension: item.media.extension,
				file: item.file,
				filename: item.media.filename,
				duration: item.media.duration,
				height: item.media.height,
				metadata: result.metadata,
				cacheScope: result.cacheScope,
				thumbnail: item.media.thumbnail,
				width: item.media.width,
			};
		}

		return {
			kind: "images",
			files,
			metadata: result.metadata,
			cacheScope: result.cacheScope,
		};
	}

	return {
		kind: result.mediaKind,
		bytes: result.file.data,
		extension: result.extension,
		file: new InputFile(result.file.data, result.file.filename),
		filename: result.file.filename,
		duration: result.file.duration,
		height: result.file.height,
		metadata: result.metadata,
		cacheScope: result.cacheScope,
		thumbnail: result.file.thumbnail,
		width: result.file.width,
	};
}
