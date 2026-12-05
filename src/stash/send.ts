import { GrammyError, HttpError } from "grammy";
import { escapeHtml } from "../helpers/html.ts";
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
import {
	type RichMediaItem,
	type RichMessageData,
	commentSectionInfo,
	twitterMediaCount,
} from "../services/rich-message.ts";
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
type PostNode = {
	meta: PostCaptionMeta;
	ownMedia: RichMediaItem<string>[];
	linkPreviews: RichMediaItem<string>[];
	parentPost?: PostNode;
	quotedPost?: PostNode;
	comments: PostNode[];
};

const MAX_COMMENT_DEPTH = 4;

export class UnconfirmedDelivery extends Error {}

function definedFields(meta: PostCaptionMeta): PostCaptionMeta {
	const result: PostCaptionMeta = {};
	for (const [key, value] of Object.entries(meta)) {
		if (value !== undefined)
			(result as Record<string, unknown>)[key] = value;
	}
	return result;
}

function cloneNode(node: PostNode): PostNode {
	return {
		meta: { ...node.meta },
		ownMedia: [...node.ownMedia],
		linkPreviews: [...node.linkPreviews],
		parentPost: node.parentPost ? cloneNode(node.parentPost) : undefined,
		quotedPost: node.quotedPost ? cloneNode(node.quotedPost) : undefined,
		comments: node.comments.map(cloneNode),
	};
}

function mergeNode(base: PostNode, rich: PostNode): PostNode {
	const ownMedia =
		rich.ownMedia.length > base.ownMedia.length
			? [...rich.ownMedia]
			: [...base.ownMedia];
	const linkPreviews =
		rich.linkPreviews.length > base.linkPreviews.length
			? [...rich.linkPreviews]
			: [...base.linkPreviews];
	const mergeChild = (a?: PostNode, b?: PostNode): PostNode | undefined => {
		if (a && b && a.meta.postId && a.meta.postId === b.meta.postId)
			return mergeNode(a, b);
		return b ? cloneNode(b) : a ? cloneNode(a) : undefined;
	};
	return {
		meta: { ...base.meta, ...definedFields(rich.meta) },
		ownMedia,
		linkPreviews,
		parentPost: mergeChild(base.parentPost, rich.parentPost),
		quotedPost: mergeChild(base.quotedPost, rich.quotedPost),
		comments: rich.comments.length
			? rich.comments.map(cloneNode)
			: base.comments.map(cloneNode),
	};
}

function unpackTree(
	meta: PostCaptionMeta,
	items: RichMediaItem<string>[],
	start: number,
	includeComments: boolean,
	overrideOwnTotal?: number,
): { node: PostNode; next: number } {
	let next = start;
	let parentPost: PostNode | undefined;
	if (meta.parentPost) {
		const unpacked = unpackTree(meta.parentPost, items, next, false);
		parentPost = unpacked.node;
		next = unpacked.next;
	}
	const ownTotal = overrideOwnTotal ?? meta.mediaCount ?? 0;
	const previewCount = Math.min(ownTotal, meta.linkPreviewCount ?? 0);
	const attachCount = ownTotal - previewCount;
	const ownMedia = items.slice(next, next + attachCount);
	next += attachCount;
	let quotedPost: PostNode | undefined;
	if (meta.quotedPost) {
		const unpacked = unpackTree(meta.quotedPost, items, next, false);
		quotedPost = unpacked.node;
		next = unpacked.next;
	}
	const linkPreviews = items.slice(next, next + previewCount);
	next += previewCount;
	const comments: PostNode[] = [];
	if (includeComments && meta.comments?.length) {
		for (const child of meta.comments) {
			const unpacked = unpackTree(child, items, next, true);
			comments.push(unpacked.node);
			next = unpacked.next;
		}
	}
	const {
		parentPost: _p,
		quotedPost: _q,
		comments: _c,
		...rest
	} = meta;
	return {
		node: {
			meta: rest,
			ownMedia,
			linkPreviews,
			parentPost,
			quotedPost,
			comments,
		},
		next,
	};
}

function unpackPost(
	meta: PostCaptionMeta,
	media: RichMediaItem<string>[],
): PostNode {
	const commentCount = (meta.comments ?? []).reduce(
		(sum, child) => sum + twitterMediaCount(child, true),
		0,
	);
	const rootMediaCount = Math.max(0, media.length - commentCount);
	const assigned =
		meta.mediaCount === undefined
			? rootMediaCount
			: twitterMediaCount(meta, false);
	const rootOwnTotal =
		(meta.mediaCount ?? rootMediaCount) +
		Math.max(0, rootMediaCount - assigned);
	const { node } = unpackTree(
		meta,
		media.slice(0, rootMediaCount),
		0,
		false,
		rootOwnTotal,
	);
	let offset = rootMediaCount;
	for (const child of meta.comments ?? []) {
		const unpacked = unpackTree(child, media, offset, true);
		node.comments.push(unpacked.node);
		offset = unpacked.next;
	}
	return node;
}

function packNode(node: PostNode): {
	metadata: PostCaptionMeta;
	media: RichMediaItem<string>[];
} {
	const media: RichMediaItem<string>[] = [];
	let parentPost: PostCaptionMeta | undefined;
	if (node.parentPost) {
		const packed = packNode(node.parentPost);
		parentPost = packed.metadata;
		media.push(...packed.media);
	}
	media.push(...node.ownMedia);
	let quotedPost: PostCaptionMeta | undefined;
	if (node.quotedPost) {
		const packed = packNode(node.quotedPost);
		quotedPost = packed.metadata;
		media.push(...packed.media);
	}
	media.push(...node.linkPreviews);
	let comments: PostCaptionMeta[] | undefined;
	if (node.comments.length) {
		comments = [];
		for (const child of node.comments) {
			const packed = packNode(child);
			comments.push(packed.metadata);
			media.push(...packed.media);
		}
	}
	const {
		linkPreviewCount: _lp,
		parentPost: _p,
		quotedPost: _q,
		comments: _c,
		...base
	} = node.meta;
	const metadata: PostCaptionMeta = {
		...base,
		mediaCount: node.ownMedia.length + node.linkPreviews.length,
		...(node.linkPreviews.length > 0 && {
			linkPreviewCount: node.linkPreviews.length,
		}),
		...(parentPost && { parentPost }),
		...(quotedPost && { quotedPost }),
		...(comments && { comments }),
	};
	return { metadata, media };
}

function subtreeDepth(node: PostNode): number {
	return node.comments.length
		? 1 + Math.max(...node.comments.map(subtreeDepth))
		: 0;
}

function groupSelection(posts: Selected[]): Selected[] {
	if (posts.length <= 1) return posts;
	type Entry = { id?: string; post: Selected; node?: PostNode };
	const entries: Entry[] = posts.map((post) => ({
		id: post.data.metadata?.postId ?? post.url.split("/").at(-1),
		post,
		node: post.data.metadata
			? unpackPost(post.data.metadata, post.data.media)
			: undefined,
	}));
	const byId = new Map<string, Entry>();
	for (const entry of entries) {
		if (entry.id && entry.node) byId.set(entry.id, entry);
	}

	const absorbed = new Set<string>();
	const enrich = (
		node: PostNode,
		embedded: boolean,
		ancestors: Set<string>,
	): PostNode => {
		let current = node;
		const id = current.meta.postId;
		if (embedded && id && !ancestors.has(id)) {
			const match = byId.get(id);
			if (match?.node) {
				current = mergeNode(current, match.node);
				absorbed.add(id);
			}
		}
		const nextAncestors = new Set(ancestors);
		if (id) nextAncestors.add(id);

		if (current.quotedPost) {
			current = {
				...current,
				quotedPost: enrich(current.quotedPost, true, nextAncestors),
			};
		}

		const parentId = current.parentPost?.meta.postId ?? current.meta.replyToId;
		if (embedded) {
			let parent = current.parentPost;
			if (!parent && parentId && !nextAncestors.has(parentId)) {
				const match = byId.get(parentId);
				if (match?.node) {
					parent = cloneNode(match.node);
					absorbed.add(parentId);
				}
			}
			if (parent) {
				current = {
					...current,
					parentPost: enrich(parent, true, nextAncestors),
				};
			}
		} else if (current.parentPost && (!parentId || !byId.has(parentId))) {
			current = {
				...current,
				parentPost: enrich(current.parentPost, true, nextAncestors),
			};
		}
		return current;
	};

	for (const entry of entries) {
		if (entry.node)
			entry.node = enrich(
				entry.node,
				false,
				new Set(entry.id ? [entry.id] : []),
			);
	}

	const grouped = new Set<Entry>();
	const parentOf = new Map<Entry, Entry>();
	for (const entry of entries) {
		const node = entry.node;
		if (!node || (entry.id && absorbed.has(entry.id))) continue;
		const parentId = node.meta.replyToId;
		const parent = parentId ? byId.get(parentId) : undefined;
		if (
			!parent?.node ||
			parent === entry ||
			(parent.id && absorbed.has(parent.id))
		)
			continue;

		let root = parent;
		let depth = 1;
		let cycle = false;
		for (
			let cursor = parentOf.get(root);
			cursor;
			cursor = parentOf.get(cursor)
		) {
			if (cursor === entry) {
				cycle = true;
				break;
			}
			root = cursor;
			depth++;
		}
		if (cycle || depth + subtreeDepth(node) > MAX_COMMENT_DEPTH || !root.node)
			continue;

		const savedParent = node.parentPost;
		node.parentPost = undefined;
		parent.node.comments.push(node);
		const fits =
			commentSections(root.node.comments, (c) =>
				commentSectionInfo(packNode(c).metadata, "twitter"),
			).flat().length === root.node.comments.length;
		if (!fits) {
			parent.node.comments.pop();
			node.parentPost = savedParent;
			continue;
		}
		parentOf.set(entry, parent);
		grouped.add(entry);
	}

	return entries
		.filter(
			(entry) =>
				!grouped.has(entry) && (!entry.id || !absorbed.has(entry.id)),
		)
		.map((entry) => {
			if (!entry.node) return entry.post;
			const packed = packNode(entry.node);
			return {
				url: entry.post.url,
				data: {
					...entry.post.data,
					metadata: packed.metadata,
					media: packed.media,
				},
			};
		});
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
		if (roots.length === 1) {
			const { url, data } = roots[0];
			const attribution = {
				sourceType: "twitter" as const,
				url,
				userId: account.id,
				userName: account.name,
			};
			const parentMedia = data.metadata?.parentPost
				? twitterMediaCount(data.metadata.parentPost)
				: 0;
			const first = data.media[parentMedia]?.kind;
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
		} else if (roots.length > 1) {
			const userLink = `<a href="tg://user?id=${account.id}">${escapeHtml(account.name)}</a>`;
			const links = roots
				.map(({ url }, index) => `<a href="${escapeHtml(url)}">${index + 1}</a>`)
				.join(", ");
			const credit = `${userLink} shared ${roots.length} posts (${links})`;
			const last = roots[roots.length - 1].data;
			last.baseHtml = credit;
			last.baseHtmlWithoutComments = credit;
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
