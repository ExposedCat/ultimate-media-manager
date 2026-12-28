import type { PostCaptionMeta } from "./caption.ts";
import { DEFAULT_SETTINGS } from "./chat.ts";

export type CachedMedia =
	| {
			kind: "image";
			fileId: string;
			metadata?: PostCaptionMeta;
	  }
	| {
			kind: "video";
			fileId: string;
			metadata?: PostCaptionMeta;
	  }
	| {
			kind: "audio";
			fileId: string;
			metadata?: PostCaptionMeta;
	  }
	| {
			kind: "images";
			items: CachedMediaGroupItem[];
			metadata?: PostCaptionMeta;
	  };

type CachedMediaGroupItem = {
	kind: "image" | "video";
	fileId: string;
};

export type MediaCacheQuery = {
	slideshowDelay?: number;
	languages?: string[];
};

export type MediaCacheScope = {
	slideshowDelay?: number;
	languages?: string[];
	untranslatedLanguages?: string[];
};

type CacheEntry = {
	url: string;
	scope: MediaCacheScope;
	media: CachedMedia;
};

const MAX_CACHE_ENTRIES = 1_000;
const mediaCache = new Map<string, CacheEntry>();
const keysByUrl = new Map<string, Set<string>>();

type TelegramMediaMessage = {
	rich_message?: { blocks?: RichBlockLike[] };
};

type RichBlockLike = {
	audio?: { file_id?: string };
	blocks?: RichBlockLike[];
	photo?: { file_id?: string }[];
	type?: string;
	video?: { file_id?: string };
};

function removeEntry(key: string) {
	const entry = mediaCache.get(key);
	if (!entry) return;
	mediaCache.delete(key);
	const bucket = keysByUrl.get(entry.url);
	if (!bucket) return;
	bucket.delete(key);
	if (bucket.size === 0) {
		keysByUrl.delete(entry.url);
	}
}

const GLOBAL_TRACKING_PARAMS = new Set([
	"fbclid",
	"gclid",
	"igsh",
	"igshid",
	"rpxt",
	"is_from_webapp",
	"sender_device",
	"si",
	"ref_src",
	"ref_url",
	"share_id",
	"feature",
]);

const TWITTER_HOSTS = new Set([
	"x.com",
	"www.x.com",
	"mobile.x.com",
	"twitter.com",
	"www.twitter.com",
	"mobile.twitter.com",
]);

export function normalizeMediaCacheUrl(url: string) {
	try {
		const normalized = new URL(url.trim());
		normalized.protocol = normalized.protocol.toLowerCase();
		normalized.hostname = normalized.hostname.toLowerCase();
		normalized.hash = "";
		const isTwitter = TWITTER_HOSTS.has(normalized.hostname);
		for (const key of [...normalized.searchParams.keys()]) {
			const lower = key.toLowerCase();
			if (
				lower.startsWith("utm_") ||
				GLOBAL_TRACKING_PARAMS.has(lower) ||
				(isTwitter && (lower === "s" || lower === "t"))
			) {
				normalized.searchParams.delete(key);
			}
		}
		normalized.searchParams.sort();

		if (normalized.pathname !== "/" && normalized.pathname.endsWith("/")) {
			normalized.pathname = normalized.pathname.slice(0, -1);
		}

		return normalized.toString();
	} catch {
		return url.trim();
	}
}

function languageAllowed(languages: string[], source: string): boolean {
	return languages.some(
		(language) => source === language || source.startsWith(`${language}-`),
	);
}

function sameLanguages(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

function matchesScope(
	scope: MediaCacheScope,
	query: { slideshowDelay: number; languages: string[] },
): boolean {
	if (
		scope.slideshowDelay !== undefined &&
		scope.slideshowDelay !== query.slideshowDelay
	) {
		return false;
	}
	if (
		scope.languages !== undefined &&
		!sameLanguages(scope.languages, query.languages)
	) {
		return false;
	}
	if (
		scope.untranslatedLanguages !== undefined &&
		query.languages.length > 0 &&
		!scope.untranslatedLanguages.every((source) =>
			languageAllowed(query.languages, source),
		)
	) {
		return false;
	}
	return true;
}

function cacheEntryKey(normalizedUrl: string, scope: MediaCacheScope): string {
	return JSON.stringify([
		normalizedUrl,
		scope.slideshowDelay ?? null,
		scope.languages ?? null,
		scope.untranslatedLanguages ?? null,
	]);
}

export function getCachedMedia(
	url: string,
	query: MediaCacheQuery = {},
): CachedMedia | null {
	const normalizedUrl = normalizeMediaCacheUrl(url);
	const keys = keysByUrl.get(normalizedUrl);
	if (!keys) return null;
	const resolved = {
		slideshowDelay: query.slideshowDelay ?? DEFAULT_SETTINGS.slideshowDelay,
		languages: query.languages ?? DEFAULT_SETTINGS.languages,
	};
	for (const key of keys) {
		const entry = mediaCache.get(key);
		if (!entry || !matchesScope(entry.scope, resolved)) {
			continue;
		}
		mediaCache.delete(key);
		mediaCache.set(key, entry);
		return entry.media;
	}
	return null;
}

export function setCachedMedia(
	url: string,
	media: CachedMedia,
	scope: MediaCacheScope = {},
): string {
	const normalizedUrl = normalizeMediaCacheUrl(url);
	const normalizedScope: MediaCacheScope = {
		...(scope.slideshowDelay !== undefined && {
			slideshowDelay: scope.slideshowDelay,
		}),
		...(scope.languages !== undefined && {
			languages: [...scope.languages],
		}),
		...(scope.untranslatedLanguages !== undefined && {
			untranslatedLanguages: [...scope.untranslatedLanguages].sort(),
		}),
	};
	const key = cacheEntryKey(normalizedUrl, normalizedScope);

	if (mediaCache.has(key)) {
		removeEntry(key);
	} else if (mediaCache.size >= MAX_CACHE_ENTRIES) {
		const oldestKey = mediaCache.keys().next().value;
		if (oldestKey) {
			removeEntry(oldestKey);
		}
	}

	mediaCache.set(key, {
		url: normalizedUrl,
		scope: normalizedScope,
		media,
	});
	let bucket = keysByUrl.get(normalizedUrl);
	if (!bucket) {
		bucket = new Set();
		keysByUrl.set(normalizedUrl, bucket);
	}
	bucket.add(key);
	return normalizedUrl;
}

export function deleteCachedMedia(
	url: string,
	query?: MediaCacheQuery,
): boolean {
	const normalizedUrl = normalizeMediaCacheUrl(url);
	const keys = keysByUrl.get(normalizedUrl);
	if (!keys) return false;
	let deleted = false;
	if (!query) {
		for (const key of [...keys]) {
			removeEntry(key);
			deleted = true;
		}
		return deleted;
	}
	const resolved = {
		slideshowDelay: query.slideshowDelay ?? DEFAULT_SETTINGS.slideshowDelay,
		languages: query.languages ?? DEFAULT_SETTINGS.languages,
	};
	for (const key of [...keys]) {
		const entry = mediaCache.get(key);
		if (entry && matchesScope(entry.scope, resolved)) {
			removeEntry(key);
			deleted = true;
		}
	}
	return deleted;
}

export function getCachedMediaFromRichMessage(
	message: unknown,
): CachedMedia | null {
	const blocks = (message as TelegramMediaMessage).rich_message?.blocks ?? [];
	const items = collectRichMedia(blocks);
	if (items.length === 0) {
		return null;
	}
	if (items.length > 1) {
		const groupItems = items.filter(
			(item): item is Extract<typeof item, { kind: "image" | "video" }> =>
				item.kind === "image" || item.kind === "video",
		);
		return groupItems.length === items.length
			? { kind: "images", items: groupItems }
			: null;
	}

	return items[0];
}

function collectRichMedia(
	blocks: RichBlockLike[],
): Extract<CachedMedia, { kind: "image" | "video" | "audio" }>[] {
	const media: Extract<CachedMedia, { kind: "image" | "video" | "audio" }>[] =
		[];
	for (const block of blocks) {
		const photoFileId = block.photo?.at(-1)?.file_id;
		if (photoFileId) {
			media.push({ kind: "image", fileId: photoFileId });
		}
		if (block.video?.file_id) {
			media.push({ kind: "video", fileId: block.video.file_id });
		}
		if (block.audio?.file_id) {
			media.push({ kind: "audio", fileId: block.audio.file_id });
		}
		if (block.blocks) {
			media.push(...collectRichMedia(block.blocks));
		}
	}
	return media;
}
