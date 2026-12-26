import { beforeEach, expect, test } from "bun:test";
import type { InputSticker, Sticker } from "grammy/types";

import { openDatabase } from "../src/config/database.ts";
import {
	clearAvatarEmojiMemoryCache,
	hydrateAuthorAvatars,
	renderCircularAvatarPng,
} from "../src/services/avatar-emoji.ts";
import type { RichMessageData } from "../src/services/rich-message.ts";
import type { AvatarEmojiRecord } from "../src/types/database.ts";

type AvatarHydrateContext = Parameters<typeof hydrateAuthorAvatars>[0];

const TINY_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createAvatarTestDb(initial: AvatarEmojiRecord[] = []) {
	const db = openDatabase(":memory:");
	const insert = db.sqlite.prepare(
		`INSERT INTO avatar_emojis (id, custom_emoji_id, sticker_file_id, pack_name, last_used_at)
		 VALUES (?, ?, ?, ?, ?)`,
	);
	for (const record of initial) {
		insert.run(
			record._id,
			record.customEmojiId,
			record.stickerFileId,
			record.packName,
			record.lastUsedAt.getTime(),
		);
	}
	return {
		db,
		has(id: string) {
			return Boolean(
				db.sqlite
					.query<{ id: string }, [string]>(
						"SELECT id FROM avatar_emojis WHERE id = ?",
					)
					.get(id),
			);
		},
		setLastUsedAt(id: string, date: Date) {
			db.sqlite
				.query("UPDATE avatar_emojis SET last_used_at = ? WHERE id = ?")
				.run(date.getTime(), id);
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

	const makeApiHandle = () =>
		({
			getStickerSet: api.getStickerSet,
			createNewStickerSet: api.createNewStickerSet,
			addStickerToSet: api.addStickerToSet,
			replaceStickerInSet: api.replaceStickerInSet,
		}) as unknown as NonNullable<AvatarHydrateContext["api"]>;

	const rotateFileIds = (suffix: string) => {
		for (const stickers of packs.values()) {
			for (const sticker of stickers) {
				sticker.file_id = `${sticker.file_id}_${suffix}`;
			}
		}
	};

	return {
		api: api as unknown as NonNullable<AvatarHydrateContext["api"]>,
		makeApiHandle,
		rotateFileIds,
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
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	let fetchCount = 0;
	const fetcher = (async () => {
		fetchCount += 1;
		return new Response(TINY_PNG, { status: 200 });
	}) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: testDb.db,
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
			packName: "ummr_avatars_1_by_mediaviewapp",
		},
		{
			method: "addStickerToSet",
			packName: "ummr_avatars_1_by_mediaviewapp",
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
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	const fetcher = (async () =>
		new Response(TINY_PNG, { status: 200 })) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: testDb.db,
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

	expect(tg.packs.get("ummr_avatars_1_by_testbot")?.length).toEqual(2);
	expect(tg.packs.get("ummr_avatars_2_by_testbot")?.length).toEqual(2);

	expect(testDb.has("pbs.twimg.com/profile_images/2/a.jpg")).toEqual(true);
	testDb.setLastUsedAt("pbs.twimg.com/profile_images/2/a.jpg", new Date(1_000));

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
	expect(testDb.has("pbs.twimg.com/profile_images/2/a.jpg")).toEqual(false);
	expect(testDb.has("pbs.twimg.com/profile_images/5/a.jpg")).toEqual(true);
	expect(tg.calls.at(-1)).toEqual({
		method: "replaceStickerInSet",
		packName: "ummr_avatars_1_by_testbot",
		replacedFileId: "file_2",
	});
});

test("hydrateAuthorAvatars skips channels and non-Twitter/Threads posts and tolerates failures", async () => {
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	let fetchCount = 0;
	const fetcher = (async () => {
		fetchCount += 1;
		return new Response(null, { status: 404 });
	}) as unknown as typeof fetch;

	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: testDb.db,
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

test("hydrateAuthorAvatars shares pack state across distinct Api instances and never binds another author's sticker", async () => {
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	const fetcher = (async () =>
		new Response(TINY_PNG, { status: 200 })) as unknown as typeof fetch;
	const opts = {
		ownerId: 999,
		fetcher,
		renderPng: async (bytes: Uint8Array) => bytes,
	};

	const stashApi = tg.makeApiHandle();
	const first = await hydrateAuthorAvatars(
		{ api: stashApi, db: testDb.db, me: { username: "MediaViewApp" } },
		[
			makeTwitterPost({
				authorHandle: "u1",
				authorAvatar: "https://pbs.twimg.com/profile_images/1/u1_200x200.jpg",
				text: "1",
			}),
		],
		opts,
	);
	expect(first[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_1");

	for (const index of [2, 3]) {
		const updateApi = tg.makeApiHandle();
		const res = await hydrateAuthorAvatars(
			{ api: updateApi, db: testDb.db, me: { username: "MediaViewApp" } },
			[
				makeTwitterPost({
					authorHandle: `u${index}`,
					authorAvatar: `https://pbs.twimg.com/profile_images/${index}/u${index}_200x200.jpg`,
					text: String(index),
				}),
			],
			opts,
		);
		expect(res[0]?.metadata?.authorAvatarEmojiId).toEqual(`emoji_${index}`);
	}

	const fourth = await hydrateAuthorAvatars(
		{ api: stashApi, db: testDb.db, me: { username: "MediaViewApp" } },
		[
			makeTwitterPost({
				authorHandle: "chelokot",
				authorAvatar: "https://pbs.twimg.com/profile_images/4/chelokot_200x200.jpg",
				text: "4",
			}),
		],
		opts,
	);
	expect(fourth[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_4");
});

test("hydrateAuthorAvatars matches LRU eviction by custom_emoji_id even after Telegram rotates file_id", async () => {
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	const fetcher = (async () =>
		new Response(TINY_PNG, { status: 200 })) as unknown as typeof fetch;
	const ctx: AvatarHydrateContext = {
		api: tg.api,
		db: testDb.db,
		me: { username: "TestBot" },
	};
	const opts = {
		ownerId: 999,
		maxPacks: 1,
		maxStickersPerPack: 2,
		fetcher,
		renderPng: async (bytes: Uint8Array) => bytes,
	};

	for (const index of [1, 2]) {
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

	testDb.setLastUsedAt("pbs.twimg.com/profile_images/2/a.jpg", new Date(1_000));
	tg.rotateFileIds("rotated");

	const third = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost({
				authorHandle: "u3",
				authorAvatar: "https://pbs.twimg.com/profile_images/3/a.jpg",
				text: "Post 3",
			}),
		],
		opts,
	);

	expect(third[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_3");
	expect(testDb.has("pbs.twimg.com/profile_images/1/a.jpg")).toEqual(true);
	expect(testDb.has("pbs.twimg.com/profile_images/2/a.jpg")).toEqual(false);
	expect(testDb.has("pbs.twimg.com/profile_images/3/a.jpg")).toEqual(true);
	expect(tg.calls.at(-1)).toEqual({
		method: "replaceStickerInSet",
		packName: "ummr_avatars_1_by_testbot",
		replacedFileId: "file_2_rotated",
	});
});

test("hydrateAuthorAvatars handles duplicate file_unique_id and refuses stale getStickerSet fallback", async () => {
	const testDb = createAvatarTestDb();
	const tg = createFakeTelegramStickerApi();
	const fetcher = (async () =>
		new Response(TINY_PNG, { status: 200 })) as unknown as typeof fetch;
	const opts = {
		ownerId: 999,
		fetcher,
		renderPng: async (bytes: Uint8Array) => bytes,
	};

	const baseApi = tg.api;
	let staleOnce = false;
	let duplicateUniqueId = false;
	const flakyApi: NonNullable<AvatarHydrateContext["api"]> = {
		async getStickerSet(name) {
			const set = await baseApi.getStickerSet(name);
			if (duplicateUniqueId) {
				return {
					...set,
					stickers: set.stickers.map((s) => ({
						...s,
						file_unique_id: "same_content_hash",
					})),
				};
			}
			if (staleOnce) {
				staleOnce = false;
				return { ...set, stickers: set.stickers.slice(0, -1) };
			}
			return set;
		},
		createNewStickerSet: baseApi.createNewStickerSet.bind(baseApi),
		addStickerToSet: baseApi.addStickerToSet.bind(baseApi),
		replaceStickerInSet: baseApi.replaceStickerInSet.bind(baseApi),
	};

	const ctx: AvatarHydrateContext = {
		api: flakyApi,
		db: testDb.db,
		me: { username: "TestBot" },
	};

	duplicateUniqueId = true;
	const pair = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost({
				authorHandle: "a",
				authorAvatar: "https://pbs.twimg.com/profile_images/1/same.jpg",
				text: "a",
				quotedPost: {
					authorHandle: "b",
					authorAvatar: "https://pbs.twimg.com/profile_images/2/same.jpg",
					text: "b",
				},
			}),
		],
		opts,
	);
	expect(pair[0]?.metadata?.authorAvatarEmojiId).toEqual("emoji_1");
	expect(pair[0]?.metadata?.quotedPost?.authorAvatarEmojiId).toEqual("emoji_2");

	duplicateUniqueId = false;
	staleOnce = true;
	const stale = await hydrateAuthorAvatars(
		ctx,
		[
			makeTwitterPost({
				authorHandle: "c",
				authorAvatar: "https://pbs.twimg.com/profile_images/3/stale.jpg",
				text: "c",
			}),
		],
		opts,
	);
	expect(stale[0]?.metadata?.authorAvatarEmojiId).toBeUndefined();
	expect(testDb.has("pbs.twimg.com/profile_images/3/stale.jpg")).toEqual(false);
});
