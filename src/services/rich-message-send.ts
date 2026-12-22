import type { InputRichMessage } from "grammy/types";
import { classifyMediaSendFailure } from "./failure.ts";
import {
	type RichMessageData,
	buildRichContent,
	buildRichMessage,
	selectRichMessageComments,
} from "./rich-message.ts";
import { supportsComments } from "./sources.ts";

export function sendRichMessageWithFallback<T, R>(
	input: RichMessageData<T>,
	send: (data: RichMessageData<T>) => Promise<R>,
): Promise<R> {
	return sendWithFallback([input], ([data]) => send(data));
}

/** The same Telegram sender handles a pasted link and a selection of links. */
export function sendLinkPosts<R>(
	posts: RichMessageData[],
	send: (message: InputRichMessage) => Promise<R>,
	preserveSelectedComments = false,
) {
	const renderAndSend = (data: RichMessageData[]) => {
		if (data.length === 1) return send(buildRichMessage(data[0]));
		const parts = data.map((post, index) =>
			buildRichContent(post, `post_${index}`),
		);
		const media = parts.flatMap((part) => part.media);
		const html = parts
			.map((part) => part.html)
			.filter(Boolean)
			.reduce(
				(acc, part) =>
					acc
						? `${acc}\n${acc.endsWith("</details>") ? "" : "<hr>\n"}${part}`
						: part,
				"",
			);
		return send({
			html,
			...(media.length > 0 && { media }),
		});
	};
	// Automatic link previews may shed fetched comments after a caption rejection.
	// Explicitly selected replies must all be delivered for a share to succeed.
	return preserveSelectedComments
		? renderAndSend(posts)
		: sendWithFallback(posts, renderAndSend);
}

async function sendWithFallback<T, R>(
	inputs: RichMessageData<T>[],
	send: (data: RichMessageData<T>[]) => Promise<R>,
): Promise<R> {
	const posts = inputs.map((post) => selectRichMessageComments(post));
	const counts = posts.map((post) =>
		supportsComments(post.sourceType)
			? (post.metadata?.comments?.length ?? 0)
			: 0,
	);
	let previous = -1;
	for (const percent of [100, 95, 90, 50, 0]) {
		const limits = counts.map((count) => Math.floor((count * percent) / 100));
		const total = limits.reduce((sum, n) => sum + n, 0);
		if (total === previous) continue;
		previous = total;
		const data = posts.map((post, i) =>
			selectRichMessageComments(post, limits[i]),
		);
		try {
			return await send(data);
		} catch (error) {
			// A timeout or server error can arrive after successful delivery.
			const failure = classifyMediaSendFailure(error);
			if (failure.code !== "400" || failure.reason !== "captionInvalid")
				throw error;
			if (total > 0) continue;
			if (!data.some((post) => post.captionEnabled)) throw error;
			return await send(
				data.map((post) => ({ ...post, captionEnabled: false })),
			);
		}
	}
	throw new Error("No rich-message send attempt was made");
}
