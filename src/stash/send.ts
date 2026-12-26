import { GrammyError, HttpError } from "grammy";
import { mapConcurrent } from "../helpers/concurrency.ts";
import { escapeHtml } from "../helpers/html.ts";
import { hydrateAuthorAvatars } from "../services/avatar-emoji.ts";
import { responseCacheQuery } from "../services/cache-media.ts";
import type { PostCaptionMeta } from "../services/caption.ts";
import {
	attributionMediaKind,
	buildDownloadResponseBaseText,
	responseCaptionEnabled,
} from "../services/download-response.ts";
import {
	classifyMediaSendFailure,
	isCachedMediaInvalid,
} from "../services/failure.ts";
import { resolveDirectLinkMedia } from "../services/link-media.ts";
import {
	type MediaCacheScope,
	deleteCachedMedia,
	getCachedMediaFromRichMessage,
	setCachedMedia,
} from "../services/media-file-cache.ts";
import { sendLinkPosts } from "../services/rich-message-send.ts";
import {
	type RichMediaItem,
	type RichMessageData,
	twitterMediaCount,
} from "../services/rich-message.ts";
import { isMicroblogSource } from "../services/sources.ts";
import type { DownloadContext } from "../types/context.ts";
import type { StashAccount } from "./auth.ts";
import {
	type ShareRequest,
	type StashedComment,
	stashSourceType,
} from "./selection.ts";

type Context = Pick<
	DownloadContext,
	"chat" | "guestMessage" | "objects" | "i18n" | "api" | "db" | "telemetry"
> &
	Partial<Pick<DownloadContext, "from" | "me">>;
type Selected = {
	url: string;
	data: RichMessageData;
	cacheScope?: MediaCacheScope;
};
type PostNode = {
	meta: PostCaptionMeta;
	ownMedia: RichMediaItem[];
	linkPreviews: RichMediaItem[];
	parentPost?: PostNode;
	quotedPost?: PostNode;
	comments: PostNode[];
};

const MAX_COMMENT_DEPTH = 4;
const RESOLVE_CONCURRENCY = 4;

export class UnconfirmedDelivery extends Error {}

function unpackTree(
	meta: PostCaptionMeta,
	items: RichMediaItem[],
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
	media: RichMediaItem[],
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
	media: RichMediaItem[];
} {
	const media: RichMediaItem[] = [];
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

type TreeEntry = {
	id?: string;
	post: Selected;
	source?: PostNode;
	own?: PostNode;
	parent?: TreeEntry;
	children: TreeEntry[];
	embeddedQuote?: TreeEntry;
	absorbed: boolean;
};

function findSelectedAncestor(
	roots: (PostNode | string | undefined)[],
	selfId: string | undefined,
	byId: Map<string, TreeEntry>,
): TreeEntry | undefined {
	const queue = [...roots];
	const seen = new Set<string>();
	if (selfId) seen.add(selfId);
	for (let i = 0; i < queue.length; i++) {
		const item = queue[i];
		if (!item) continue;
		const id = typeof item === "string" ? item : item.meta.postId;
		if (id) {
			if (seen.has(id)) continue;
			seen.add(id);
			const match = byId.get(id);
			if (match) return match;
		}
		if (typeof item !== "string") {
			if (item.meta.replyToId) queue.push(item.meta.replyToId);
			if (item.parentPost) queue.push(item.parentPost);
			if (item.quotedPost) queue.push(item.quotedPost);
		}
	}
	return undefined;
}

function ownCopy(entry: TreeEntry): PostNode {
	const own = entry.own!;
	return {
		meta: { ...own.meta },
		ownMedia: [...own.ownMedia],
		linkPreviews: [...own.linkPreviews],
		quotedPost: entry.embeddedQuote ? ownCopy(entry.embeddedQuote) : undefined,
		comments: [],
	};
}

function flattenChain(
	entry: TreeEntry,
	inBranch: boolean,
	depth: number,
): PostNode[] {
	const result = ownCopy(entry);
	if (!entry.children.length) return [result];
	if (entry.children.length === 1 && !inBranch) {
		return [result, ...flattenChain(entry.children[0], false, depth)];
	}
	if (depth >= MAX_COMMENT_DEPTH) {
		return [
			result,
			...entry.children.flatMap((child) => flattenChain(child, false, depth)),
		];
	}
	const childInBranch = entry.children.length > 1;
	for (const child of entry.children) {
		result.comments.push(...flattenChain(child, childInBranch, depth + 1));
	}
	return [result];
}

function hasParentPost(meta: PostCaptionMeta | null | undefined): boolean {
	return Boolean(
		meta &&
			(meta.parentPost ||
				hasParentPost(meta.quotedPost) ||
				meta.comments?.some(hasParentPost)),
	);
}

function stripParentPosts(node: PostNode): PostNode {
	return {
		...node,
		parentPost: undefined,
		quotedPost: node.quotedPost ? stripParentPosts(node.quotedPost) : undefined,
		comments: node.comments.map(stripParentPosts),
	};
}

function groupSelection(posts: Selected[]): Selected[] {
	if (posts.length <= 1) {
		return posts.map((post) => {
			if (
				!isMicroblogSource(post.data.sourceType) ||
				!post.data.metadata ||
				!hasParentPost(post.data.metadata)
			) {
				return post;
			}
			const packed = packNode(
				stripParentPosts(unpackPost(post.data.metadata, post.data.media)),
			);
			return {
				...post,
				data: {
					...post.data,
					metadata: packed.metadata,
					media: packed.media,
				},
			};
		});
	}
	const entries: TreeEntry[] = posts.map((post) => {
		const isMicroblog = isMicroblogSource(post.data.sourceType);
		const source =
			isMicroblog && post.data.metadata
				? unpackPost(post.data.metadata, post.data.media)
				: undefined;
		const own: PostNode | undefined = source
			? {
					meta: { ...source.meta },
					ownMedia: [...source.ownMedia],
					linkPreviews: [...source.linkPreviews],
					comments: [],
				}
			: undefined;
		return {
			id: isMicroblog
				? (post.data.metadata?.postId ?? post.url.split("/").at(-1))
				: undefined,
			post,
			source,
			own,
			children: [],
			absorbed: false,
		};
	});
	const byId = new Map<string, TreeEntry>();
	for (const entry of entries) {
		if (entry.id && entry.own) byId.set(entry.id, entry);
	}

	for (const entry of entries) {
		const queue = [entry.source?.parentPost, entry.source?.quotedPost];
		for (let i = 0; i < queue.length; i++) {
			const node = queue[i];
			if (!node) continue;
			const match = node.meta.postId ? byId.get(node.meta.postId) : undefined;
			if (match?.own) {
				if (node.ownMedia.length > match.own.ownMedia.length)
					match.own.ownMedia = [...node.ownMedia];
				if (node.linkPreviews.length > match.own.linkPreviews.length)
					match.own.linkPreviews = [...node.linkPreviews];
			}
			if (node.parentPost) queue.push(node.parentPost);
			if (node.quotedPost) queue.push(node.quotedPost);
		}
	}

	const dualQuoteCandidates: { entry: TreeEntry; quote: TreeEntry }[] = [];
	const hasCycle = (child: TreeEntry, parent: TreeEntry) => {
		for (let cur: TreeEntry | undefined = parent; cur; cur = cur.parent) {
			if (cur === child) return true;
		}
		return false;
	};

	for (const entry of entries) {
		if (!entry.source || !entry.own) continue;
		const replyTarget = findSelectedAncestor(
			[entry.source.meta.replyToId, entry.source.parentPost],
			entry.id,
			byId,
		);
		const quoteTarget = findSelectedAncestor(
			[entry.source.quotedPost],
			entry.id,
			byId,
		);
		const target = replyTarget ?? quoteTarget;
		if (target && !hasCycle(entry, target)) {
			entry.parent = target;
			target.children.push(entry);
			if (replyTarget && quoteTarget && replyTarget !== quoteTarget) {
				dualQuoteCandidates.push({ entry, quote: quoteTarget });
			}
		}
	}

	const rootOf = (entry: TreeEntry) => {
		let cur = entry;
		while (cur.parent) cur = cur.parent;
		return cur;
	};
	for (const { entry, quote } of dualQuoteCandidates) {
		if (
			!quote.parent &&
			!quote.children.length &&
			!quote.absorbed &&
			rootOf(quote) !== rootOf(entry)
		) {
			entry.embeddedQuote = quote;
			quote.absorbed = true;
		}
	}

	return entries
		.filter((entry) => !entry.parent && !entry.absorbed)
		.map((entry) => {
			if (!entry.own) return entry.post;
			const root = ownCopy(entry);
			const rootBranches = entry.children.length > 1;
			for (const child of entry.children) {
				root.comments.push(...flattenChain(child, rootBranches, 1));
			}
			const packed = packNode(root);
			return {
				url: entry.post.url,
				data: {
					...entry.post.data,
					expandComments: root.comments.length > 0,
					metadata: packed.metadata,
					media: packed.media,
				},
			};
		});
}

function toCommentCaptionMeta(comment: StashedComment): PostCaptionMeta {
	return {
		text: comment.text,
		...(comment.authorName && { authorName: comment.authorName }),
		...(comment.authorHandle && { authorHandle: comment.authorHandle }),
		...(comment.authorAvatar && { authorAvatar: comment.authorAvatar }),
		...(comment.likeCount !== undefined && { likeCount: comment.likeCount }),
		mediaCount: 0,
	};
}

function attachStashedComments(
	metadata: PostCaptionMeta | null | undefined,
	mediaLength: number,
	stashed: StashedComment[] | undefined,
): PostCaptionMeta | null | undefined {
	if (!stashed?.length) return metadata;
	const existing = metadata?.comments ?? [];
	const attached = stashed.map(toCommentCaptionMeta);
	return {
		...(metadata ?? {}),
		mediaCount: metadata?.mediaCount ?? mediaLength,
		comments: [...existing, ...attached],
	};
}

export async function sendSelection(
	ctx: Context,
	account: StashAccount,
	request: ShareRequest,
) {
	for (const useCache of [true, false]) {
		const customEmoji = ctx.chat?.type !== "channel";
		const resolvedItems = await mapConcurrent(
			request.posts,
			RESOLVE_CONCURRENCY,
			async (post) => {
				const sourceType = stashSourceType(post.url);
				const resolved = await resolveDirectLinkMedia(
					ctx,
					post.url,
					useCache,
					useCache && sourceType === "twitter" ? post.media : undefined,
					post.hasVideo,
				);
				if (!resolved) throw new Error("Could not resolve the selected post");
				return resolved;
			},
		);
		const posts: Selected[] = [];
		const cached: string[] = [];
		let browserAttachments = false;
		for (let index = 0; index < request.posts.length; index++) {
			const post = request.posts[index];
			const resolved = resolvedItems[index];
			const sourceType = stashSourceType(post.url);
			if (resolved.cached) cached.push(post.url);
			browserAttachments ||= resolved.media.some(
				(item) =>
					typeof item.media === "string" && item.media.startsWith("https://"),
			);
			const metadata = attachStashedComments(
				resolved.metadata,
				resolved.media.length,
				post.comments,
			);
			posts.push({
				url: post.url,
				cacheScope: resolved.cacheScope,
				data: {
					sourceType,
					baseHtml: "",
					captionEnabled: responseCaptionEnabled(ctx, sourceType),
					customEmoji,
					...(post.comments?.length ? { expandComments: true } : {}),
					metadata,
					media: [...resolved.media],
				},
			});
		}
		const roots = groupSelection(posts);
		if (roots.length === 1) {
			const { url, data } = roots[0];
			const sourceType = data.sourceType;
			const attribution = {
				sourceType,
				url,
				userId: account.id,
				userName: account.name,
			};
			const first = data.media[0]?.kind;
			const kind = attributionMediaKind(
				sourceType,
				data.media.length > 1 ? "images" : (first ?? null),
				first,
				data.metadata,
			);
			const credit = (meta?: PostCaptionMeta | null) =>
				buildDownloadResponseBaseText(ctx, attribution, kind, meta);
			data.baseHtml = credit(data.metadata);
			data.baseHtmlWithoutComments = credit({ ...data.metadata, comments: [] });
		} else if (roots.length > 1) {
			const userLink = `<a href="tg://user?id=${account.id}">${escapeHtml(account.name)}</a>`;
			const links = roots
				.map(({ url }, index) => `<a href="${escapeHtml(url)}">${index + 1}</a>`)
				.join(", ");
			const noun = roots.every(({ data }) => data.sourceType === "youtube")
				? "shorts"
				: "posts";
			const credit = `${userLink} shared ${roots.length} ${noun} (${links})`;
			const last = roots[roots.length - 1].data;
			last.baseHtml = credit;
			last.baseHtmlWithoutComments = credit;
		}
		const hydrated = await hydrateAuthorAvatars(
			ctx,
			roots.map((post) => post.data),
		);
		try {
			const sentMessage = await sendLinkPosts(
				hydrated,
				(message) => ctx.api.sendRichMessage(request.chatId, message),
				hydrated.some((data) => Boolean(data.metadata?.comments?.length)),
			);
			if (posts.length === 1 && cached.length === 0) {
				const uploaded = getCachedMediaFromRichMessage(sentMessage);
				if (uploaded) {
					setCachedMedia(
						posts[0].url,
						{ ...uploaded, metadata: posts[0].data.metadata ?? undefined },
						posts[0].cacheScope,
					);
				}
			}
			return;
		} catch (error) {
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
				deleteCachedMedia(url, responseCacheQuery(ctx));
		}
	}
}
