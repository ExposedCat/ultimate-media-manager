import { Database as SqliteDatabase } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	InputRichMessage,
	InputRichMessageWithoutUpload,
	RichBlock,
	Update,
} from "grammy/types";

import { developerNoticeController } from "../src/controllers/developer-notice.ts";
import {
	DEVELOPER_NOTICE_ID,
	DEVELOPER_NOTICE_INTERVAL,
	clearLifeboxGroupsCache,
	formatNoticeDay,
	isLifeboxChat,
	parseDeveloperNoticeCallback,
	reserveDeveloperNotice,
	stripCustomEmojiFromHtml,
	stripCustomEmojiFromRichText,
	stripDeveloperNoticeBlocks,
} from "../src/services/developer-notice.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import { downloadMatchedUrl } from "../src/services/url-download.ts";
import type { BotTelemetryEvents, CustomContext } from "../src/types/context.ts";
import type {
	Database,
	DeveloperNoticeCounter,
	DeveloperNoticeRecord,
} from "../src/types/database.ts";

type FakeCounterDoc = {
	chatId: number;
	day?: string;
	mediaCount: number;
};

function createFakeDb() {
	const counters = new Map<number, FakeCounterDoc>();
	const notices = new Map<string, DeveloperNoticeRecord>();

	const matchesDay = (
		existing: FakeCounterDoc | undefined,
		dayFilter: string | { $ne: string } | undefined,
	) => {
		if (!existing) return false;
		if (dayFilter === undefined) return true;
		if (typeof dayFilter === "string") return existing.day === dayFilter;
		return existing.day !== dayFilter.$ne;
	};

	const db = {
		developerNoticeCounter: {
			async findOneAndUpdate(
				filter: { chatId: number; day?: string | { $ne: string } },
				update: {
					$inc?: { mediaCount: number };
					$set?: { day: string; mediaCount: number };
				},
				options?: { upsert?: boolean },
			) {
				const existing = counters.get(filter.chatId);
				if (matchesDay(existing, filter.day) && existing) {
					const next: FakeCounterDoc = {
						...existing,
						...(update.$set && {
							day: update.$set.day,
							mediaCount: update.$set.mediaCount,
						}),
						...(update.$inc && {
							mediaCount: existing.mediaCount + update.$inc.mediaCount,
						}),
					};
					counters.set(filter.chatId, next);
					return { value: structuredClone(next) as DeveloperNoticeCounter };
				}
				if (options?.upsert) {
					if (existing) {
						const err = new Error("E11000 duplicate key error") as Error & {
							code: number;
						};
						err.code = 11000;
						throw err;
					}
					const created: FakeCounterDoc = {
						chatId: filter.chatId,
						day: update.$set?.day ?? (typeof filter.day === "string" ? filter.day : ""),
						mediaCount: update.$set?.mediaCount ?? update.$inc?.mediaCount ?? 0,
					};
					counters.set(filter.chatId, created);
					return { value: structuredClone(created) as DeveloperNoticeCounter };
				}
				return { value: null };
			},
			async updateOne(
				filter: { chatId: number; day?: string; mediaCount?: { $gt: number } },
				update: { $inc: { mediaCount: number } },
			) {
				const existing = counters.get(filter.chatId);
				if (
					!existing ||
					(filter.day !== undefined && existing.day !== filter.day) ||
					(filter.mediaCount?.$gt !== undefined &&
						!(existing.mediaCount > filter.mediaCount.$gt))
				) {
					return { modifiedCount: 0 };
				}
				counters.set(filter.chatId, {
					...existing,
					mediaCount: existing.mediaCount + update.$inc.mediaCount,
				});
				return { modifiedCount: 1 };
			},
		},
		developerNotice: {
			async replaceOne(
				filter: { _id: string },
				doc: Omit<DeveloperNoticeRecord, "_id">,
			) {
				notices.set(filter._id, structuredClone({ _id: filter._id, ...doc }));
				return { acknowledged: true };
			},
			async deleteOne(filter: { _id: string }) {
				notices.delete(filter._id);
				return { deletedCount: 1 };
			},
			async findOne(filter: { _id: string }) {
				const found = notices.get(filter._id);
				return found ? structuredClone(found) : null;
			},
			async findOneAndUpdate(
				filter: { _id: string; dismissedAt?: { $exists: boolean } },
				update: { $set: { dismissedAt: Date } },
			) {
				const existing = notices.get(filter._id);
				if (!existing) return { value: null };
				if (filter.dismissedAt?.$exists === false && existing.dismissedAt) {
					return { value: null };
				}
				const previous = structuredClone(existing);
				notices.set(filter._id, {
					...existing,
					dismissedAt: update.$set.dismissedAt,
				});
				return { value: previous };
			},
		},
	};

	return {
		db: db as unknown as Database,
		counters,
		notices,
	};
}

beforeEach(() => {
	clearLifeboxGroupsCache();
});

test("skips private non-guest chats and channels completely", async () => {
	const { db, counters } = createFakeDb();

	for (const chatType of ["private", "channel"] as const) {
		const reservation = await reserveDeveloperNotice(
			{
				chat: { id: 100, type: chatType } as CustomContext["chat"],
				guestMessage: undefined,
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ autoEnabled: true },
		);
		expect(reservation).toEqual(null);
	}

	expect(counters.size).toEqual(0);
});

test("injects notice on 1st, 30th, and 60th media daily and resets at midnight", async () => {
	const { db, counters } = createFakeDb();
	const events: BotTelemetryEvents["developer_notice"][] = [];
	const dayOneEnd = new Date("2026-12-05T23:59:00Z");
	const dayTwoStart = new Date("2026-12-06T00:01:00Z");

	const ctx = {
		chat: { id: -1001, type: "supergroup", title: "Media Squad" } as CustomContext["chat"],
		guestMessage: undefined,
		from: { id: 77, is_bot: false, first_name: "Alice" },
		db,
		telemetry: {
			event(name: string, attrs: BotTelemetryEvents["developer_notice"]) {
				if (name === "developer_notice") events.push(attrs);
			},
		} as unknown as CustomContext["telemetry"],
	};

	const shownCounts: number[] = [];
	for (let i = 1; i <= DEVELOPER_NOTICE_INTERVAL * 2; i++) {
		const res = await reserveDeveloperNotice(ctx, { now: dayOneEnd });
		if (res?.callbackData) {
			shownCounts.push(i);
			if (i === 1) {
				const appended = res.appendTo({ html: "<p>Post</p>" });
				expect(appended.html).toContain(
					"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.",
				);
				expect(appended.html).toContain("<cite>Developer Notice</cite>");
				expect(appended.html).not.toContain("Dismiss");
			}
		}
		await res?.commit();
	}
	expect(shownCounts).toEqual([1, 30, 60]);
	expect(events.map((e) => e.media_count)).toEqual([1, 30, 60]);
	expect(events[0]).toMatchObject({
		notice: DEVELOPER_NOTICE_ID,
		action: "sent",
		mode: "group",
		chat_id: "-1001",
		chat_type: "supergroup",
		chat_title: "Media Squad",
		user_id: "77",
		media_count: 1,
		sent_at_ms: dayOneEnd.getTime(),
	});

	const nextDayFirst = await reserveDeveloperNotice(ctx, { now: dayTwoStart });
	expect(nextDayFirst?.callbackData).toMatch(/^dn:g:[a-z0-9]+$/);
	expect(counters.get(-1001)).toEqual({
		chatId: -1001,
		day: "2026-12-06",
		mediaCount: 1,
	});
	await nextDayFirst?.commit();
	expect(events.map((e) => e.media_count)).toEqual([1, 30, 60, 1]);

	const nextDaySecond = await reserveDeveloperNotice(ctx, { now: dayTwoStart });
	expect(nextDaySecond?.callbackData).toEqual(null);
	expect(counters.get(-1001)).toEqual({
		chatId: -1001,
		day: "2026-12-06",
		mediaCount: 2,
	});
});

test("resets legacy counter documents without day to 1 on first post", async () => {
	const { db, counters } = createFakeDb();
	counters.set(-1002, { chatId: -1002, mediaCount: 17 });
	const now = new Date("2026-12-05T12:00:00Z");

	const res = await reserveDeveloperNotice(
		{
			chat: { id: -1002, type: "supergroup", title: "Legacy" } as CustomContext["chat"],
			guestMessage: undefined,
			from: { id: 1, is_bot: false, first_name: "A" },
			db,
		},
		{ now },
	);
	expect(res?.callbackData).toMatch(/^dn:g:[a-z0-9]+$/);
	expect(counters.get(-1002)).toEqual({
		chatId: -1002,
		day: "2026-12-05",
		mediaCount: 1,
	});
});

test("rollback decrements same-day counter so failed 1st/30th retries without touching next day", async () => {
	const { db, counters, notices } = createFakeDb();
	const dayOne = new Date("2026-12-05T23:59:59Z");
	const dayTwo = new Date("2026-12-06T00:00:01Z");

	const ctx = {
		chat: { id: 555, type: "private" } as CustomContext["chat"],
		guestMessage: { message_id: 1 } as CustomContext["guestMessage"],
		from: { id: 9, is_bot: false, first_name: "Guest" },
		db,
	};

	const first = await reserveDeveloperNotice(ctx, { now: dayOne });
	expect(first?.callbackData).toMatch(/^dn:q:/);
	await first!.prepare({ html: "<p>Original</p>" });
	expect(notices.size).toEqual(1);

	await first!.rollback();
	expect(counters.get(555)).toEqual({
		chatId: 555,
		day: "2026-12-05",
		mediaCount: 0,
	});
	expect(notices.size).toEqual(0);

	const retryFirst = await reserveDeveloperNotice(ctx, { now: dayOne });
	expect(retryFirst?.callbackData).toMatch(/^dn:q:/);
	expect(counters.get(555)).toEqual({
		chatId: 555,
		day: "2026-12-05",
		mediaCount: 1,
	});

	const nextDay = await reserveDeveloperNotice(ctx, { now: dayTwo });
	expect(nextDay?.callbackData).toMatch(/^dn:q:/);
	await retryFirst!.rollback();
	expect(counters.get(555)).toEqual({
		chatId: 555,
		day: "2026-12-06",
		mediaCount: 1,
	});
});

test("stripDeveloperNoticeBlocks removes only the developer notice and converts media blocks to InputRichBlock", () => {
	const blocks: RichBlock[] = [
		{
			type: "slideshow",
			blocks: [
				{
					type: "photo",
					photo: [
						{ file_id: "small", file_unique_id: "s", width: 100, height: 100 },
						{ file_id: "large", file_unique_id: "l", width: 800, height: 600 },
					],
				},
				{
					type: "video",
					video: {
						file_id: "vid1",
						file_unique_id: "v1",
						width: 1280,
						height: 720,
						duration: 12,
					},
				},
			],
		},
		{
			type: "expandable_blockquote",
			text: "Caption",
		},
		{
			type: "blockquote",
			blocks: [{ type: "paragraph", text: "Quoted tweet" }],
			credit: "Some Author",
		},
		{
			type: "paragraph",
			text: "Sender shared this post",
		},
		{
			type: "blockquote",
			blocks: [
				{
					type: "paragraph",
					text: "See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.",
				},
			],
			credit: [
				"Developer Notice ",
				{
					type: "button",
					button: { text: "Dismiss", callback_data: "dn:g:abc123" },
				},
			],
		},
	];

	const stripped = stripDeveloperNoticeBlocks(blocks);
	expect(stripped.removed).toEqual(true);
	expect(stripped.blocks.length).toEqual(4);
	expect(stripped.blocks[0]).toEqual({
		type: "slideshow",
		blocks: [
			{ type: "photo", photo: { type: "photo", media: "large" } },
			{
				type: "video",
				video: {
					type: "video",
					media: "vid1",
					supports_streaming: true,
					width: 1280,
					height: 720,
					duration: 12,
				},
			},
		],
	});
	expect(stripped.blocks[2]).toEqual({
		type: "blockquote",
		blocks: [{ type: "paragraph", text: "Quoted tweet" }],
		credit: "Some Author",
	});
});

test("stripDeveloperNoticeBlocks removes custom emojis and adjacent spacing from blocks", () => {
	const blocks: RichBlock[] = [
		{
			type: "blockquote",
			blocks: [
				{
					type: "paragraph",
					text: [
						"r/gaming · ",
						{
							type: "custom_emoji",
							custom_emoji_id: "5875078273775439450",
							alternative_text: "🔼",
						},
						" 1.2k ",
						{
							type: "custom_emoji",
							custom_emoji_id: "5994297722574737553",
							alternative_text: "💬",
						},
						" 45",
					],
				},
			],
			credit: [
				{
					type: "custom_emoji",
					custom_emoji_id: "5951665890079544884",
					alternative_text: "✅",
				},
				" ",
				{ type: "url", text: "Author", url: "https://x.com/author" },
			],
		},
		{
			type: "paragraph",
			text: [
				{
					type: "custom_emoji",
					custom_emoji_id: "5454400924510334242",
					alternative_text: "🕊",
				},
				" ",
				{
					type: "text_mention",
					text: "Artem",
					user: { id: 1, is_bot: false, first_name: "Artem" },
				},
				" shared ",
				{ type: "url", text: "this video", url: "https://instagram.com/reel/1" },
			],
		},
		{
			type: "blockquote",
			blocks: [{ type: "paragraph", text: "Notice body" }],
			credit: [
				"Developer Notice ",
				{
					type: "button",
					button: { text: "Dismiss", callback_data: "dn:g:abc123" },
				},
			],
		},
	];

	const stripped = stripDeveloperNoticeBlocks(blocks);
	expect(stripped.removed).toEqual(true);
	expect(stripped.blocks).toEqual([
		{
			type: "blockquote",
			blocks: [{ type: "paragraph", text: ["r/gaming · ", "1.2k ", "45"] }],
			credit: { type: "url", text: "Author", url: "https://x.com/author" },
		},
		{
			type: "paragraph",
			text: [
				{
					type: "text_mention",
					text: "Artem",
					user: { id: 1, is_bot: false, first_name: "Artem" },
				},
				" shared ",
				{ type: "url", text: "this video", url: "https://instagram.com/reel/1" },
			],
		},
	]);

	expect(
		stripCustomEmojiFromRichText([
			"Tail ",
			{
				type: "custom_emoji",
				custom_emoji_id: "1",
				alternative_text: "🕊",
			},
		]),
	).toEqual("Tail");
});

test("stripCustomEmojiFromHtml removes tg-emoji tags cleanly", () => {
	expect(
		stripCustomEmojiFromHtml(
			'<p><tg-emoji emoji-id="5454400924510334242">📸</tg-emoji> <a href="tg://user?id=1">Artem</a> shared <a href="https://example.com">this video</a></p>',
		),
	).toEqual(
		'<p><a href="tg://user?id=1">Artem</a> shared <a href="https://example.com">this video</a></p>',
	);
	expect(
		stripCustomEmojiFromHtml(
			'<p>r/gaming · <tg-emoji emoji-id="5875078273775439450">🔼</tg-emoji> 1.2k <tg-emoji emoji-id="5994297722574737553">💬</tg-emoji> 45</p>',
		),
	).toEqual("<p>r/gaming · 1.2k 45</p>");
	expect(
		stripCustomEmojiFromHtml(
			'<p>Tail <tg-emoji emoji-id="1">🕊</tg-emoji></p>',
		),
	).toEqual("<p>Tail</p>");
});

test("developerNoticeController dismisses group notice, strips only quote, and records dismiss speed", async () => {
	const sentAtMs = Date.now() - 4200;
	const callbackData = `dn:g:${sentAtMs.toString(36)}`;
	expect(parseDeveloperNoticeCallback(callbackData)).toEqual({
		mode: "group",
		sentAtMs,
	});

	const edits: InputRichMessage[] = [];
	const answers: unknown[] = [];
	const events: BotTelemetryEvents["developer_notice"][] = [];

	const ctx = {
		update: {
			update_id: 1,
			callback_query: {
				id: "cb1",
				from: { id: 88, is_bot: false, first_name: "User" },
				chat_instance: "inst",
				data: callbackData,
				message: {
					message_id: 50,
					date: Math.floor(sentAtMs / 1000),
					chat: { id: -10055, type: "supergroup", title: "Fun Chat" },
					rich_message: {
						blocks: [
							{ type: "paragraph", text: "Original post" },
							{
								type: "blockquote",
								blocks: [{ type: "paragraph", text: "Notice body" }],
								credit: [
									"Developer Notice ",
									{
										type: "button",
										button: { text: "Dismiss", callback_data: callbackData },
									},
								],
							},
						],
					},
				},
			},
		} as unknown as Update,
		callbackQuery: undefined as unknown,
		from: { id: 88, is_bot: false, first_name: "User" },
		async editMessageText(content: InputRichMessage) {
			edits.push(content);
		},
		async answerCallbackQuery(arg?: unknown) {
			answers.push(arg);
		},
		telemetry: {
			event(name: string, attrs: BotTelemetryEvents["developer_notice"]) {
				if (name === "developer_notice") events.push(attrs);
			},
		},
	};
	ctx.callbackQuery = ctx.update.callback_query;

	await developerNoticeController.middleware()(
		ctx as unknown as CustomContext,
		async () => {},
	);

	expect(edits).toEqual([
		{ blocks: [{ type: "paragraph", text: "Original post" }] },
	]);
	expect(answers.length).toEqual(1);
	expect(events.length).toEqual(1);
	expect(events[0]).toMatchObject({
		notice: DEVELOPER_NOTICE_ID,
		action: "dismissed",
		mode: "group",
		chat_id: "-10055",
		chat_type: "supergroup",
		chat_title: "Fun Chat",
		user_id: "88",
		sent_at_ms: sentAtMs,
	});
	expect(events[0].dismiss_delay_ms).toBeGreaterThanOrEqual(4000);
});

test("developerNoticeController dismisses guest notice once and ignores duplicate clicks", async () => {
	const { db, notices } = createFakeDb();
	const sentAt = new Date(Date.now() - 1500);
	const cleanMessage: InputRichMessageWithoutUpload = {
		html: '<video src="tg://video?id=media_0"/>\n<p><tg-emoji emoji-id="5454400924510334242">📸</tg-emoji> Credit</p>',
		media: [{ id: "media_0", media: { type: "video", media: "file-123" } }],
	};
	notices.set("abc123XYZ", {
		_id: "abc123XYZ",
		chatId: 999,
		chatType: "private",
		mode: "guest",
		sentAt,
		cleanMessage,
	});

	const inlineEdits: { id: string; content: unknown }[] = [];
	const answers: unknown[] = [];
	const events: BotTelemetryEvents["developer_notice"][] = [];

	const makeCtx = () => {
		const callbackQuery = {
			id: "cb2",
			from: { id: 55, is_bot: false, first_name: "GuestUser" },
			chat_instance: "inst-guest",
			inline_message_id: "inline-msg-42",
			data: "dn:q:abc123XYZ",
		};
		return {
			update: { update_id: 2, callback_query: callbackQuery } as unknown as Update,
			callbackQuery,
			from: callbackQuery.from,
			db,
			api: {
				async editMessageTextInline(id: string, content: unknown) {
					inlineEdits.push({ id, content });
				},
			},
			async answerCallbackQuery(arg?: unknown) {
				answers.push(arg);
			},
			telemetry: {
				event(name: string, attrs: BotTelemetryEvents["developer_notice"]) {
					if (name === "developer_notice") events.push(attrs);
				},
			},
		} as unknown as CustomContext;
	};

	await developerNoticeController.middleware()(makeCtx(), async () => {});
	await developerNoticeController.middleware()(makeCtx(), async () => {});

	expect(inlineEdits).toEqual([
		{
			id: "inline-msg-42",
			content: {
				html: '<video src="tg://video?id=media_0"/>\n<p>Credit</p>',
				media: [{ id: "media_0", media: { type: "video", media: "file-123" } }],
			},
		},
	]);
	expect(answers.length).toEqual(2);
	expect(events.length).toEqual(1);
	expect(events[0]).toMatchObject({
		notice: DEVELOPER_NOTICE_ID,
		action: "dismissed",
		mode: "guest",
		chat_id: "999",
		chat_type: "private",
		user_id: "55",
		sent_at_ms: sentAt.getTime(),
	});
	expect(events[0].dismiss_delay_ms).toBeGreaterThanOrEqual(1400);
});

test("downloadMatchedUrl auto-injects developer notice on first daily post and skips second", async () => {
	const url = "https://x.com/example/status/dev-notice-e2e";
	setCachedMedia(url, { kind: "image", fileId: "cached-img-1" });
	try {
		const { db, counters, notices } = createFakeDb();
		const today = formatNoticeDay(new Date());
		const sentGroupHtml: string[] = [];
		const sentGuestHtml: string[] = [];
		const noticeEvents: BotTelemetryEvents["developer_notice"][] = [];

		const i18n = {
			t(key: string, data: Record<string, unknown> = {}) {
				if (key === "viewOn.twitter") return `${data.userName} shared this ${data.kind}`;
				if (key === "promoCaption") return String(data.viewUrl);
				return key;
			},
		};
		const telemetry = {
			event(name: string, attrs: BotTelemetryEvents["developer_notice"]) {
				if (name === "developer_notice") noticeEvents.push(attrs);
			},
		};

		const groupCtx = {
			db,
			chat: { id: -100777, type: "supergroup", title: "Test Chat" },
			from: { id: 42, is_bot: false, first_name: "Alice" },
			i18n,
			telemetry,
			replyWithRichMessage(msg: InputRichMessage) {
				sentGroupHtml.push(msg.html ?? "");
				return Promise.resolve({ message_id: 1 });
			},
		} as unknown as CustomContext;

		expect(
			await downloadMatchedUrl(groupCtx, url, { type: "twitter", match: /x\.com/ }),
		).toEqual(true);
		expect(sentGroupHtml[0]).toContain(
			"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.",
		);
		expect(sentGroupHtml[0]).toContain("<cite>Developer Notice</cite>");
		expect(sentGroupHtml[0]).not.toContain("Dismiss");

		expect(
			await downloadMatchedUrl(groupCtx, url, { type: "twitter", match: /x\.com/ }),
		).toEqual(true);
		expect(sentGroupHtml[1]).not.toContain("Developer Notice");

		const guestSent = await downloadMatchedUrl(
			{
				db,
				chat: { id: 888, type: "private" },
				guestMessage: { message_id: 2 },
				from: { id: 42, is_bot: false, first_name: "Alice" },
				i18n,
				telemetry,
				answerGuestQuery(result: {
					input_message_content?: { rich_message?: InputRichMessageWithoutUpload };
				}) {
					sentGuestHtml.push(result.input_message_content?.rich_message?.html ?? "");
					return Promise.resolve({ inline_message_id: "inl-1" });
				},
			} as unknown as CustomContext,
			url,
			{ type: "twitter", match: /x\.com/ },
		);
		expect(guestSent).toEqual(true);
		expect(sentGuestHtml[0]).toContain(
			"See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.",
		);
		expect(sentGuestHtml[0]).toContain("<cite>Developer Notice</cite>");
		expect(sentGuestHtml[0]).not.toContain("Dismiss");
		expect(notices.size).toEqual(1);
		expect(counters.get(-100777)).toEqual({
			chatId: -100777,
			day: today,
			mediaCount: 2,
		});
		expect(counters.get(888)).toEqual({
			chatId: 888,
			day: today,
			mediaCount: 1,
		});
		expect(noticeEvents.map((e) => `${e.mode}:${e.media_count}`)).toEqual([
			"group:1",
			"guest:1",
		]);
	} finally {
		deleteCachedMedia(url);
	}
});

test("link a flag forces developer notice immediately without incrementing regular counter", async () => {
	const url = "https://x.com/example/status/force-ad-flag";
	setCachedMedia(url, { kind: "image", fileId: "cached-img-force" });
	try {
		const { db, counters, notices } = createFakeDb();
		const sentGroupHtml: string[] = [];
		const sentGuestHtml: string[] = [];
		const noticeEvents: BotTelemetryEvents["developer_notice"][] = [];

		const i18n = {
			t(key: string, data: Record<string, unknown> = {}) {
				if (key === "viewOn.twitter") return `${data.userName} shared this ${data.kind}`;
				if (key === "promoCaption") return String(data.viewUrl);
				return key;
			},
		};
		const telemetry = {
			event(name: string, attrs: BotTelemetryEvents["developer_notice"]) {
				if (name === "developer_notice") noticeEvents.push(attrs);
			},
		};
		const messageWithFlag = {
			text: `${url} a`,
			entities: [{ type: "url", offset: 0, length: url.length }],
		};

		const groupSent = await downloadMatchedUrl(
			{
				db,
				chat: { id: -100999, type: "supergroup", title: "Force Test" },
				from: { id: 42, is_bot: false, first_name: "Alice" },
				msg: messageWithFlag,
				i18n,
				telemetry,
				replyWithRichMessage(msg: InputRichMessage) {
					sentGroupHtml.push(msg.html ?? "");
					return Promise.resolve({ message_id: 1 });
				},
			} as unknown as CustomContext,
			url,
			{ type: "twitter", match: /x\.com/ },
			messageWithFlag,
		);
		expect(groupSent).toEqual(true);
		expect(sentGroupHtml[0]).toContain(
			"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.",
		);
		expect(sentGroupHtml[0]).toContain("<cite>Developer Notice</cite>");
		expect(sentGroupHtml[0]).not.toContain("Dismiss");
		expect(counters.size).toEqual(0);

		const guestSent = await downloadMatchedUrl(
			{
				db,
				chat: { id: 777, type: "private" },
				guestMessage: { message_id: 2 },
				from: { id: 42, is_bot: false, first_name: "Alice" },
				msg: messageWithFlag,
				i18n,
				telemetry,
				answerGuestQuery(result: {
					input_message_content?: { rich_message?: InputRichMessageWithoutUpload };
				}) {
					sentGuestHtml.push(result.input_message_content?.rich_message?.html ?? "");
					return Promise.resolve({ inline_message_id: "inl-force" });
				},
			} as unknown as CustomContext,
			url,
			{ type: "twitter", match: /x\.com/ },
			messageWithFlag,
		);
		expect(guestSent).toEqual(true);
		expect(sentGuestHtml[0]).toContain(
			"See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.",
		);
		expect(sentGuestHtml[0]).toContain("<cite>Developer Notice</cite>");
		expect(sentGuestHtml[0]).not.toContain("Dismiss");
		expect(notices.size).toEqual(1);
		expect(counters.size).toEqual(0);
		expect(noticeEvents.map((e) => `${e.mode}:${e.action}`)).toEqual([
			"group:sent",
			"guest:sent",
		]);
	} finally {
		deleteCachedMedia(url);
	}
});

test("skips automatic notices in group and guest-group chats present in Lifebox SQLite", async () => {
	const dir = mkdtempSync(join(tmpdir(), "umm-lifebox-"));
	const sqlitePath = join(dir, "lifebox.sqlite");
	try {
		const writer = new SqliteDatabase(sqlitePath, { create: true });
		writer.run("PRAGMA journal_mode = WAL");
		writer.run(
			"CREATE TABLE groups (group_id INTEGER PRIMARY KEY, is_channel INTEGER NOT NULL, receive_custom_polls INTEGER NOT NULL, receive_daily_polls INTEGER NOT NULL)",
		);
		writer.run("INSERT INTO groups VALUES (-1001756869879, 0, 1, 1)");
		writer.run("INSERT INTO groups VALUES (-1001710797375, 0, 0, 1)");

		const { db, counters } = createFakeDb();
		const now = new Date("2026-12-06T10:00:00Z");

		const groupRes = await reserveDeveloperNotice(
			{
				chat: { id: -1001756869879, type: "supergroup", title: "Has Lifebox" } as CustomContext["chat"],
				guestMessage: undefined,
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ now, lifeboxSqlitePath: sqlitePath },
		);
		expect(groupRes).toEqual(null);

		const guestGroupRes = await reserveDeveloperNotice(
			{
				chat: { id: -1001710797375, type: "supergroup", title: "Guest Lifebox" } as CustomContext["chat"],
				guestMessage: { message_id: 1 } as CustomContext["guestMessage"],
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ now, lifeboxSqlitePath: sqlitePath },
		);
		expect(guestGroupRes).toEqual(null);
		expect(counters.size).toEqual(0);

		const forcedRes = await reserveDeveloperNotice(
			{
				chat: { id: -1001756869879, type: "supergroup", title: "Has Lifebox" } as CustomContext["chat"],
				guestMessage: undefined,
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ force: true, now, lifeboxSqlitePath: sqlitePath },
		);
		expect(forcedRes?.callbackData).toMatch(/^dn:g:/);

		const targetRes = await reserveDeveloperNotice(
			{
				chat: { id: -1009999999, type: "supergroup", title: "Target Chat" } as CustomContext["chat"],
				guestMessage: undefined,
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ now, lifeboxSqlitePath: sqlitePath },
		);
		expect(targetRes?.callbackData).toMatch(/^dn:g:/);
		expect(targetRes?.appendTo({ html: "<p>Post</p>" }).html).toContain(
			"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.",
		);
		expect(counters.get(-1009999999)?.mediaCount).toEqual(1);

		const guestGroupTargetRes = await reserveDeveloperNotice(
			{
				chat: { id: -1009999998, type: "supergroup", title: "Guest Group" } as CustomContext["chat"],
				guestMessage: { message_id: 1 } as CustomContext["guestMessage"],
				from: { id: 1, is_bot: false, first_name: "A" },
				db,
			},
			{ now, lifeboxSqlitePath: sqlitePath },
		);
		expect(guestGroupTargetRes?.callbackData).toMatch(/^dn:q:/);
		expect(guestGroupTargetRes?.appendTo({ html: "<p>Post</p>" }).html).toContain(
			"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.",
		);

		// Newly added group is picked up after cache TTL expires
		writer.run("INSERT INTO groups VALUES (-1009999999, 0, 0, 1)");
		expect(
			isLifeboxChat(-1009999999, {
				lifeboxSqlitePath: sqlitePath,
				now: now.getTime() + 60_000,
			}),
		).toEqual(false);
		expect(
			isLifeboxChat(-1009999999, {
				lifeboxSqlitePath: sqlitePath,
				now: now.getTime() + 6 * 60_000,
			}),
		).toEqual(true);

		writer.close();

		// Fails closed when database path is missing/unreadable
		clearLifeboxGroupsCache();
		expect(
			isLifeboxChat(-1009999999, {
				lifeboxSqlitePath: join(dir, "missing.sqlite"),
				now: now.getTime(),
			}),
		).toEqual(true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
