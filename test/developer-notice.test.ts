import { beforeEach, expect, test } from "bun:test";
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
	LIFEBOX_BOT_USERNAME,
	clearDeveloperNoticeCaches,
	isLifeboxMember,
	parseDeveloperNoticeCallback,
	reserveDeveloperNotice,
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
	DeveloperNoticeRecord,
} from "../src/types/database.ts";

function createFakeDb() {
	const counters = new Map<number, number>();
	const notices = new Map<string, DeveloperNoticeRecord>();

	const db = {
		developerNoticeCounter: {
			async findOneAndUpdate(
				filter: { chatId: number },
				update: { $inc: { mediaCount: number } },
			) {
				const next = (counters.get(filter.chatId) ?? 0) + update.$inc.mediaCount;
				counters.set(filter.chatId, next);
				return { value: { chatId: filter.chatId, mediaCount: next } };
			},
			async updateOne(
				filter: { chatId: number },
				update: { $inc: { mediaCount: number } },
			) {
				const current = counters.get(filter.chatId) ?? 0;
				if (current > 0) {
					counters.set(filter.chatId, current + update.$inc.mediaCount);
				}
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

function createFakeApi(options: {
	lifeboxId?: number;
	memberStatus?: "member" | "administrator" | "creator" | "left" | "kicked" | "restricted";
	isRestrictedMember?: boolean;
	failGetChat?: boolean;
	failGetChatMember?: boolean;
} = {}) {
	const calls: { method: string; args: unknown[] }[] = [];
	const api = {
		async getChat(username: string) {
			calls.push({ method: "getChat", args: [username] });
			if (options.failGetChat) throw new Error("getChat failed");
			return { id: options.lifeboxId ?? 5657936284, type: "private" };
		},
		async getChatMember(chatId: number, userId: number) {
			calls.push({ method: "getChatMember", args: [chatId, userId] });
			if (options.failGetChatMember) throw new Error("getChatMember failed");
			const status = options.memberStatus ?? "left";
			return status === "restricted"
				? { status, is_member: options.isRestrictedMember ?? false }
				: { status };
		},
	};
	return { api, calls };
}

beforeEach(() => {
	clearDeveloperNoticeCaches();
});

test("skips private non-guest chats and channels completely", async () => {
	const { db, counters } = createFakeDb();
	const { api, calls } = createFakeApi();

	for (const chatType of ["private", "channel"] as const) {
		const reservation = await reserveDeveloperNotice(
			{
				api: api as unknown as CustomContext["api"],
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
	expect(calls).toEqual([]);
});

test("injects notice on every 30th media in groups without @Lifebox_Robot and emits telemetry", async () => {
	const { db } = createFakeDb();
	const { api, calls } = createFakeApi({ memberStatus: "left" });
	const events: BotTelemetryEvents["developer_notice"][] = [];

	const ctx = {
		api: api as unknown as CustomContext["api"],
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

	for (let i = 1; i < DEVELOPER_NOTICE_INTERVAL; i++) {
		const res = await reserveDeveloperNotice(ctx, { autoEnabled: true });
		expect(res?.callbackData).toEqual(null);
		await res?.commit();
	}
	expect(calls).toEqual([]);
	expect(events).toEqual([]);

	const thirtieth = await reserveDeveloperNotice(ctx, { autoEnabled: true });
	expect(thirtieth?.callbackData).toMatch(/^dn:g:[a-z0-9]+$/);
	expect(calls).toEqual([
		{ method: "getChat", args: [LIFEBOX_BOT_USERNAME] },
		{ method: "getChatMember", args: [-1001, 5657936284] },
	]);

	const appended = thirtieth!.appendTo({ html: "<p>Post</p>" });
	expect(appended.html).toContain(
		"See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.",
	);
	expect(appended.html).toContain(
		`<cite>Developer Notice <tg-button type="callback_data" data="${thirtieth!.callbackData}">Dismiss</tg-button></cite>`,
	);

	await thirtieth!.commit();
	expect(events.length).toEqual(1);
	expect(events[0]).toMatchObject({
		notice: DEVELOPER_NOTICE_ID,
		action: "sent",
		mode: "group",
		chat_id: "-1001",
		chat_type: "supergroup",
		chat_title: "Media Squad",
		user_id: "77",
		media_count: 30,
	});
	expect(typeof events[0].sent_at_ms).toEqual("number");
});

test("skips notice when @Lifebox_Robot is a member or check fails", async () => {
	for (const cfg of [
		{ memberStatus: "member" as const },
		{ memberStatus: "administrator" as const },
		{ memberStatus: "creator" as const },
		{ memberStatus: "restricted" as const, isRestrictedMember: true },
		{ failGetChatMember: true },
		{ failGetChat: true },
	]) {
		clearDeveloperNoticeCaches();
		const { db, counters } = createFakeDb();
		counters.set(-2002, DEVELOPER_NOTICE_INTERVAL - 1);
		const { api } = createFakeApi(cfg);
		const res = await reserveDeveloperNotice(
			{
				api: api as unknown as CustomContext["api"],
				chat: { id: -2002, type: "supergroup", title: "Has Lifebox" } as CustomContext["chat"],
				guestMessage: undefined,
				from: { id: 1, is_bot: false, first_name: "Bob" },
				db,
			},
			{ autoEnabled: true },
		);
		expect(res?.callbackData).toEqual(null);
	}
});

test("caches @Lifebox_Robot membership lookups per chat", async () => {
	const { api, calls } = createFakeApi({ memberStatus: "kicked" });
	expect(await isLifeboxMember(api as unknown as CustomContext["api"], -100)).toEqual(false);
	expect(await isLifeboxMember(api as unknown as CustomContext["api"], -100)).toEqual(false);
	expect(calls.length).toEqual(2);
});

test("rollback decrements counter and cleans up guest notice so failed 30th media retries on next send", async () => {
	const { db, counters, notices } = createFakeDb();
	counters.set(555, DEVELOPER_NOTICE_INTERVAL - 1);
	const { api } = createFakeApi();

	const ctx = {
		api: api as unknown as CustomContext["api"],
		chat: { id: 555, type: "private" } as CustomContext["chat"],
		guestMessage: { message_id: 1 } as CustomContext["guestMessage"],
		from: { id: 9, is_bot: false, first_name: "Guest" },
		db,
	};

	const first = await reserveDeveloperNotice(ctx, { autoEnabled: true });
	expect(first?.callbackData).toMatch(/^dn:q:/);
	await first!.prepare({ html: "<p>Original</p>" });
	expect(notices.size).toEqual(1);

	await first!.rollback();
	expect(counters.get(555)).toEqual(DEVELOPER_NOTICE_INTERVAL - 1);
	expect(notices.size).toEqual(0);

	const second = await reserveDeveloperNotice(ctx, { autoEnabled: true });
	expect(second?.callbackData).toMatch(/^dn:q:/);
	expect(counters.get(555)).toEqual(DEVELOPER_NOTICE_INTERVAL);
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
		html: '<video src="tg://video?id=media_0"/>\n<p>Credit</p>',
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

	expect(inlineEdits).toEqual([{ id: "inline-msg-42", content: cleanMessage }]);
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

test("downloadMatchedUrl does not auto-inject developer notice while auto is disabled", async () => {
	const url = "https://x.com/example/status/dev-notice-e2e";
	setCachedMedia(url, { kind: "image", fileId: "cached-img-1" });
	try {
		const { db, counters, notices } = createFakeDb();
		counters.set(-100777, DEVELOPER_NOTICE_INTERVAL - 1);
		counters.set(888, DEVELOPER_NOTICE_INTERVAL - 1);
		const { api, calls } = createFakeApi({ memberStatus: "left" });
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

		const groupSent = await downloadMatchedUrl(
			{
				api,
				db,
				chat: { id: -100777, type: "supergroup", title: "Test Chat" },
				from: { id: 42, is_bot: false, first_name: "Alice" },
				i18n,
				telemetry,
				replyWithRichMessage(msg: InputRichMessage) {
					sentGroupHtml.push(msg.html ?? "");
					return Promise.resolve({ message_id: 1 });
				},
			} as unknown as CustomContext,
			url,
			{ type: "twitter", match: /x\.com/ },
		);
		expect(groupSent).toEqual(true);
		expect(sentGroupHtml[0]).not.toContain("Developer Notice");

		const guestSent = await downloadMatchedUrl(
			{
				api,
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
		expect(sentGuestHtml[0]).not.toContain("Developer Notice");
		expect(notices.size).toEqual(0);
		expect(counters.get(-100777)).toEqual(DEVELOPER_NOTICE_INTERVAL - 1);
		expect(counters.get(888)).toEqual(DEVELOPER_NOTICE_INTERVAL - 1);
		expect(calls).toEqual([]);
		expect(noticeEvents).toEqual([]);
	} finally {
		deleteCachedMedia(url);
	}
});

test("link a flag forces developer notice immediately without incrementing regular counter", async () => {
	const url = "https://x.com/example/status/force-ad-flag";
	setCachedMedia(url, { kind: "image", fileId: "cached-img-force" });
	try {
		const { db, counters, notices } = createFakeDb();
		const { api, calls } = createFakeApi({ memberStatus: "member" });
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
				api,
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
		expect(sentGroupHtml[0]).toContain("<cite>Developer Notice <tg-button");
		expect(counters.size).toEqual(0);
		expect(calls).toEqual([]);

		const guestSent = await downloadMatchedUrl(
			{
				api,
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
		expect(sentGuestHtml[0]).toContain("<cite>Developer Notice <tg-button");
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
