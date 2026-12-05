import { GrammyError, HttpError } from "grammy";
import type { PostCaptionMeta } from "../services/caption.ts";
import { commentSections } from "../services/comment-sections.ts";
import { reserveDeveloperNotice } from "../services/developer-notice.ts";
import {
	attributionMediaKind,
	buildDownloadResponseBaseText,
	responseCaptionEnabled,
} from "../services/download-response.ts";
import {
	classifyMediaSendFailure,
	isCachedMediaInvalid,
} from "../services/failure.ts";
import { responseLanguages } from "../services/languages.ts";
import { resolveLinkMedia } from "../services/link-media.ts";
import { deleteCachedMedia } from "../services/media-file-cache.ts";
import { sendLinkPosts } from "../services/rich-message-send.ts";
import type { RichMessageData } from "../services/rich-message.ts";
import { responseSlideshowDelay } from "../services/slideshow.ts";
import type { DownloadContext } from "../types/context.ts";
import type { StashAccount } from "./auth.ts";
import type { ShareRequest } from "./selection.ts";

type Context = Pick<
	DownloadContext,
	"chat" | "guestMessage" | "objects" | "i18n" | "api" | "db" | "telemetry"
> &
	Partial<Pick<DownloadContext, "from">>;
type Selected = { url: string; data: RichMessageData<string> };

export class UnconfirmedDelivery extends Error {}

function groupSelection(posts: Selected[]) {
	const embedded = new Set<string>();
	const byId = new Map(posts.map((post) => [post.url.split("/").at(-1), post]));
	for (const { data } of posts) {
		for (
			let quote = data.metadata?.quotedPost;
			quote;
			quote = quote.quotedPost
		) {
			if (quote.postId) embedded.add(quote.postId);
		}
	}
	const grouped = new Set<Selected>();
	for (const post of posts) {
		const meta = post.data.metadata;
		const root = meta?.replyToId && byId.get(meta.replyToId);
		// Native comment blocks accept one attachment. Keep larger replies
		// intact as their own link section in the same Telegram message.
		if (
			!meta ||
			!root ||
			root === post ||
			!root.data.metadata ||
			root.data.metadata.isComment ||
			embedded.has(meta.replyToId ?? "") ||
			meta.quotedPost ||
			post.data.media.length > 1 ||
			embedded.has(meta.postId ?? "")
		)
			continue;
		const comments = [
			...(root.data.metadata.comments ?? []),
			{ ...meta, parentPost: undefined, mediaCount: post.data.media.length },
		];
		if (commentSections(comments, (c) => c).flat().length !== comments.length)
			continue;
		root.data.metadata = { ...root.data.metadata, comments };
		root.data.media.push(...post.data.media);
		grouped.add(post);
	}
	return posts.filter(
		(post) =>
			!grouped.has(post) && !embedded.has(post.url.split("/").at(-1) ?? ""),
	);
}

export async function sendSelection(
	ctx: Context,
	account: StashAccount,
	request: ShareRequest,
) {
	for (const useCache of [true, false]) {
		const posts: Selected[] = [];
		const cached: string[] = [];
		let browserAttachments = false;
		for (const post of request.posts) {
			const resolved = await resolveLinkMedia(
				ctx,
				post.url,
				useCache,
				useCache ? post.media : undefined,
				post.hasVideo,
			);
			if (!resolved) throw new Error("Could not resolve the selected X post");
			if (resolved.cached) cached.push(post.url);
			browserAttachments ||= resolved.media.some((item) =>
				item.media.startsWith("https://"),
			);
			posts.push({
				url: post.url,
				data: {
					sourceType: "twitter",
					baseHtml: "",
					captionEnabled: responseCaptionEnabled(ctx, "twitter"),
					metadata: resolved.metadata,
					media: [...resolved.media],
				},
			});
		}
		const roots = groupSelection(posts);
		for (const { url, data } of roots) {
			const attribution = {
				sourceType: "twitter" as const,
				url,
				userId: account.id,
				userName: account.name,
			};
			const first = data.media[0]?.kind;
			const kind = attributionMediaKind(
				"twitter",
				data.media.length > 1 ? "images" : (first ?? null),
				first,
				data.metadata,
			);
			const credit = (meta?: PostCaptionMeta | null) =>
				buildDownloadResponseBaseText(ctx, attribution, kind, undefined, meta);
			data.baseHtml = credit(data.metadata);
			data.baseHtmlWithoutComments = credit({ ...data.metadata, comments: [] });
		}
		const notice = await reserveDeveloperNotice({
			...ctx,
			from: ctx.from,
		});
		try {
			await sendLinkPosts(
				roots.map((post) => post.data),
				(message) =>
					ctx.api.sendRichMessage(
						request.chatId,
						notice ? notice.appendTo(message) : message,
					),
				roots.some(({ data }) => Boolean(data.metadata?.comments?.length)),
			);
			await notice?.commit();
			return;
		} catch (error) {
			await notice?.rollback();
			if (
				error instanceof HttpError ||
				(error instanceof GrammyError && error.error_code >= 500)
			)
				throw new UnconfirmedDelivery("Telegram delivery is unconfirmed", {
					cause: error,
				});
			const failure = classifyMediaSendFailure(error);
			const badFile = cached.length > 0 && isCachedMediaInvalid(error);
			const badUrl =
				browserAttachments &&
				failure.code === "400" &&
				/failed to get HTTP URL content|wrong (?:file identifier|type of the web page content)|WEBPAGE_CURL_FAILED|IMAGE_PROCESS_FAILED/i.test(
					String(error),
				);
			if (!useCache || (!badFile && !badUrl)) throw error;
			for (const url of cached)
				deleteCachedMedia(
					url,
					responseSlideshowDelay(ctx),
					responseLanguages(ctx),
				);
		}
	}
}
