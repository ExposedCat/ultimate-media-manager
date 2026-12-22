import { Composer } from "grammy";

import { responseCacheQuery } from "../services/cache-media.ts";
import {
	commentsAfterUrl,
	extractUrlsFromMessage,
	isStandaloneUrlMessage,
	shouldIgnoreForwardedMessage,
	suffixAfterUrl,
} from "../services/context-message.ts";
import { downloadMediaForUrl } from "../services/download-media.ts";
import { responseLanguages } from "../services/languages.ts";
import { getCachedMedia } from "../services/media-file-cache.ts";
import { getResponseSettings, responseSlideshowDelay } from "../services/slideshow.ts";
import {
	matchDownloadCommandInput,
	matchInput,
	normalizeInputUrl,
} from "../services/sources.ts";
import { downloadMatchedUrl } from "../services/url-download.ts";
import { youtubeClip } from "../services/youtube-clip.ts";
import type { CustomContext } from "../types/context.ts";

const PREFETCH_CONCURRENCY = 3;

export const mediaDownloadController = new Composer<CustomContext>();
mediaDownloadController.on(
	["message::url", "message::text_link"],
	async (ctx, next) => {
		if (shouldIgnoreForwardedMessage(ctx.message, ctx.chat.type)) {
			return;
		}

		const urls = extractUrlsFromMessage(ctx.message);
		const matcher =
			ctx.message.via_bot?.username?.toLowerCase() === "vid"
				? matchDownloadCommandInput
				: matchInput;
		console.info("[AutoDownload] Processing message URLs", {
			userId: ctx.from.id,
			chatId: ctx.chat.id,
			messageId: ctx.message.message_id,
			urlCount: urls.length,
		});

		if (urls.length > 1) {
			const cacheQuery = responseCacheQuery(ctx);
			const slideshowDelay = responseSlideshowDelay(ctx);
			const languages = responseLanguages(ctx);
			const clipEnabled = getResponseSettings(ctx).youtubeClip;
			const toPrefetch: Array<{
				url: string;
				comments: number;
				clip: ReturnType<typeof youtubeClip>;
			}> = [];
			for (const rawUrl of urls.slice(1)) {
				const normalized = normalizeInputUrl(rawUrl);
				const matched = matcher(normalized);
				if (!matched.type || !matched.match) continue;
				const comments =
					matched.type === "twitter" ||
					matched.type === "threads" ||
					matched.type === "reddit"
						? commentsAfterUrl(ctx.message, rawUrl)
						: 0;
				const clip =
					matched.type === "youtubeVideo"
						? youtubeClip(
								normalized,
								suffixAfterUrl(ctx.message, rawUrl),
								clipEnabled,
							)
						: null;
				if (comments === 0 && !clip && getCachedMedia(normalized, cacheQuery)) {
					continue;
				}
				toPrefetch.push({ url: normalized, comments, clip });
			}
			if (toPrefetch.length > 0) {
				let cursor = 0;
				const worker = async () => {
					while (cursor < toPrefetch.length) {
						const entry = toPrefetch[cursor++];
						await downloadMediaForUrl(entry.url, {
							slideshowDelay,
							languages,
							comments: entry.comments,
							...(entry.clip && { clip: entry.clip }),
						}).catch(() => undefined);
					}
				};
				for (
					let i = 0;
					i < Math.min(PREFETCH_CONCURRENCY, toPrefetch.length);
					i++
				) {
					void worker();
				}
			}
		}

		let shouldCleanup = false;
		let somethingSent = false;

		for (const url of urls) {
			console.info("[AutoDownload] Attempting URL", {
				userId: ctx.from.id,
				chatId: ctx.chat.id,
				messageId: ctx.message.message_id,
				url,
			});
			const sent = await downloadMatchedUrl(ctx, url, matcher, ctx.message);
			if (sent) {
				somethingSent = true;
				if (!shouldCleanup && isStandaloneUrlMessage(ctx.message, url)) {
					shouldCleanup = true;
				}
			}
		}

		if (!somethingSent) {
			console.info("[AutoDownload] No media sent; keeping source message", {
				userId: ctx.from.id,
				chatId: ctx.chat.id,
				messageId: ctx.message.message_id,
			});
			return await next();
		}

		if (shouldCleanup && ctx.objects.chat?.settings?.cleanup) {
			try {
				await ctx.deleteMessage();
				console.info("[AutoDownload] Deleted source message after cleanup", {
					chatId: ctx.chat.id,
					messageId: ctx.message.message_id,
				});
			} catch (error) {
				console.warn("[AutoDownload] Failed to delete source message", {
					chatId: ctx.chat.id,
					messageId: ctx.message.message_id,
					error,
				});
			}
		}
	},
);
