import type { MediaClip } from "@postfetch/core";

import { escapeHtml } from "../helpers/html.ts";
import type { DownloadContext } from "../types/context.ts";
import {
	type PostCaptionMeta,
	buildPostCaption,
	captionEnabled,
} from "./caption.ts";
import { type DownloadedMedia, downloadMediaForUrl } from "./download-media.ts";
import { responseLanguages } from "./languages.ts";
import type { CachedMedia } from "./media-file-cache.ts";
import { buildSenderCredit } from "./rich-message.ts";
import { getResponseSettings, responseSlideshowDelay } from "./slideshow.ts";
import {
	type SourceType,
	isMicroblogSource,
	supportsComments,
} from "./sources.ts";

export type DownloadResponse = {
	baseText: string;
	baseTextWithoutComments?: string;
	captionEnabled: boolean;
	media: DownloadedMedia | null;
	sourceType: SourceType;
	text: string;
	error?: string;
	errorCode?: string;
	reason?: string;
	metadata?: PostCaptionMeta;
};

type DownloadResponseData = {
	comments?: number;
	clip?: MediaClip;
	sourceType: SourceType;
	userId: number;
	userName: string;
	url: string;
	fallbackUrl?: string;
};

type DownloadResponseMediaKind = NonNullable<DownloadResponse["media"]>["kind"];

export function responseMediaKind(
	sourceType: SourceType,
	media: DownloadedMedia | CachedMedia,
): DownloadResponseMediaKind | null {
	const first =
		media.kind === "images"
			? ("files" in media ? media.files : media.items)[0]?.kind
			: media.kind;
	return attributionMediaKind(sourceType, media.kind, first, media.metadata);
}

export function attributionMediaKind(
	sourceType: SourceType,
	kind: DownloadResponseMediaKind | null,
	first: DownloadResponseMediaKind | undefined,
	metadata?: PostCaptionMeta | null,
): DownloadResponseMediaKind | null {
	const count = metadata?.mediaCount;
	if (
		(!isMicroblogSource(sourceType) &&
			sourceType !== "reddit" &&
			!metadata?.comments?.length) ||
		count === undefined
	)
		return kind;
	if (!count) return null;
	return count > 1 ? "images" : (first ?? null);
}

type DownloadResponseContext = Pick<
	DownloadContext,
	"chat" | "guestMessage" | "objects" | "i18n"
>;

export function responseCaptionEnabled(
	ctx: DownloadResponseContext,
	sourceType: SourceType,
) {
	return captionEnabled(getResponseSettings(ctx), sourceType);
}

function captionPostUrl(data: DownloadResponseData): string {
	if (data.sourceType !== "instagram") {
		return data.url;
	}
	try {
		const url = new URL(data.url);
		if (!url.searchParams.has("rpxt")) {
			return data.url;
		}
		url.searchParams.delete("rpxt");
		return url.href;
	} catch {
		return data.url;
	}
}

function getPromoText(
	ctx: DownloadResponseContext,
	data: DownloadResponseData,
	kind: string,
	meta?: PostCaptionMeta | null,
) {
	const text = ctx.i18n.t("promoCaption", {
		viewUrl: ctx.i18n.t(`viewOn.${data.sourceType}`, {
			kind: `${kind}${isMicroblogSource(data.sourceType) && meta?.isComment ? " comment" : ""}${meta?.comments?.length ? " with comments" : ""}`,
			postUrl: escapeHtml(captionPostUrl(data)),
			userName: escapeHtml(data.userName),
			userId: data.userId,
		}),
	});
	return data.sourceType === "spotify" && meta?.youtubeUrl
		? `${text} ${ctx.i18n.t(meta.youtubeLiveFallback ? "songSourceLive" : "songSource", { url: escapeHtml(meta.youtubeUrl) })}`
		: text;
}

export function buildDownloadResponseText(
	ctx: DownloadResponseContext,
	data: DownloadResponseData,
	mediaKind: DownloadResponseMediaKind | null,
	title?: string,
	meta?: PostCaptionMeta | null,
) {
	const base = buildSenderCredit(
		data.sourceType,
		buildDownloadResponseBaseText(ctx, data, mediaKind, title, meta),
	);
	if (!meta || !responseCaptionEnabled(ctx, data.sourceType)) {
		return base;
	}
	const quote = buildPostCaption(data.sourceType, meta);
	return quote ? `${quote}\n${base}` : base;
}

export function buildDownloadResponseBaseText(
	ctx: DownloadResponseContext,
	data: DownloadResponseData,
	mediaKind: DownloadResponseMediaKind | null,
	_title?: string,
	meta?: PostCaptionMeta | null,
) {
	if (!mediaKind) {
		return data.sourceType === "youtubeVideo"
			? ctx.i18n.t("error.video")
			: getPromoText(ctx, data, "post", meta);
	}

	if (data.sourceType === "spotify" || data.sourceType === "youtubeMusic") {
		return getPromoText(ctx, data, "song", meta);
	}

	// The "youtube" source matches /shorts/ links; regular links use "youtubeVideo".
	if (data.sourceType === "youtube" && mediaKind === "video") {
		return getPromoText(ctx, data, "short", meta);
	}

	if (data.sourceType === "twitch" && mediaKind === "video") {
		return getPromoText(ctx, data, "clip", meta);
	}

	const kind =
		mediaKind === "images"
			? "slider"
			: mediaKind === "audio"
				? "audio"
				: mediaKind === "image"
					? "image"
					: "video";

	return getPromoText(ctx, data, kind, meta);
}

export async function buildDownloadResponse(
	ctx: DownloadResponseContext,
	data: DownloadResponseData,
): Promise<DownloadResponse> {
	console.info("[DownloadResponse] Building response", {
		sourceType: data.sourceType,
		url: data.url,
		userId: data.userId,
	});

	const { media, error, errorCode, reason, metadata } = await downloadMediaForUrl(
		data.url,
		{
			slideshowDelay: responseSlideshowDelay(ctx),
			comments: data.comments,
			languages: responseLanguages(ctx),
			clip: data.clip,
		},
	);

	if (!media) {
		const baseText = buildDownloadResponseBaseText(
			ctx,
			data,
			null,
			undefined,
			metadata,
		);
		const captionsEnabled = responseCaptionEnabled(ctx, data.sourceType);
		let cachedText: string | undefined;
		return {
			baseText,
			baseTextWithoutComments: metadata?.comments?.length
				? buildDownloadResponseBaseText(ctx, data, null, undefined, {
						...metadata,
						comments: [],
					})
				: baseText,
			captionEnabled: captionsEnabled,
			media: null,
			sourceType: data.sourceType,
			get text() {
				cachedText ??= buildDownloadResponseText(
					ctx,
					data,
					null,
					undefined,
					metadata,
				);
				return cachedText;
			},
			error,
			errorCode,
			reason,
			metadata,
		};
	}

	const attributionKind = responseMediaKind(data.sourceType, media);
	const baseText = buildDownloadResponseBaseText(
		ctx,
		data,
		attributionKind,
		undefined,
		media.metadata,
	);
	let cachedText: string | undefined;
	return {
		baseText,
		baseTextWithoutComments: media.metadata?.comments?.length
			? buildDownloadResponseBaseText(ctx, data, attributionKind, undefined, {
					...media.metadata,
					comments: [],
				})
			: baseText,
		captionEnabled: responseCaptionEnabled(ctx, data.sourceType),
		media,
		metadata: media.metadata,
		sourceType: data.sourceType,
		get text() {
			cachedText ??= buildDownloadResponseText(
				ctx,
				data,
				attributionKind,
				undefined,
				media.metadata,
			);
			return cachedText;
		},
	};
}
