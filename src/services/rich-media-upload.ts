import { InputFile } from "grammy";

import type { DownloadedMedia } from "./download-media.ts";
import type { RichMediaItem } from "./rich-message.ts";
import {
	type CompressVideoOptions,
	type CompressedVideo,
	compressVideoToFit,
} from "./video-compress.ts";

export const TELEGRAM_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export type PrepareRichMediaOptions = {
	maxBytes?: number;
	compressVideo?: (
		bytes: Uint8Array,
		options: CompressVideoOptions,
	) => Promise<CompressedVideo | null>;
};

function requestEntityTooLargeError() {
	return Object.assign(new Error("Request Entity Too Large"), {
		error_code: 413,
		description: "Request Entity Too Large",
	});
}

export async function prepareDownloadedRichMedia(
	media: DownloadedMedia,
	options: PrepareRichMediaOptions = {},
): Promise<RichMediaItem[]> {
	const maxBytes = options.maxBytes ?? TELEGRAM_MAX_UPLOAD_BYTES;
	const compressVideo = options.compressVideo ?? compressVideoToFit;

	if (media.kind === "images") {
		const items: RichMediaItem[] = [];
		for (const item of media.files) {
			items.push(
				await prepareSizedItem(
					item.kind,
					item.file,
					item.media.data,
					item.media.filename,
					item.media,
					maxBytes,
					compressVideo,
				),
			);
		}
		return items;
	}

	return [
		await prepareSizedItem(
			media.kind,
			media.file,
			media.bytes,
			media.filename,
			media,
			maxBytes,
			compressVideo,
		),
	];
}

async function prepareSizedItem(
	kind: "image" | "video" | "audio",
	file: InputFile,
	bytes: Uint8Array | undefined,
	filename: string | undefined,
	video: {
		duration?: number;
		height?: number;
		thumbnail?: Uint8Array;
		width?: number;
	},
	maxBytes: number,
	compressVideo: NonNullable<PrepareRichMediaOptions["compressVideo"]>,
): Promise<RichMediaItem> {
	if (!bytes || bytes.length <= maxBytes) {
		return prepareItem(kind, file, video);
	}

	if (kind === "video") {
		const compressed = await compressVideo(bytes, {
			maxBytes,
			duration: video.duration,
			width: video.width,
			height: video.height,
		});
		if (compressed && compressed.data.length <= maxBytes) {
			const compressedName = filename
				? /\.mp4$/i.test(filename)
					? filename
					: `${filename.replace(/\.[^.]+$/, "")}.mp4`
				: "video.mp4";
			return prepareItem("video", new InputFile(compressed.data, compressedName), {
				...video,
				duration: compressed.duration,
				height: compressed.height,
				width: compressed.width,
			});
		}
	}

	throw requestEntityTooLargeError();
}

function prepareItem(
	kind: "image" | "video" | "audio",
	file: InputFile,
	video: {
		duration?: number;
		height?: number;
		thumbnail?: Uint8Array;
		width?: number;
	},
): RichMediaItem {
	if (kind !== "video") return { kind, media: file };
	return {
		kind,
		media: file,
		...(video.duration !== undefined && { duration: video.duration }),
		...(video.height !== undefined && { height: video.height }),
		...(video.thumbnail && {
			thumbnail: new InputFile(video.thumbnail, "thumbnail.jpg"),
		}),
		...(video.width !== undefined && { width: video.width }),
	};
}
