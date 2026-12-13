import { GrammyError, InputFile } from "grammy";
import type { InputSticker, Sticker } from "grammy/types";

import { APP_ENV } from "../config/env.ts";
import type { AvatarEmojiRecord, Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { PostCaptionMeta } from "./caption.ts";
import {
	type RichMessageData,
	selectRichMessageComments,
} from "./rich-message.ts";

const MAX_PACKS = 5;
const MAX_STICKERS_PER_PACK = 200;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const MAX_STICKER_PNG_BYTES = 512 * 1024;
const AVATAR_FETCH_TIMEOUT_MS = 4_000;
const HYDRATE_BUDGET_MS = 4_000;
const MAX_NEW_UPLOADS_PER_CALL = 8;
const LAST_USED_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const AVATAR_EMOJI_FALLBACK = "👤";
const CIRCLE_FILTER =
	"scale=100:100:force_original_aspect_ratio=increase:flags=lanczos,crop=100:100,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='clip((48.5-hypot(X-49.5,Y-49.5))*255,0,255)'";

type AvatarApi = Pick<
	Bot["api"],
	"createNewStickerSet" | "addStickerToSet" | "replaceStickerInSet" | "getStickerSet"
>;

export type AvatarBotInfo = {
	username?: string;
	active_usernames?: string[];
};

export type AvatarHydrateContext = {
	api?: AvatarApi;
	db?: Pick<Database, "avatarEmoji">;
	me?: AvatarBotInfo;
};

export type AvatarResolverOptions = {
	ownerId?: number;
	maxPacks?: number;
	maxStickersPerPack?: number;
	fetcher?: typeof fetch;
	renderPng?: (bytes: Uint8Array) => Promise<Uint8Array | null>;
	budgetMs?: number;
	maxNewUploads?: number;
};

type CachedEntry = {
	customEmojiId: string;
	touchedAt: number;
};

const memoryCache = new Map<string, CachedEntry>();
const inFlight = new Map<string, Promise<string | null>>();
let packMutationTail: Promise<void> = Promise.resolve();

export function clearAvatarEmojiMemoryCache() {
	memoryCache.clear();
	inFlight.clear();
}

export function avatarCacheKey(rawUrl: string): string {
	try {
		const url = new URL(rawUrl.trim());
		const host = url.hostname.toLowerCase();
		if (
			host === "pbs.twimg.com" ||
			host === "abs.twimg.com" ||
			host.endsWith(".cdninstagram.com") ||
			host.endsWith(".fbcdn.net")
		) {
			return `${host}${url.pathname}`;
		}
		url.hash = "";
		return url.href;
	} catch {
		return rawUrl.trim();
	}
}

export function avatarPackBotUsername(
	me: AvatarBotInfo | undefined,
): string | null {
	if (!me) return null;
	const botUsername = me.active_usernames?.find((name) =>
		name.toLowerCase().endsWith("bot"),
	);
	return botUsername ?? me.username ?? null;
}

export function avatarPackName(packIndex: number, botUsername: string): string {
	return `ummr_avatars_${packIndex}_by_${botUsername}`;
}

function avatarPackTitle(packIndex: number): string {
	return `MediaView Avatars #${packIndex}`;
}

function isPng(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47
	);
}

export async function renderCircularAvatarPng(
	imageBytes: Uint8Array,
	ffmpegPath = APP_ENV.FFMPEG_PATH,
): Promise<Uint8Array | null> {
	if (imageBytes.length === 0 || imageBytes.length > MAX_AVATAR_BYTES) {
		return null;
	}
	try {
		const proc = Bun.spawn(
			[
				ffmpegPath,
				"-hide_banner",
				"-loglevel",
				"error",
				"-i",
				"pipe:0",
				"-vf",
				CIRCLE_FILTER,
				"-frames:v",
				"1",
				"-f",
				"image2pipe",
				"-vcodec",
				"png",
				"pipe:1",
			],
			{ stdin: imageBytes, stdout: "pipe", stderr: "pipe" },
		);
		const timer = setTimeout(() => {
			proc.kill();
		}, AVATAR_FETCH_TIMEOUT_MS);
		try {
			const [stdout, exitCode] = await Promise.all([
				new Response(proc.stdout).bytes(),
				proc.exited,
			]);
			if (
				exitCode !== 0 ||
				!isPng(stdout) ||
				stdout.length > MAX_STICKER_PNG_BYTES
			) {
				return null;
			}
			return stdout;
		} finally {
			clearTimeout(timer);
		}
	} catch {
		return null;
	}
}

async function fetchAvatarBytes(
	url: string,
	fetcher: typeof fetch,
): Promise<Uint8Array | null> {
	try {
		const response = await fetcher(url, {
			headers: {
				accept: "image/avif,image/webp,image/png,image/jpeg,*/*",
				"user-agent":
					"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
			},
			signal: AbortSignal.timeout(AVATAR_FETCH_TIMEOUT_MS),
		});
		if (!response.ok) {
			await response.body?.cancel();
			return null;
		}
		const contentLength = Number(response.headers.get("content-length"));
		if (contentLength > MAX_AVATAR_BYTES) {
			await response.body?.cancel();
			return null;
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		return bytes.length > 0 && bytes.length <= MAX_AVATAR_BYTES ? bytes : null;
	} catch {
		return null;
	}
}

function isTelegramError(error: unknown, pattern: RegExp): boolean {
	if (error instanceof GrammyError) {
		return pattern.test(error.description);
	}
	if (error instanceof Error) {
		return pattern.test(error.message);
	}
	return false;
}

function enqueuePackMutation<T>(task: () => Promise<T>): Promise<T> {
	const run = packMutationTail.then(task, task);
	packMutationTail = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

function setMemoryCache(key: string, customEmojiId: string, now = Date.now()) {
	memoryCache.delete(key);
	if (memoryCache.size >= MAX_PACKS * MAX_STICKERS_PER_PACK) {
		const oldest = memoryCache.keys().next().value;
		if (oldest) memoryCache.delete(oldest);
	}
	memoryCache.set(key, { customEmojiId, touchedAt: now });
}

function inputStickerFor(pngBytes: Uint8Array): InputSticker {
	return {
		sticker: new InputFile(pngBytes, "avatar.png"),
		format: "static",
		emoji_list: [AVATAR_EMOJI_FALLBACK],
	};
}

function findAddedSticker(
	before: Sticker[],
	after: Sticker[],
	fallbackIndex?: number,
): Sticker | null {
	const beforeIds = new Set(before.map((item) => item.file_unique_id));
	const added = after.find((item) => !beforeIds.has(item.file_unique_id));
	if (added) return added;
	if (fallbackIndex !== undefined && after[fallbackIndex]) {
		return after[fallbackIndex];
	}
	return after.at(-1) ?? null;
}

async function getExistingStickers(
	api: AvatarApi,
	packName: string,
): Promise<Sticker[] | null> {
	try {
		const set = await api.getStickerSet(packName);
		return set.stickers;
	} catch (error) {
		if (isTelegramError(error, /STICKERSET_INVALID/i)) {
			return null;
		}
		throw error;
	}
}

async function uploadToPackPool(
	api: AvatarApi,
	collection: Database["avatarEmoji"],
	ownerId: number,
	botUsername: string,
	cacheKey: string,
	pngBytes: Uint8Array,
	maxPacks: number,
	maxStickersPerPack: number,
): Promise<AvatarEmojiRecord | null> {
	const existingRecord = await collection.findOne({ _id: cacheKey });
	if (existingRecord) {
		return existingRecord;
	}

	for (let packIndex = 1; packIndex <= maxPacks; packIndex++) {
		const packName = avatarPackName(packIndex, botUsername);
		const dbCount = await collection.countDocuments({ packName });
		if (dbCount >= maxStickersPerPack) continue;

		const before = await getExistingStickers(api, packName);
		if (before === null) {
			await api.createNewStickerSet(
				ownerId,
				packName,
				avatarPackTitle(packIndex),
				[inputStickerFor(pngBytes)],
				{ sticker_type: "custom_emoji" },
			);
			const after = (await api.getStickerSet(packName)).stickers;
			const created = after[0];
			if (!created?.custom_emoji_id) return null;
			const record: AvatarEmojiRecord = {
				_id: cacheKey,
				customEmojiId: created.custom_emoji_id,
				stickerFileId: created.file_id,
				packName,
				lastUsedAt: new Date(),
			};
			await collection.replaceOne({ _id: cacheKey }, record, { upsert: true });
			return record;
		}

		if (before.length >= maxStickersPerPack) continue;

		try {
			await api.addStickerToSet(ownerId, packName, inputStickerFor(pngBytes));
		} catch (error) {
			if (isTelegramError(error, /STICKERS_TOO_MUCH/i)) continue;
			throw error;
		}
		const after = (await api.getStickerSet(packName)).stickers;
		const added = findAddedSticker(before, after);
		if (!added?.custom_emoji_id) return null;
		const record: AvatarEmojiRecord = {
			_id: cacheKey,
			customEmojiId: added.custom_emoji_id,
			stickerFileId: added.file_id,
			packName,
			lastUsedAt: new Date(),
		};
		await collection.replaceOne({ _id: cacheKey }, record, { upsert: true });
		return record;
	}

	const packNames = Array.from({ length: maxPacks }, (_, index) =>
		avatarPackName(index + 1, botUsername),
	);
	const evict = await collection.findOne(
		{ packName: { $in: packNames } },
		{ sort: { lastUsedAt: 1 } },
	);
	const targetPack = evict?.packName ?? packNames[0];
	const before = await getExistingStickers(api, targetPack);
	if (!before) return null;

	const oldIndex = evict
		? before.findIndex((item) => item.file_id === evict.stickerFileId)
		: -1;
	const targetSticker =
		oldIndex >= 0 ? before[oldIndex] : (before[0] ?? undefined);
	if (!targetSticker) return null;

	await api.replaceStickerInSet(
		ownerId,
		targetPack,
		targetSticker.file_id,
		inputStickerFor(pngBytes),
	);
	const after = (await api.getStickerSet(targetPack)).stickers;
	const replaced = findAddedSticker(
		before,
		after,
		oldIndex >= 0 ? oldIndex : 0,
	);
	if (!replaced?.custom_emoji_id) return null;

	if (evict) {
		await collection.deleteOne({ _id: evict._id });
		memoryCache.delete(evict._id);
	} else {
		await collection.deleteMany({ stickerFileId: targetSticker.file_id });
	}
	const record: AvatarEmojiRecord = {
		_id: cacheKey,
		customEmojiId: replaced.custom_emoji_id,
		stickerFileId: replaced.file_id,
		packName: targetPack,
		lastUsedAt: new Date(),
	};
	await collection.replaceOne({ _id: cacheKey }, record, { upsert: true });
	return record;
}

function collectAvatarRequests<T>(
	posts: RichMessageData<T>[],
): Array<{ key: string; url: string }> {
	const primary: Array<{ key: string; url: string }> = [];
	const secondary: Array<{ key: string; url: string }> = [];
	const seen = new Set<string>();

	const add = (
		bucket: Array<{ key: string; url: string }>,
		avatarUrl: string | undefined,
	) => {
		if (!avatarUrl) return;
		const key = avatarCacheKey(avatarUrl);
		if (!key || seen.has(key)) return;
		seen.add(key);
		bucket.push({ key, url: avatarUrl });
	};

	const visitTree = (
		meta: PostCaptionMeta,
		bucket: Array<{ key: string; url: string }>,
		includeComments: boolean,
	) => {
		if (meta.parentPost) visitTree(meta.parentPost, bucket, false);
		add(bucket, meta.authorAvatar);
		if (meta.quotedPost) visitTree(meta.quotedPost, bucket, false);
		if (includeComments && meta.comments?.length) {
			for (const child of meta.comments) {
				visitTree(child, secondary, true);
			}
		}
	};

	for (const rawPost of posts) {
		if (
			rawPost.customEmoji === false ||
			(rawPost.sourceType !== "twitter" && rawPost.sourceType !== "threads")
		) {
			continue;
		}
		const post = selectRichMessageComments(rawPost);
		if (!post.metadata) continue;
		if (post.captionEnabled) {
			visitTree(post.metadata, primary, true);
		} else if (post.metadata.comments?.length) {
			for (const child of post.metadata.comments) {
				visitTree(child, secondary, true);
			}
		}
	}

	return [...primary, ...secondary];
}

function applyAvatarEmojiIds(
	meta: PostCaptionMeta,
	resolved: Map<string, string>,
): PostCaptionMeta {
	const avatarEmojiId = meta.authorAvatar
		? resolved.get(avatarCacheKey(meta.authorAvatar))
		: undefined;
	return {
		...meta,
		...(avatarEmojiId && { authorAvatarEmojiId: avatarEmojiId }),
		...(meta.parentPost && {
			parentPost: applyAvatarEmojiIds(meta.parentPost, resolved),
		}),
		...(meta.quotedPost && {
			quotedPost: applyAvatarEmojiIds(meta.quotedPost, resolved),
		}),
		...(meta.comments && {
			comments: meta.comments.map((child) =>
				applyAvatarEmojiIds(child, resolved),
			),
		}),
	};
}

function resolveOwnerId(explicit?: number): number | null {
	const value = explicit ?? (APP_ENV.ADMIN_ID ? Number(APP_ENV.ADMIN_ID) : NaN);
	return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export async function hydrateAuthorAvatars<T>(
	ctx: AvatarHydrateContext,
	posts: RichMessageData<T>[],
	options: AvatarResolverOptions = {},
): Promise<RichMessageData<T>[]> {
	const ownerId = resolveOwnerId(options.ownerId);
	const botUsername = avatarPackBotUsername(ctx.me);
	const api = ctx.api;
	const collection = ctx.db?.avatarEmoji;
	if (!ownerId || !botUsername || !api || !collection) {
		return posts;
	}

	const requests = collectAvatarRequests(posts);
	if (requests.length === 0) {
		return posts;
	}

	const resolved = new Map<string, string>();
	const missingFromMemory: Array<{ key: string; url: string }> = [];
	const now = Date.now();
	const keysToTouch: string[] = [];

	for (const req of requests) {
		const cached = memoryCache.get(req.key);
		if (cached) {
			resolved.set(req.key, cached.customEmojiId);
			if (now - cached.touchedAt > LAST_USED_TOUCH_INTERVAL_MS) {
				cached.touchedAt = now;
				keysToTouch.push(req.key);
			}
		} else {
			missingFromMemory.push(req);
		}
	}

	const toUpload: Array<{ key: string; url: string }> = [];
	if (missingFromMemory.length > 0) {
		try {
			const dbRecords = await collection
				.find({ _id: { $in: missingFromMemory.map((item) => item.key) } })
				.toArray();
			const byKey = new Map(dbRecords.map((record) => [record._id, record]));
			for (const req of missingFromMemory) {
				const record = byKey.get(req.key);
				if (record) {
					resolved.set(req.key, record.customEmojiId);
					setMemoryCache(req.key, record.customEmojiId, now);
					if (now - record.lastUsedAt.getTime() > LAST_USED_TOUCH_INTERVAL_MS) {
						keysToTouch.push(req.key);
					}
				} else {
					toUpload.push(req);
				}
			}
		} catch (error) {
			console.warn("[AvatarEmoji] Failed to query avatar cache", { error });
		}
	}

	if (keysToTouch.length > 0) {
		void collection
			.updateMany(
				{ _id: { $in: keysToTouch } },
				{ $set: { lastUsedAt: new Date(now) } },
			)
			.catch((error) => {
				console.warn("[AvatarEmoji] Failed to touch avatar timestamps", {
					error,
				});
			});
	}

	const maxNewUploads = options.maxNewUploads ?? MAX_NEW_UPLOADS_PER_CALL;
	const budgetMs = options.budgetMs ?? HYDRATE_BUDGET_MS;
	const maxPacks = options.maxPacks ?? MAX_PACKS;
	const maxStickersPerPack = options.maxStickersPerPack ?? MAX_STICKERS_PER_PACK;
	const fetcher = options.fetcher ?? fetch;
	const renderPng = options.renderPng ?? renderCircularAvatarPng;

	const batch = toUpload.slice(0, maxNewUploads);
	if (batch.length > 0) {
		const uploads = batch.map(async ({ key, url }) => {
			let pending = inFlight.get(key);
			if (!pending) {
				pending = (async () => {
					try {
						const raw = await fetchAvatarBytes(url, fetcher);
						if (!raw) return null;
						const png = await renderPng(raw);
						if (!png) return null;
						const record = await enqueuePackMutation(() =>
							uploadToPackPool(
								api,
								collection,
								ownerId,
								botUsername,
								key,
								png,
								maxPacks,
								maxStickersPerPack,
							),
						);
						if (!record) return null;
						setMemoryCache(key, record.customEmojiId);
						return record.customEmojiId;
					} catch (error) {
						console.warn("[AvatarEmoji] Failed to create avatar emoji", {
							key,
							error: error instanceof Error ? error.message : String(error),
						});
						return null;
					} finally {
						inFlight.delete(key);
					}
				})();
				inFlight.set(key, pending);
			}
			const emojiId = await pending;
			if (emojiId) {
				resolved.set(key, emojiId);
			}
		});

		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			Promise.all(uploads),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, budgetMs);
			}),
		]);
		if (timer) clearTimeout(timer);
	}

	if (resolved.size === 0) {
		return posts;
	}

	return posts.map((post) =>
		post.customEmoji !== false &&
		(post.captionEnabled || Boolean(post.metadata?.comments?.length)) &&
		(post.sourceType === "twitter" || post.sourceType === "threads") &&
		post.metadata
			? { ...post, metadata: applyAvatarEmojiIds(post.metadata, resolved) }
			: post,
	);
}
