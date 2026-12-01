import type { InputRichMessageWithoutUpload } from "grammy/types";
import { escapeHtml } from "../helpers/html.ts";
import { truncateText } from "../helpers/text.ts";
import type { StashAccount } from "./auth.ts";

type SelectedPost = {
	url: string;
	author: string;
	text: string;
	quote: boolean;
	media: string[];
};

export type ShareRequest = {
	id: string;
	chatId: number;
	posts: SelectedPost[];
};

export const shareId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const postUrl = /^https:\/\/x\.com\/(\w{1,15}|i\/web)\/status\/(\d{1,20})$/;

function validMedia(src: unknown): src is string {
	if (typeof src !== "string" || src.length > 2048 || /[\s\\#]/.test(src))
		return false;
	try {
		const url = new URL(src);
		if (url.protocol !== "https:" || url.username || url.password) return false;
		return (
			(url.host === "pbs.twimg.com" &&
				/^\/(media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(
					url.pathname,
				)) ||
			(url.host === "video.twimg.com" && url.pathname.endsWith(".mp4"))
		);
	} catch {
		return false;
	}
}

export function parseShare(value: unknown): ShareRequest | null {
	if (!value || typeof value !== "object") return null;
	const { id, chatId, posts, urls } = value as Record<string, unknown>;
	// Installed copies of the previous extension provide only permalinks.
	const items =
		posts === undefined && Array.isArray(urls)
			? urls.map((url) => ({ url }))
			: posts;
	if (
		typeof id !== "string" ||
		!shareId.test(id) ||
		typeof chatId !== "number" ||
		!Number.isSafeInteger(chatId) ||
		!chatId ||
		!Array.isArray(items) ||
		!items.length ||
		items.length > 20
	)
		return null;
	const selection = new Map<string, SelectedPost>();
	for (const item of items) {
		if (!item || typeof item !== "object") return null;
		const { url, text = "", quote = false, media = [] } = item;
		const match = typeof url === "string" && postUrl.exec(url);
		if (!match) return null;
		const author =
			item.author || (match[1] === "i/web" ? "X post" : `@${match[1]}`);
		if (
			typeof author !== "string" ||
			author.length > 160 ||
			typeof text !== "string" ||
			text.length > 30_000 ||
			typeof quote !== "boolean" ||
			!Array.isArray(media) ||
			media.length > 4 ||
			!media.every(validMedia)
		)
			return null;
		if (!selection.has(match[2]))
			selection.set(match[2], { url, author, text, quote, media });
	}
	return { id, chatId, posts: [...selection.values()] };
}

export function selectionMessage(
	posts: SelectedPost[],
	account: StashAccount,
): InputRichMessageWithoutUpload {
	// Leave room for every selected source even when several long posts are stashed.
	const total = posts.reduce((sum, post) => sum + post.text.length, 0);
	const scale = total > 30_000 ? 30_000 / total : 1;
	const blocks = posts.map((post) => {
		const title = `<a href="${post.url}"><b>${escapeHtml(post.author)}</b></a>`;
		const text = escapeHtml(
			truncateText(post.text, Math.ceil(post.text.length * scale)),
		).replace(/\r\n|\r|\n/g, "<br>");
		const parts = [`<p>${title}${text ? `<br>${text}` : ""}</p>`];
		for (const src of post.media) {
			const tag = new URL(src).hostname === "video.twimg.com" ? "video" : "img";
			parts.push(`<${tag} src="${escapeHtml(src)}"/>`);
		}
		const body = parts.join("\n");
		return post.quote ? `<blockquote>${body}</blockquote>` : body;
	});
	const credit = `<p>Shared by <a href="tg://user?id=${account.id}">${escapeHtml(account.name)}</a></p>`;
	return { html: [...blocks, credit].join("\n<hr>\n") };
}
