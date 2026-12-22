import type { InputRichMessageWithoutUpload } from "grammy/types";
import { sliceUtf16 } from "../helpers/text.ts";
import type { DownloadContext } from "../types/context.ts";
import { hydrateAuthorAvatars } from "./avatar-emoji.ts";
import { cacheDownloadedMedia, responseCacheQuery } from "./cache-media.ts";
import {
	type MessageLike,
	commentsAfterUrl,
	extractUrlsFromMessage,
	forceAdAfterUrl,
	suffixAfterUrl,
} from "./context-message.ts";
import {
	type DownloadResponse,
	buildDownloadResponse,
	buildDownloadResponseBaseText,
	buildDownloadResponseText,
	responseCaptionEnabled,
	responseMediaKind,
} from "./download-response.ts";
import { reserveDeveloperNotice } from "./developer-notice.ts";
import {
	classifyMediaSendFailure,
	getFailureCode,
	isCachedMediaInvalid,
} from "./failure.ts";
import {
	type CachedMedia,
	deleteCachedMedia,
	getCachedMedia,
	getCachedMediaFromRichMessage,
	setCachedMedia,
} from "./media-file-cache.ts";
import { prepareDownloadedRichMedia } from "./rich-media-upload.ts";
import {
	sendLinkPosts,
	sendRichMessageWithFallback,
} from "./rich-message-send.ts";
import {
	type RichMediaItem,
	type RichMessageData,
	buildRichMessage,
} from "./rich-message.ts";
import { getResponseSettings } from "./slideshow.ts";
import {
	type InputMatcher,
	type MatchInputResult,
	type SourceType,
	matchInput,
	normalizeInputUrl,
} from "./sources.ts";
import { youtubeClip } from "./youtube-clip.ts";

type InputMatcherOrResult = InputMatcher | MatchInputResult;

function buildReplyExtra(ctx: DownloadContext) {
	const message = ctx.msg as
		| (MessageLike & {
				is_topic_message?: boolean;
				message_thread_id?: number;
				reply_to_message?: { message_id?: number } | null;
		  })
		| null;

	return {
		...(message?.is_topic_message && {
			message_thread_id: message.message_thread_id,
		}),
		...(message?.reply_to_message?.message_id && {
			reply_parameters: {
				message_id: message.reply_to_message.message_id,
				allow_sending_without_reply: true,
			},
		}),
	};
}

async function replyWithCachedMedia(
	ctx: DownloadContext,
	media: CachedMedia,
	baseText: string,
	baseTextWithoutComments: string,
	captionEnabled: boolean,
	sourceType: SourceType,
	replyExtra: ReturnType<typeof buildReplyExtra>,
	forceAd = false,
) {
	return await replyWithRichFallback(
		ctx,
		{
			baseHtml: baseText,
			baseHtmlWithoutComments: baseTextWithoutComments,
			captionEnabled,
			media: cachedMediaItems(media),
			metadata: media.metadata,
			sourceType,
		},
		replyExtra,
		forceAd,
	);
}

async function reactWithEyes(ctx: DownloadContext) {
	if (!ctx.chat || !ctx.msg?.message_id || ctx.guestMessage) {
		return;
	}

	try {
		await ctx.api.setMessageReaction(ctx.chat.id, ctx.msg.message_id, [
			{ type: "emoji", emoji: "👀" },
		]);
		console.info("[Reaction] Added eyes reaction", {
			chatId: ctx.chat.id,
			messageId: ctx.msg.message_id,
		});
	} catch (error) {
		console.warn("[Reaction] Failed to add eyes reaction", {
			chatId: ctx.chat.id,
			messageId: ctx.msg.message_id,
			error,
		});
	}
}

type GuestQueryResult = Parameters<DownloadContext["answerGuestQuery"]>[0];
type CaptionAuthor = {
	userId: number;
	userName: string;
};

type GuestMediaMetadata = {
	description?: string;
	plainText: string;
	title: string;
};
type MessageAuthor = {
	id: number;
	first_name: string;
	last_name?: string;
};

type MessageWithAuthor = MessageLike & {
	from?: MessageAuthor;
};

function stripHtml(text: string) {
	return text.replace(/<[^>]+>/g, "").trim();
}

function buildMediaSendFailureText(ctx: DownloadContext, error: unknown) {
	const failure = classifyMediaSendFailure(error);
	return ctx.i18n.t(`error.send.${failure.reason}`, {
		code: failure.code,
	});
}

function buildResultSendFailureText(ctx: DownloadContext, error: unknown) {
	return ctx.i18n.t("error.send.resultUnknown", {
		code: getFailureCode(error),
	});
}

function buildDownloadFailureText(
	ctx: DownloadContext,
	result: DownloadResponse,
) {
	if (result.reason && USER_FACING_REASONS.has(result.reason)) {
		return ctx.i18n.t("reasonNotice", {
			viewOn: result.text,
			reason: ctx.i18n.t(`reason.${result.reason}`),
		});
	}

	return ctx.i18n.t("error.downloadFailed", {
		code: result.errorCode ?? getFailureCode(result.error),
	});
}

function buildUnexpectedDownloadFailureText(
	ctx: DownloadContext,
	error: unknown,
) {
	return ctx.i18n.t("error.downloadFailed", {
		code: getFailureCode(error),
	});
}

async function replyWithMediaSendFailure(
	ctx: DownloadContext,
	error: unknown,
	replyExtra: ReturnType<typeof buildReplyExtra>,
) {
	await ctx.reply(buildMediaSendFailureText(ctx, error), {
		parse_mode: "HTML",
		...replyExtra,
	});
}

// Causes worth explaining instead of reducing them to an unknown error code.
const USER_FACING_REASONS = new Set([
	"ageRestricted",
	"private",
	"loginRequired",
	"deleted",
	"notFound",
	"noMatch",
	"youtubeBotCheck",
]);

async function replyWithDownloadFailure(
	ctx: DownloadContext,
	result: DownloadResponse,
	replyExtra: ReturnType<typeof buildReplyExtra>,
) {
	await ctx.reply(buildDownloadFailureText(ctx, result), {
		parse_mode: "HTML",
		...replyExtra,
	});
}

// Text-only posts still use the same rich structure, just without media blocks.
async function replyWithText(
	ctx: DownloadContext,
	result: DownloadResponse,
	replyExtra: ReturnType<typeof buildReplyExtra>,
	forceAd = false,
) {
	await replyWithRichFallback(
		ctx,
		buildResultRichData(result, []),
		replyExtra,
		forceAd,
	);
}

function buildGuestMediaMetadata(text: string): GuestMediaMetadata {
	const plainText = stripHtml(text);
	return {
		plainText,
		title: sliceUtf16(plainText, 64) || "Download result",
		description: sliceUtf16(plainText, 128) || undefined,
	};
}

export function cachedMediaItems(media: CachedMedia): RichMediaItem<string>[] {
	return media.kind === "images"
		? media.items.map((item) => ({ kind: item.kind, media: item.fileId }))
		: [{ kind: media.kind, media: media.fileId }];
}

function buildResultRichData<T>(
	result: DownloadResponse,
	media: RichMediaItem<T>[],
): RichMessageData<T> {
	return {
		baseHtml: result.baseText,
		baseHtmlWithoutComments: result.baseTextWithoutComments,
		captionEnabled: result.captionEnabled,
		media,
		metadata: result.metadata,
		sourceType: result.sourceType,
	};
}

async function replyWithRichFallback(
	ctx: DownloadContext,
	data: RichMessageData,
	replyExtra: ReturnType<typeof buildReplyExtra>,
	forceAd = false,
	preHydrated?: Promise<RichMessageData[]>,
	preReserved?: Promise<Awaited<ReturnType<typeof reserveDeveloperNotice>>>,
) {
	const [[hydrated], notice] = await Promise.all([
		preHydrated ?? hydrateAuthorAvatars(ctx, [data]),
		preReserved ?? reserveDeveloperNotice(ctx, { force: forceAd }),
	]);
	try {
		const sent = await sendLinkPosts([hydrated], (message) =>
			ctx.replyWithRichMessage(
				notice ? notice.appendTo(message) : message,
				replyExtra,
			),
		);
		await notice?.commit();
		return sent;
	} catch (error) {
		await notice?.rollback();
		throw error;
	}
}

function buildGuestArticleResultFromText(text: string): GuestQueryResult {
	const { title, description } = buildGuestMediaMetadata(text);

	return {
		type: "article",
		id: crypto.randomUUID(),
		title,
		description,
		input_message_content: {
			message_text: text,
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
		},
	};
}

function buildGuestRichArticleResult(
	text: string,
	richMessage: InputRichMessageWithoutUpload,
): GuestQueryResult {
	const { title, description } = buildGuestMediaMetadata(text);
	return {
		type: "article",
		id: crypto.randomUUID(),
		title,
		description,
		input_message_content: { rich_message: richMessage },
	};
}

async function answerGuestRichMessageWithFallback(
	ctx: DownloadContext,
	data: RichMessageData<string>,
	text: string,
	forceAd = false,
) {
	const [[hydrated], notice] = await Promise.all([
		hydrateAuthorAvatars(ctx, [data]),
		reserveDeveloperNotice(ctx, { force: forceAd }),
	]);
	try {
		const sent = await sendRichMessageWithFallback(hydrated, async (next) => {
			const cleanMessage = buildRichMessage(next);
			await notice?.prepare(cleanMessage);
			const guestResult = buildGuestRichArticleResult(
				text,
				notice ? notice.appendTo(cleanMessage) : cleanMessage,
			);
			await ctx.answerGuestQuery(guestResult);
			return guestResult;
		});
		await notice?.commit();
		return sent;
	} catch (error) {
		await notice?.rollback();
		throw error;
	}
}

async function answerGuestFailure(
	ctx: DownloadContext,
	text: string,
	sourceType: string,
	url: string,
) {
	try {
		await ctx.answerGuestQuery(buildGuestArticleResultFromText(text));
		console.info("[GuestQuery] Answered with failure notice", {
			userId: ctx.from?.id,
			sourceType,
			url,
		});
	} catch (error) {
		console.error("[GuestQuery] Failed to answer with failure notice", {
			userId: ctx.from?.id,
			sourceType,
			url,
			error,
		});
	}
}

async function answerGuestQueryWithCachedMedia(
	ctx: DownloadContext,
	media: CachedMedia,
	text: string,
	baseText: string,
	baseTextWithoutComments: string,
	captionEnabled: boolean,
	sourceType: SourceType,
	url: string,
	forceAd = false,
) {
	try {
		const sentResult = await answerGuestRichMessageWithFallback(
			ctx,
			{
				baseHtml: baseText,
				baseHtmlWithoutComments: baseTextWithoutComments,
				captionEnabled,
				media: cachedMediaItems(media),
				metadata: media.metadata,
				sourceType,
			},
			text,
			forceAd,
		);
		console.info("[GuestQuery] Answered cached guest query", {
			userId: ctx.from?.id,
			sourceType,
			mediaKind: media.kind,
			resultType: sentResult.type,
			url,
		});
		return true;
	} catch (error) {
		if (!isCachedMediaInvalid(error)) throw error;
		deleteCachedMedia(url, responseCacheQuery(ctx));
		console.warn(
			"[GuestQuery] Cached media answer failed; removed cache entry",
			{
				userId: ctx.from?.id,
				sourceType,
				mediaKind: media.kind,
				url,
				error,
			},
		);
		return false;
	}
}

async function buildGuestQueryData(
	ctx: DownloadContext,
	result: DownloadResponse,
	url: string,
): Promise<RichMessageData<string>> {
	const cachedMedia = result.media
		? await cacheDownloadedMedia(ctx, result.media, url)
		: null;
	if (cachedMedia) {
		return buildResultRichData(result, cachedMediaItems(cachedMedia));
	}

	if (result.media) {
		console.info(
			"[GuestQuery] Falling back to a media-free rich result: cache upload did not produce reusable media",
			{ mediaKind: result.media.kind },
		);
	} else {
		console.info(
			"[GuestQuery] Using rich article result for text-only response",
		);
	}
	return buildResultRichData<string>(result, []);
}

function getCaptionAuthor(
	ctx: DownloadContext,
	sourceMessage: MessageLike | null | undefined,
): CaptionAuthor | null {
	const sourceUser = (sourceMessage as MessageWithAuthor | null | undefined)
		?.from;

	if (sourceUser) {
		return {
			userId: sourceUser.id,
			userName: [sourceUser.first_name, sourceUser.last_name]
				.filter(Boolean)
				.join(" "),
		};
	}

	if (!ctx.from) {
		return null;
	}

	return {
		userId: ctx.from.id,
		userName: [ctx.from.first_name, ctx.from.last_name]
			.filter(Boolean)
			.join(" "),
	};
}

async function answerGuestQuery(
	ctx: DownloadContext,
	result: DownloadResponse,
	sourceType: string,
	url: string,
	forceAd = false,
) {
	let data: RichMessageData<string>;
	try {
		data = await buildGuestQueryData(ctx, result, url);
	} catch (error) {
		console.error("[GuestQuery] Failed to build guest query result", {
			userId: ctx.from?.id,
			sourceType,
			mediaKind: result.media?.kind ?? "text",
			url,
			error,
		});
		await answerGuestFailure(
			ctx,
			result.media
				? buildMediaSendFailureText(ctx, error)
				: buildResultSendFailureText(ctx, error),
			sourceType,
			url,
		);
		return false;
	}

	try {
		const guestResult = await answerGuestRichMessageWithFallback(
			ctx,
			data,
			result.text,
			forceAd,
		);
		console.info("[GuestQuery] Answered guest query", {
			userId: ctx.from?.id,
			sourceType,
			mediaKind: result.media?.kind ?? "text",
			resultType: guestResult.type,
			url,
		});
		return true;
	} catch (error) {
		console.error("[GuestQuery] Failed to answer guest query", {
			userId: ctx.from?.id,
			sourceType,
			mediaKind: result.media?.kind ?? "text",
			url,
			error,
		});
		await answerGuestFailure(
			ctx,
			result.media
				? buildMediaSendFailureText(ctx, error)
				: buildResultSendFailureText(ctx, error),
			sourceType,
			url,
		);
	}

	return false;
}

export async function downloadMatchedUrl(
	ctx: DownloadContext,
	inputUrl: string,
	matcherOrResult: InputMatcherOrResult = matchInput,
	sourceMessage: MessageLike | null | undefined = ctx.msg,
) {
	const url = normalizeInputUrl(inputUrl);
	const captionAuthor = getCaptionAuthor(ctx, sourceMessage);
	if (!ctx.from || !captionAuthor) {
		return false;
	}

	const { type, fallbackUrl, match } =
		typeof matcherOrResult === "function"
			? matcherOrResult(url)
			: matcherOrResult;
	if (!type || !match) {
		console.info("[Download] No matcher found", {
			userId: ctx.from.id,
			url,
		});
		return false;
	}

	console.info("[Download] Matched URL", {
		userId: ctx.from.id,
		captionUserId: captionAuthor.userId,
		captionUserName: captionAuthor.userName,
		sourceType: type,
		url,
		fallbackUrl,
	});
	const finish = (result: boolean) => {
		try {
			ctx.telemetry?.event("download", {
				platform: type,
				url,
				result,
			});
		} catch (error) {
			console.warn("[Download] Failed to emit telemetry event", {
				platform: type,
				url,
				result,
				error,
			});
		}
		return result;
	};
	const replyExtra = buildReplyExtra(ctx);

	const eyesReaction = reactWithEyes(ctx);
	try {
		console.info("[Download] Building response", {
			userId: ctx.from.id,
			sourceType: type,
			url,
		});

		const comments =
			type === "twitter" || type === "threads" || type === "reddit"
				? commentsAfterUrl(sourceMessage, inputUrl)
				: 0;
		const clip =
			type === "youtubeVideo"
				? youtubeClip(
						url,
						suffixAfterUrl(sourceMessage, inputUrl),
						getResponseSettings(ctx).youtubeClip,
					)
				: null;
		const cacheable = comments === 0 && !clip;
		const forceAd = forceAdAfterUrl(sourceMessage, inputUrl);
		const responseData = {
			comments,
			...(clip && { clip }),
			sourceType: type,
			userId: captionAuthor.userId,
			userName: captionAuthor.userName,
			url,
			fallbackUrl: fallbackUrl ?? undefined,
		};
		const cacheQuery = responseCacheQuery(ctx);
		const cachedMedia = cacheable ? getCachedMedia(url, cacheQuery) : null;
		if (cachedMedia) {
			const attributionKind = responseMediaKind(type, cachedMedia);
			const cachedBaseText = buildDownloadResponseBaseText(
				ctx,
				responseData,
				attributionKind,
				undefined,
				cachedMedia.metadata,
			);
			const cachedCaptionEnabled = responseCaptionEnabled(ctx, type);
			const cachedBaseTextWithoutComments = cachedMedia.metadata?.comments
				?.length
				? buildDownloadResponseBaseText(
						ctx,
						responseData,
						attributionKind,
						undefined,
						{ ...cachedMedia.metadata, comments: [] },
					)
				: cachedBaseText;
			if (ctx.guestMessage) {
				const cachedText = buildDownloadResponseText(
					ctx,
					responseData,
					attributionKind,
					undefined,
					cachedMedia.metadata,
				);
				const sent = await answerGuestQueryWithCachedMedia(
					ctx,
					cachedMedia,
					cachedText,
					cachedBaseText,
					cachedBaseTextWithoutComments,
					cachedCaptionEnabled,
					type,
					url,
					forceAd,
				);
				if (sent) {
					return finish(true);
				}
			} else {
				try {
					await replyWithCachedMedia(
						ctx,
						cachedMedia,
						cachedBaseText,
						cachedBaseTextWithoutComments,
						cachedCaptionEnabled,
						type,
						replyExtra,
						forceAd,
					);
					console.info("[Download] Sent cached media result", {
						userId: ctx.from.id,
						sourceType: type,
						mediaKind: cachedMedia.kind,
						url,
					});
					return finish(true);
				} catch (error) {
					if (!isCachedMediaInvalid(error)) throw error;
					deleteCachedMedia(url, cacheQuery);
					console.warn(
						"[Download] Cached media send failed; removed cache entry",
						{
							userId: ctx.from.id,
							sourceType: type,
							mediaKind: cachedMedia.kind,
							url,
							error,
						},
					);
				}
			}
		}

		const result = await buildDownloadResponse(ctx, responseData);

		try {
			console.info("[Download] Built response", {
				userId: ctx.from.id,
				sourceType: type,
				mediaKind: result.media?.kind ?? "text",
				url,
			});

			if (ctx.guestMessage) {
				if (!result.media && !result.metadata) {
					await answerGuestFailure(
						ctx,
						buildDownloadFailureText(ctx, result),
						type,
						url,
					);
					return finish(false);
				}
				return finish(await answerGuestQuery(ctx, result, type, url, forceAd));
			}

			if (!result.media) {
				if (result.metadata) {
					await replyWithText(ctx, result, replyExtra, forceAd);
				} else {
					await replyWithDownloadFailure(ctx, result, replyExtra);
					console.info("[Download] Sent download failure notice", {
						userId: ctx.from.id,
						sourceType: type,
						reason: result.reason,
						url,
					});
					return finish(false);
				}
			} else {
				const media = result.media;
				const baseRichData: RichMessageData = buildResultRichData(result, []);
				const noticePromise = reserveDeveloperNotice(ctx, { force: forceAd });
				let mediaItems: RichMediaItem[];
				let hydratedMeta: RichMessageData;
				try {
					const [prepared, [hydrated]] = await Promise.all([
						prepareDownloadedRichMedia(media),
						hydrateAuthorAvatars(ctx, [baseRichData]),
					]);
					mediaItems = prepared;
					hydratedMeta = hydrated;
				} catch (error) {
					await (await noticePromise)?.rollback();
					throw error;
				}
				const richData: RichMessageData = {
					...hydratedMeta,
					media: mediaItems,
				};
				const sentMessage = await replyWithRichFallback(
					ctx,
					richData,
					replyExtra,
					forceAd,
					Promise.resolve([richData]),
					noticePromise,
				);
				const cachedMedia = getCachedMediaFromRichMessage(sentMessage);
				if (cachedMedia && cacheable) {
					const normalizedUrl = setCachedMedia(
						url,
						{
							...cachedMedia,
							metadata: media.metadata,
						},
						media.cacheScope,
					);
					console.info("[Download] Cached rich media file IDs", {
						userId: ctx.from.id,
						sourceType: type,
						mediaKind: cachedMedia.kind,
						fileCount:
							cachedMedia.kind === "images" ? cachedMedia.items.length : 1,
						url,
						normalizedUrl,
					});
				}
			}

			console.info("[Download] Sent result", {
				userId: ctx.from.id,
				sourceType: type,
				mediaKind: result.media?.kind ?? "text",
				url,
			});
			return finish(true);
		} catch (error) {
			console.error("[Failed to send result]", {
				userId: ctx.from.id,
				sourceType: type,
				mediaKind: result.media?.kind ?? "text",
				url,
				error,
			});

			if (result.media || result.metadata) {
				try {
					if (result.media) {
						await replyWithMediaSendFailure(ctx, error, replyExtra);
					} else {
						await ctx.reply(buildResultSendFailureText(ctx, error), {
							parse_mode: "HTML",
							...replyExtra,
						});
					}
					console.info("[Download] Sent delivery failure notice", {
						userId: ctx.from.id,
						sourceType: type,
						url,
					});
				} catch (noticeError) {
					console.error("[Download] Failed to send delivery failure notice", {
						userId: ctx.from.id,
						sourceType: type,
						url,
						error: noticeError,
					});
				}
			}

			return finish(false);
		}
	} catch (error) {
		console.error("[Failed to download media]", {
			userId: ctx.from.id,
			sourceType: type,
			url,
			error,
		});
		const failureText = buildUnexpectedDownloadFailureText(ctx, error);
		if (ctx.guestMessage) {
			await answerGuestFailure(ctx, failureText, type, url);
		} else {
			try {
				await ctx.reply(failureText, {
					parse_mode: "HTML",
					...replyExtra,
				});
			} catch (noticeError) {
				console.error("[Download] Failed to send download failure notice", {
					userId: ctx.from.id,
					sourceType: type,
					url,
					error: noticeError,
				});
			}
		}
		return finish(false);
	} finally {
		await eyesReaction;
	}
}
