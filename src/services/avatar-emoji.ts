import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrammyError, InputFile } from "grammy";
import type { InputSticker, Sticker } from "grammy/types";

import { APP_ENV } from "../config/env.ts";
import { LruCache } from "../helpers/lru.ts";
import type { AvatarEmojiRecord, Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { PostCaptionMeta } from "./caption.ts";
import {
	type RichMessageData,
	selectRichMessageComments,
} from "./rich-message.ts";
import { isMicroblogSource } from "./sources.ts";

const MAX_PACKS = 5;
const MAX_STICKERS_PER_PACK = 200;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const MAX_STICKER_PNG_BYTES = 512 * 1024;
const AVATAR_FETCH_TIMEOUT_MS = 4_000;
const HYDRATE_BUDGET_MS = 4_000;
const MAX_NEW_UPLOADS_PER_CALL = 8;
const LAST_USED_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const AVATAR_EMOJI_FALLBACK = "👤";
const AVATAR_SIZE = 100;
const AVATAR_MASK_PATH = join(tmpdir(), "umm-avatar-mask-100x100.gray");
const AVATAR_ALPHA_FILTER =
	"[0:v]scale=100:100:force_original_aspect_ratio=increase:flags=lanczos,crop=100:100,format=rgb24[rgb];[rgb][1:v]alphamerge";

const AVATAR_MASK_BYTES = (() => {
	const bytes = new Uint8Array(AVATAR_SIZE * AVATAR_SIZE);
	for (let y = 0; y < AVATAR_SIZE; y++) {
		for (let x = 0; x < AVATAR_SIZE; x++) {
			const alpha = (48.5 - Math.hypot(x - 49.5, y - 49.5)) * 255;
			bytes[y * AVATAR_SIZE + x] = Math.round(
				Math.min(255, Math.max(0, alpha)),
			);
		}
	}
	return bytes;
})();

function ensureAvatarMaskPath(): string {
	if (!existsSync(AVATAR_MASK_PATH)) {
		writeFileSync(AVATAR_MASK_PATH, AVATAR_MASK_BYTES);
	}
	return AVATAR_MASK_PATH;
}

type AvatarApi = Pick<
	Bot["api"],
	| "createNewStickerSet"
	| "addStickerToSet"
	| "replaceStickerInSet"
	| "getStickerSet"
>;

type AvatarBotInfo = {
	username?: string;
	active_usernames?: string[];
};

type AvatarHydrateContext = {
	api?: AvatarApi;
	db?: Database;
	me?: AvatarBotInfo;
};

type AvatarResolverOptions = {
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

type AvatarEmojiRow = {
	id: string;
	custom_emoji_id: string;
	sticker_file_id: string;
	pack_name: string;
	last_used_at: number;
};

const memoryCache = new LruCache<string, CachedEntry>(
	MAX_PACKS * MAX_STICKERS_PER_PACK,
);
const inFlight = new Map<string, Promise<string | null>>();
let packStickerCache = new WeakMap<Database, Map<string, Sticker[] | null>>();
let packMutationTail: Promise<void> = Promise.resolve();

export function clearAvatarEmojiMemoryCache() {
	memoryCache.clear();
	inFlight.clear();
	packStickerCache = new WeakMap();
}

function getPackCache(db: Database): Map<string, Sticker[] | null> {
	let cache = packStickerCache.get(db);
	if (!cache) {
		cache = new Map();
		packStickerCache.set(db, cache);
	}
	return cache;
}

function rowToRecord(row: AvatarEmojiRow): AvatarEmojiRecord {
	return {
		_id: row.id,
		customEmojiId: row.custom_emoji_id,
		stickerFileId: row.sticker_file_id,
		packName: row.pack_name,
		lastUsedAt: new Date(row.last_used_at),
	};
}

function avatarCacheKey(rawUrl: string): string {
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

function avatarPackBotUsername(
	me: AvatarBotInfo | undefined,
): string | null {
	return me?.username ?? me?.active_usernames?.[0] ?? null;
}

function avatarPackName(packIndex: number, botUsername: string): string {
	return `ummr_avatars_${packIndex}_by_${botUsername.toLowerCase()}`;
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
		const maskPath = ensureAvatarMaskPath();
		const proc = Bun.spawn(
			[
				ffmpegPath,
				"-hide_banner",
				"-loglevel",
				"error",
				"-i",
				"pipe:0",
				"-f",
				"rawvideo",
				"-pix_fmt",
				"gray",
				"-s",
				`${AVATAR_SIZE}x${AVATAR_SIZE}`,
				"-i",
				maskPath,
				"-filter_complex",
				AVATAR_ALPHA_FILTER,
				"-frames:v",
				"1",
				"-f",
				"image2pipe",
				"-vcodec",
				"png",
				"pipe:1",
			],
			{ stdin: imageBytes, stdout: "pipe", stderr: "ignore" },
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
	replacedIndex?: number,
): Sticker | null {
	const beforeEmojiIds = new Set(
		before
			.map((item) => item.custom_emoji_id)
			.filter((id): id is string => Boolean(id)),
	);
	if (replacedIndex !== undefined) {
		const atIndex = after[replacedIndex];
		if (
			atIndex?.custom_emoji_id &&
			!beforeEmojiIds.has(atIndex.custom_emoji_id)
		) {
			return atIndex;
		}
	}
	for (let index = after.length - 1; index >= 0; index--) {
		const item = after[index];
		if (item?.custom_emoji_id && !beforeEmojiIds.has(item.custom_emoji_id)) {
			return item;
		}
	}
	return null;
}

function hasOtherEmojiOwner(
	db: Database,
	customEmojiId: string,
	cacheKey: string,
): boolean {
	const existing = db.sqlite
		.query<{ id: string }, [string]>(
			"SELECT id FROM avatar_emojis WHERE custom_emoji_id = ? LIMIT 1",
		)
		.get(customEmojiId);
	return Boolean(existing && existing.id !== cacheKey);
}

async function getExistingStickers(
	api: AvatarApi,
	db: Database,
	packName: string,
	refresh = false,
): Promise<Sticker[] | null> {
	const cache = getPackCache(db);
	if (!refresh && cache.has(packName)) {
		return cache.get(packName) ?? null;
	}
	try {
		const set = await api.getStickerSet(packName);
		cache.set(packName, set.stickers);
		return set.stickers;
	} catch (error) {
		if (isTelegramError(error, /STICKERSET_INVALID/i)) {
			cache.set(packName, null);
			return null;
		}
		throw error;
	}
}

function upsertAvatarRecord(db: Database, record: AvatarEmojiRecord) {
	db.sqlite
		.query(
			`INSERT INTO avatar_emojis (id, custom_emoji_id, sticker_file_id, pack_name, last_used_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   custom_emoji_id = excluded.custom_emoji_id,
			   sticker_file_id = excluded.sticker_file_id,
			   pack_name = excluded.pack_name,
			   last_used_at = excluded.last_used_at`,
		)
		.run(
			record._id,
			record.customEmojiId,
			record.stickerFileId,
			record.packName,
			record.lastUsedAt.getTime(),
		);
}

async function uploadToPackPool(
	api: AvatarApi,
	db: Database,
	ownerId: number,
	botUsername: string,
	cacheKey: string,
	pngBytes: Uint8Array,
	maxPacks: number,
	maxStickersPerPack: number,
): Promise<AvatarEmojiRecord | null> {
	const existingRow = db.sqlite
		.query<AvatarEmojiRow, [string]>(
			`SELECT id, custom_emoji_id, sticker_file_id, pack_name, last_used_at
			 FROM avatar_emojis
			 WHERE id = ?`,
		)
		.get(cacheKey);
	if (existingRow) {
		return rowToRecord(existingRow);
	}

	const packCache = getPackCache(db);
	for (let packIndex = 1; packIndex <= maxPacks; packIndex++) {
		const packName = avatarPackName(packIndex, botUsername);
		const cachedStickers = packCache.get(packName);
		if (cachedStickers && cachedStickers.length >= maxStickersPerPack) {
			continue;
		}

		if (!packCache.has(packName)) {
			const countRow = db.sqlite
				.query<{ count: number }, [string]>(
					"SELECT COUNT(*) AS count FROM avatar_emojis WHERE pack_name = ?",
				)
				.get(packName);
			if ((countRow?.count ?? 0) >= maxStickersPerPack) continue;
		}

		const before = await getExistingStickers(api, db, packName);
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
			if (!created?.custom_emoji_id) {
				packCache.delete(packName);
				return null;
			}
			packCache.set(packName, after);
			const record: AvatarEmojiRecord = {
				_id: cacheKey,
				customEmojiId: created.custom_emoji_id,
				stickerFileId: created.file_id,
				packName,
				lastUsedAt: new Date(),
			};
			upsertAvatarRecord(db, record);
			return record;
		}

		if (before.length >= maxStickersPerPack) continue;

		try {
			await api.addStickerToSet(ownerId, packName, inputStickerFor(pngBytes));
		} catch (error) {
			if (isTelegramError(error, /STICKERS_TOO_MUCH/i)) {
				await getExistingStickers(api, db, packName, true);
				continue;
			}
			packCache.delete(packName);
			throw error;
		}
		const after = (await api.getStickerSet(packName)).stickers;
		const added = findAddedSticker(before, after);
		if (
			!added?.custom_emoji_id ||
			hasOtherEmojiOwner(db, added.custom_emoji_id, cacheKey)
		) {
			packCache.delete(packName);
			return null;
		}
		packCache.set(packName, after);
		const record: AvatarEmojiRecord = {
			_id: cacheKey,
			customEmojiId: added.custom_emoji_id,
			stickerFileId: added.file_id,
			packName,
			lastUsedAt: new Date(),
		};
		upsertAvatarRecord(db, record);
		return record;
	}

	const packNames = Array.from({ length: maxPacks }, (_, index) =>
		avatarPackName(index + 1, botUsername),
	);
	const placeholders = packNames.map(() => "?").join(", ");
	const evictRow = db.sqlite
		.query<AvatarEmojiRow, string[]>(
			`SELECT id, custom_emoji_id, sticker_file_id, pack_name, last_used_at
			 FROM avatar_emojis
			 WHERE pack_name IN (${placeholders})
			 ORDER BY last_used_at ASC
			 LIMIT 1`,
		)
		.get(...packNames);
	const evict = evictRow ? rowToRecord(evictRow) : null;
	const targetPack = evict?.packName ?? packNames[0];
	const before = await getExistingStickers(api, db, targetPack, true);
	if (!before) return null;

	const oldIndex = evict
		? before.findIndex((item) => item.custom_emoji_id === evict.customEmojiId)
		: -1;
	const targetSticker =
		oldIndex >= 0 ? before[oldIndex] : (before[0] ?? undefined);
	if (!targetSticker) return null;

	try {
		await api.replaceStickerInSet(
			ownerId,
			targetPack,
			targetSticker.file_id,
			inputStickerFor(pngBytes),
		);
	} catch (error) {
		packCache.delete(targetPack);
		throw error;
	}
	const after = (await api.getStickerSet(targetPack)).stickers;
	const replaced = findAddedSticker(
		before,
		after,
		oldIndex >= 0 ? oldIndex : 0,
	);
	if (
		!replaced?.custom_emoji_id ||
		hasOtherEmojiOwner(db, replaced.custom_emoji_id, cacheKey)
	) {
		packCache.delete(targetPack);
		return null;
	}
	packCache.set(targetPack, after);

	const displacedIds = targetSticker.custom_emoji_id
		? db.sqlite
				.query<{ id: string }, [string]>(
					"SELECT id FROM avatar_emojis WHERE custom_emoji_id = ?",
				)
				.all(targetSticker.custom_emoji_id)
				.map((row) => row.id)
		: [];
	const record: AvatarEmojiRecord = {
		_id: cacheKey,
		customEmojiId: replaced.custom_emoji_id,
		stickerFileId: replaced.file_id,
		packName: targetPack,
		lastUsedAt: new Date(),
	};
	db.sqlite.transaction(() => {
		if (evict) {
			db.sqlite.query("DELETE FROM avatar_emojis WHERE id = ?").run(evict._id);
		}
		if (targetSticker.custom_emoji_id) {
			db.sqlite
				.query("DELETE FROM avatar_emojis WHERE custom_emoji_id = ?")
				.run(targetSticker.custom_emoji_id);
		}
		upsertAvatarRecord(db, record);
	})();
	if (evict) {
		memoryCache.delete(evict._id);
	}
	for (const displacedId of displacedIds) {
		memoryCache.delete(displacedId);
	}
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
		if (rawPost.customEmoji === false) {
			continue;
		}
		const microblog = isMicroblogSource(rawPost.sourceType);
		if (!microblog && !rawPost.metadata?.comments?.length) {
			continue;
		}
		const post = selectRichMessageComments(rawPost);
		if (!post.metadata) continue;
		if (microblog && post.captionEnabled) {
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
	const value = explicit ?? APP_ENV.ADMIN_ID;
	return value !== undefined && Number.isSafeInteger(value) && value > 0
		? value
		: null;
}

export async function hydrateAuthorAvatars<T>(
	ctx: AvatarHydrateContext,
	posts: RichMessageData<T>[],
	options: AvatarResolverOptions = {},
): Promise<RichMessageData<T>[]> {
	const ownerId = resolveOwnerId(options.ownerId);
	const botUsername = avatarPackBotUsername(ctx.me);
	const api = ctx.api;
	const db = ctx.db;
	if (!ownerId || !botUsername || !api || !db) {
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
			const placeholders = missingFromMemory.map(() => "?").join(", ");
			const rows = db.sqlite
				.query<AvatarEmojiRow, string[]>(
					`SELECT id, custom_emoji_id, sticker_file_id, pack_name, last_used_at
					 FROM avatar_emojis
					 WHERE id IN (${placeholders})`,
				)
				.all(...missingFromMemory.map((item) => item.key));
			const byKey = new Map(rows.map((row) => [row.id, row]));
			for (const req of missingFromMemory) {
				const row = byKey.get(req.key);
				if (row) {
					resolved.set(req.key, row.custom_emoji_id);
					setMemoryCache(req.key, row.custom_emoji_id, now);
					if (now - row.last_used_at > LAST_USED_TOUCH_INTERVAL_MS) {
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
		try {
			const placeholders = keysToTouch.map(() => "?").join(", ");
			db.sqlite
				.query(
					`UPDATE avatar_emojis SET last_used_at = ? WHERE id IN (${placeholders})`,
				)
				.run(now, ...keysToTouch);
		} catch (error) {
			console.warn("[AvatarEmoji] Failed to touch avatar timestamps", {
				error,
			});
		}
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
								db,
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
		post.metadata &&
		((isMicroblogSource(post.sourceType) && post.captionEnabled) ||
			Boolean(post.metadata.comments?.length))
			? { ...post, metadata: applyAvatarEmojiIds(post.metadata, resolved) }
			: post,
	);
}
