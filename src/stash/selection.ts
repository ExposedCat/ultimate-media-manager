type SelectedPost = {
	url: string;
	hasVideo: boolean;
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
		const { url, media = [], hasVideo = false } = item;
		const match = typeof url === "string" && postUrl.exec(url);
		if (!match) return null;
		if (
			typeof hasVideo !== "boolean" ||
			!Array.isArray(media) ||
			media.length > 4 ||
			!media.every(validMedia)
		)
			return null;
		if (!selection.has(match[2]))
			selection.set(match[2], {
				url,
				hasVideo:
					hasVideo ||
					media.some(
						(src: string) => !src.startsWith("https://pbs.twimg.com/media/"),
					),
				media,
			});
	}
	return { id, chatId, posts: [...selection.values()] };
}
