import { beforeEach, expect, test } from "bun:test";
import type { InputSticker, Sticker } from "grammy/types";

import {
	type AvatarHydrateContext,
	avatarCacheKey,
	avatarPackBotUsername,
	avatarPackName,
	clearAvatarEmojiMemoryCache,
	hydrateAuthorAvatars,
	renderCircularAvatarPng,
} from "../src/services/avatar-emoji.ts";
import type { RichMessageData } from "../src/services/rich-message.ts";
import type { AvatarEmojiRecord } from "../src/types/database.ts";

const TINY_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createFakeAvatarDb(initial: AvatarEmojiRecord[] = []) {
	const store = new Map<string, AvatarEmojiRecord>(
		initial.map((record) => [record._id, { ...record }]),
	);
	return {
		store,
		collection: {
			find(filter: { _id: { $in: string[] } }) {
				const matches = filter._id.$in
					.map((id) => store.get(id))
					.filter((item): item is AvatarEmojiRecord => item !== undefined);
				return {
					toArray: async () => matches,
				};
			},
			async findOne(
				filter: { _id?: string; packName?: { $in: string[] } },
				options?: { sort?: { lastUsedAt: 1 | -1 } },
			) {
				if (filter._id !== undefined) {
					return store.get(filter._id) ?? null;
				}
				const candidates = [...store.values()].filter((item) =>
					filter.packName ? filter.packName.$in.includes(item.packName) : true,
				);
				if (options?.sort?.lastUsedAt === 1) {
					candidates.sort(
						(a, b) => a.lastUsedAt.getTime() - b.lastUsedAt.getTime(),
					);
				}
				return candidates[0] ?? null;
			},
			async countDocuments(filter: { packName?: string }) {
				let count = 0;
				for (const item of store.values()) {
					if (!filter.packName || item.packName === filter.packName) count++;
				}
				return count;
			},
			async replaceOne(
				filter: { _id: string },
				doc: AvatarEmojiRecord,
			) {
				store.set(filter._id, { ...doc });
				return { acknowledged: true };
			},
			async deleteOne(filter: { _id: string }) {
				store.delete(filter._id);
				return { acknowledged: true };
			},
			async deleteMany(filter: { stickerFileId: string }) {
				for (const [key, item] of store.entries()) {
					if (item.stickerFileId === filter.stickerFileId) {
						store.delete(key);
					}
				}
				return { acknowledged: true };
			},
			async updateMany(
				filter: { _id: { $in: string[] } },
				update: { $set: { lastUsedAt: Date } },
			) {
				for (const id of filter._id.$in) {
					const existing = store.get(id);
					if (existing) {
						existing.lastUsedAt = update.$set.lastUsedAt;
					}
				}
				return { acknowledged: true };
			},
		},
	};
}

function createFakeTelegramStickerApi() {
	const packs = new Map<string, Sticker[]>();
	let seq = 0;
	const calls: Array<{ method: string; packName: string; replacedFileId?: string }> = [];

	const makeSticker = (): Sticker => {
		seq += 1;
		return {
			file_id: `file_${seq}`,
			file_unique_id: `uniq_${seq}`,
			type: "custom_emoji",
			width: 100,
			height: 100,
			is_animated: false,
			is_video: false,
			custom_emoji_id: `emoji_${seq}`,
		};
	};

	const api = {
		async getStickerSet(name: string) {
			const stickers = packs.get(name);
			if (!stickers) {
				throw new Error("400: Bad Request: STICKERSET_INVALID");
			}
			return {
				name,
				title: name,
				sticker_type: "custom_emoji" as const,
				stickers: stickers.map((item) => ({ ...item })),
			};
		},
		async createNewStickerSet(
			_userId: number,
			name: string,
			_title: string,
			stickers: readonly InputSticker[],
			_other?: { sticker_type?: string },
		) {
			calls.push({ method: "createNewStickerSet", packName: name });
			packs.set(
				name,
				stickers.map(() => makeSticker()),
			);
			return true as const;
		},
		async addStickerToSet(
			_userId: number,
			name: string,
			_sticker: InputSticker,
		) {
			calls.push({ method: "addStickerToSet", packName: name });
			const existing = packs.get(name);
			if (!existing) throw new Error("400: Bad Request: STICKERSET_INVALID");
			existing.push(makeSticker());
			return true as const;
		},
		async replaceStickerInSet(
			_userId: number,
			name: string,
			oldSticker: string,
			_sticker: InputSticker,
		) {
			calls.push({
				method: "replaceStickerInSet",
				packName: name,
				replacedFileId: oldSticker,
			});
			const existing = packs.get(name);
			if (!existing) throw new Error("400: Bad Request: STICKERSET_INVALID");
			const index = existing.findIndex((item) => item.file_id === oldSticker);
			if (index < 0) throw new Error("400: Bad Request: STICKER_INVALID");
			existing[index] = makeSticker();
			return true as const;
		},
	};

	return {
		api: api as unknown as NonNullable<AvatarHydrateContext["api"]>,
		packs,
		calls,
	};
}

function makeTwitterPost(
	metadata: NonNullable<RichMessageData["metadata"]>,
	overrides: Partial<RichMessageData> = {},
): RichMessageData {
	return {
		baseHtml: "",
		captionEnabled: true,
		media: [],
		metadata,
		sourceType: "twitter",
		...overrides,
	};
}

beforeEach(() => {
	clearAvatarEmojiMemoryCache();
});

test("avatarCacheKey strips rotating CDN query params for X and Threads", () => {
	expect(
		avatarCacheKey(
			"https://scontent-iad3-1.cdninstagram.com/v/t51.2885-19/12345_n.jpg?stp=dst-jpg&_nc_cat=101&oh=abc&oe=def",
		),
	).toEqual("scontent-iad3-1.cdninstagram.com/v/t51.2885-19/12345_n.jpg");
	expect(
		avatarCacheKey(
			"https://pbs.twimg.com/profile_images/42/photo_200x200.jpg?name=orig",
		),
	).toEqual("pbs.twimg.com/profile_images/42/photo_200x200.jpg");
	expect(
		avatarCacheKey("https://example.com/avatar.png?v=2#frag"),
	).toEqual("https://example.com/avatar.png?v=2");
});

test("avatarPackBotUsername uses primary username for Telegram sticker set suffix", () => {
	expect(
		avatarPackBotUsername({
			username: "MediaViewApp",
			active_usernames: ["MediaViewApp", "UMMRobot"],
		}),
	).toEqual("MediaViewApp");
	expect(
		avatarPackBotUsername({ active_usernames: ["PrimaryBot", "AltBot"] }),
	).toEqual("PrimaryBot");
	expect(avatarPackBotUsername(undefined)).toBeNull();
	expect(avatarPackName(1, "MediaViewApp")).toEqual(
		"ummr_avatars_1_by_mediaviewapp",
	);
});

test("renderCircularAvatarPng produces a 100x100 RGBA PNG with circular alpha mask", async () => {
	const inputProc = Bun.spawn(
		[
			"ffmpeg",
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=#3366cc:s=240x160:d=1,format=rgb24",
			"-frames:v",
			"1",
			"-f",
			"image2pipe",
			"-vcodec",
			"png",
			"pipe:1",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const sourcePng = await new Response(inputProc.stdout).bytes();
	expect(await inputProc.exited).toEqual(0);

	const circular = await renderCircularAvatarPng(sourcePng);
	expect(circular).not.toBeNull();
	const bytes = circular as Uint8Array;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	const colorType = bytes[25];
	expect(width).toEqual(100);
	expect(height).toEqual(100);
	expect(colorType).toEqual(6);

	const decodeProc = Bun.spawn(
		[
			"ffmpeg",
			"-hide_banner",
			"-loglevel",
			"error",
			"-i",
			"pipe:0",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgba",
			"pipe:1",
		],
		{ stdin: bytes, stdout: "pipe", stderr: "pipe" },
	);
	const rgba = await new Response(decodeProc.stdout).bytes();
	expect(await decodeProc.exited).toEqual(0);
	expect(rgba.length).toEqual(100 * 100 * 4);

	const alphaAt = (x: number, y: number) => rgba[(y * 100 + x) * 4 + 3];
	const rgbAt = (x: number, y: number) => [
		rgba[(y * 100 + x) * 4],
		rgba[(y * 100 + x) * 4 + 1],
		rgba[(y * 100 + x) * 4 + 2],
	];

	expect(alphaAt(0, 0)).toEqual(0);
	expect(alphaAt(99, 99)).toEqual(0);
	expect(alphaAt(50, 50)).toEqual(255);
	const [r, g, b] = rgbAt(50, 50);
	expect(Math.abs(r - 0x33)).toBeLessThanOrEqual(4);
	expect(Math.abs(g - 0x66)).toBeLessThanOrEqual(4);
	expect(Math.abs(b - 0xcc)).toBeLessThanOrEqual(4);
	const hasSemiTransparentEdge = Array.from(
		{ length: 100 * 100 },
		(_, i) => rgba[i * 4 + 3],
	).some((a) => a > 0 && a < 255);
	expect(hasSemiTransparentEdge).toEqual(true);
});

test("hydrateAuthorAvatars creates pack, caches in memory and DB, and deduplicates authors", async () => {
	const db = createFakeAvatarDb();
	const tg = createFakeTelegramStickerApi();
	let fetchCount = 0;
	const fetcher = (async () => {
		fetchCount += 1;
		return new Response(TINY_PNG, { status: 200 });
	}) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: {
			avatarEmoji: db.collection as unknown as NonNullable<
				AvatarHydrateContext["db"]
			>["avatarEmoji"],
		},
		me: {
			username: "MediaViewApp",
			active_usernames: ["MediaViewApp", "UMMRobot"],
		},
	};

	const posts = [
		makeTwitterPost({
			authorHandle: "alice",
			authorName: "Alice",
			authorAvatar: "https://pbs.twimg.com/profile_images/1/alice_200x200.jpg",
			text: "Hello",
			quotedPost: {
				authorHandle: "bob",
				authorName: "Bob",
				authorAvatar: "https://pbs.twimg.com/profile_images/2/bob_200x200.jpg",
				text: "Quoted",
			},
			comments: [
				{
					authorHandle: "alice",
					authorName: "Alice",
					authorAvatar:
						"https://pbs.twimg.com/profile_images/1/alice_200x200.jpg?duplicate=1",
					text: "Self reply",
				},
			],
		}),
	];

	const hydrated = await hydrateAuthorAvatars(ctx, posts, {
		ownerId: 999,
		fetcher,
		renderPng: async (bytes) => bytes,
	});

	expect(fetchCount).toEqual(2);
	expect(tg.calls).toEqual([
		{
			method: "createNewStickerSet",
			packName: avatarPackName(1, "MediaViewApp"),
		},
		{
			method: "addStickerToSet",
			packName: avatarPackName(1, "MediaViewApp"),
		},
	]);
	expect(hydrated[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_1");
	expect(hydrated[0]?.metadata?.quotedPost?.authorAvatarEmojiId).toEqual(
		"emoji_2",
	);
	expect(hydrated[0]?.metadata?.comments?.[0]?.authorAvatarEmojiId).toEqual(
		"emoji_1",
	);

	const second = await hydrateAuthorAvatars(ctx, posts, {
		ownerId: 999,
		fetcher,
		renderPng: async (bytes) => bytes,
	});
	expect(fetchCount).toEqual(2);
	expect(second[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_1");

	clearAvatarEmojiMemoryCache();
	const third = await hydrateAuthorAvatars(ctx, posts, {
		ownerId: 999,
		fetcher,
		renderPng: async (bytes) => bytes,
	});
	expect(fetchCount).toEqual(2);
	expect(third[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_1");
});

test("hydrateAuthorAvatars rolls across packs and evicts LRU stickers when full", async () => {
	const db = createFakeAvatarDb();
	const tg = createFakeTelegramStickerApi();
	const fetcher = (async () =>
		new Response(TINY_PNG, { status: 200 })) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: {
			avatarEmoji: db.collection as unknown as NonNullable<
				AvatarHydrateContext["db"]
			>["avatarEmoji"],
		},
		me: { username: "TestBot" },
	};

	const opts = {
		ownerId: 999,
		maxPacks: 2,
		maxStickersPerPack: 2,
		fetcher,
		renderPng: async (bytes: Uint8Array) => bytes,
	};

	for (const index of [1, 2, 3, 4]) {
		await hydrateAuthorAvatars(
			ctx,
			[
				makeTwitterPost({
					authorHandle: `u${index}`,
					authorAvatar: `https://pbs.twimg.com/profile_images/${index}/a.jpg`,
					text: `Post ${index}`,
				}),
			],
			opts,
		);
	}

	expect(tg.packs.get(avatarPackName(1, "TestBot"))?.length).toEqual(2);
	expect(tg.packs.get(avatarPackName(2, "TestBot"))?.length).toEqual(2);

	const rec2 = db.store.get("pbs.twimg.com/profile_images/2/a.jpg");
	expect(rec2).toBeDefined();
	if (rec2) {
		rec2.lastUsedAt = new Date(1_000);
	}

	const fifth = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost({
				authorHandle: "u5",
				authorAvatar: "https://pbs.twimg.com/profile_images/5/a.jpg",
				text: "Post 5",
			}),
		],
		opts,
	);

	expect(fifth[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_5");
	expect(db.store.has("pbs.twimg.com/profile_images/2/a.jpg")).toEqual(false);
	expect(db.store.has("pbs.twimg.com/profile_images/5/a.jpg")).toEqual(true);
	expect(tg.calls.at(-1)).toEqual({
		method: "replaceStickerInSet",
		packName: avatarPackName(1, "TestBot"),
		replacedFileId: "file_2",
	});
});

test("hydrateAuthorAvatars skips channels and non-Twitter/Threads posts and tolerates failures", async () => {
	const db = createFakeAvatarDb();
	const tg = createFakeTelegramStickerApi();
	let fetchCount = 0;
	const fetcher = (async () => {
		fetchCount += 1;
		return new Response(null, { status: 404 });
	}) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: {
			avatarEmoji: db.collection as unknown as NonNullable<
				AvatarHydrateContext["db"]
			>["avatarEmoji"],
		},
		me: { username: "TestBot" },
	};

	const skipped = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost(
				{
					authorHandle: "chan",
					authorAvatar: "https://pbs.twimg.com/profile_images/1/chan.jpg",
					text: "Channel post",
				},
				{ customEmoji: false },
			),
			makeTwitterPost(
				{
					authorHandle: "ig",
					authorAvatar: "https://scontent.cdninstagram.com/v/ig.jpg",
					text: "Instagram post",
				},
				{ sourceType: "instagram" },
			),
		],
		{ ownerId: 999, fetcher, renderPng: async (bytes) => bytes },
	);
	expect(fetchCount).toEqual(0);
	expect(skipped[0]?.metadata?.authorAvatarEmojiId).toBeUndefined();

	const failed = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost({
				authorHandle: "missing",
				authorAvatar: "https://pbs.twimg.com/profile_images/99/missing.jpg",
				text: "Broken avatar",
			}),
		],
		{ ownerId: 999, fetcher, renderPng: async (bytes) => bytes },
	);
	expect(fetchCount).toEqual(1);
	expect(failed[0]?.metadata?.authorAvatarEmojiId).toBeUndefined();
});
