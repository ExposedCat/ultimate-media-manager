import { expect, test } from "bun:test";
import { Api, Bot, Context } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { setupControllers } from "../src/config/bot.ts";
import { openDatabase } from "../src/config/database.ts";
import { settingsController } from "../src/controllers/settings.ts";
import {
	DEFAULT_SETTINGS,
	getChat,
	getOrCreateChat,
	getUserSettings,
} from "../src/services/chat.ts";
import {
	responseSlideshowDelay,
	slideshowDelay,
} from "../src/services/slideshow.ts";
import type { CustomContext } from "../src/types/context.ts";
import type { Settings } from "../src/types/database.ts";
import { BOT_USER } from "./helpers.ts";

function createSettingsFixture(
	command: string,
	scope: "private" | "group" = "private",
	failWrite = false,
) {
	const db = openDatabase(":memory:");
	const initialSettings = { ...DEFAULT_SETTINGS, slideshowDelay: 5 };
	db.sqlite
		.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
		.run(-42, "Group", JSON.stringify(initialSettings));
	db.sqlite
		.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
		.run(42, JSON.stringify(initialSettings));
	if (failWrite) {
		const origPrepare = db.sqlite.prepare.bind(db.sqlite);
		db.sqlite.prepare = ((sql: string) => {
			const stmt = origPrepare(sql);
			if (sql.startsWith("UPDATE ")) {
				stmt.run = (() => {
					throw new Error("database unavailable");
				}) as typeof stmt.run;
			}
			return stmt;
		}) as typeof db.sqlite.prepare;
	}

	const extras: unknown[] = [];
	const replies: { key: string; options: string }[] = [];
	const ctx = new Context(
		{
			update_id: 1,
			message: {
				message_id: 1,
				date: 0,
				chat:
					scope === "private"
						? { id: 42, type: "private", first_name: "User" }
						: { id: -42, type: "group", title: "Group" },
				from: { id: 42, is_bot: false, first_name: "User" },
				text: command,
				entities: [
					{
						type: "bot_command",
						offset: 0,
						length: command.split(/\s+/)[0].length,
					},
				],
			},
		},
		new Api("test"),
		BOT_USER,
	) as CustomContext;
	ctx.db = db;
	ctx.objects = {
		chat:
			scope === "group"
				? {
						chatId: -42,
						title: "Group",
						settings: { ...initialSettings },
					}
				: null,
		user:
			scope === "private"
				? { userId: 42, settings: { ...initialSettings } }
				: null,
		guestReceiverUser: null,
		guestSenderUser: null,
	};
	Object.assign(ctx, {
		i18n: {
			t: (
				key: string,
				values?: { options?: string; languages?: string },
			) => {
				if (key === "settings")
					return `<h2>Chat settings</h2>${values?.options}`;
				if (key === "languagesLine")
					return `Languages: ${values?.languages} /lang`;
				if (key === "enabled") return "Enabled";
				if (key === "disabled") return "Disabled";
				return key;
			},
		},
	});
	ctx.text = ((
		key: string,
		values?: { options?: string; languages?: string },
		extra?: unknown,
	) => {
		extras.push(extra);
		replies.push({ key, options: values?.options ?? values?.languages ?? "" });
		return Promise.resolve(ctx.message);
	}) as CustomContext["text"];
	ctx.replyWithRichMessage = ((message: InputRichMessage, extra?: unknown) => {
		extras.push(extra);
		replies.push({ key: "settings", options: message.html ?? "" });
		return Promise.resolve(ctx.message);
	}) as CustomContext["replyWithRichMessage"];

	const readPersisted = (): Settings => {
		const row =
			scope === "private"
				? db.sqlite
						.query<{ settings: string }, [number]>(
							"SELECT settings FROM user_settings WHERE user_id = ?",
						)
						.get(42)
				: db.sqlite
						.query<{ settings: string }, [number]>(
							"SELECT settings FROM chats WHERE chat_id = ?",
						)
						.get(-42);
		return JSON.parse(row!.settings) as Settings;
	};

	return { db, ctx, replies, extras, readPersisted };
}

function createCallbackFixture(
	data: string,
	scope: "private" | "group" = "private",
	failWrite = false,
) {
	const base = createSettingsFixture("/settings", scope, failWrite);
	const ctx = new Context(
		{
			update_id: 2,
			callback_query: {
				id: "settings-click",
				chat_instance: "test",
				data,
				from: { id: 42, is_bot: false, first_name: "User" },
				message: { ...base.ctx.message!, from: base.ctx.me },
			},
		},
		base.ctx.api,
		base.ctx.me,
	) as CustomContext;
	Object.assign(ctx, {
		db: base.ctx.db,
		objects: base.ctx.objects,
		i18n: base.ctx.i18n,
		text: base.ctx.text,
		replyWithRichMessage: base.ctx.replyWithRichMessage,
	});
	const edits: InputRichMessage[] = [];
	const answers: unknown[] = [];
	ctx.editMessageText = async (message) => {
		if (typeof message === "string") throw new Error("Expected rich settings");
		edits.push(message);
		return true;
	};
	ctx.answerCallbackQuery = async (answer) => {
		answers.push(answer);
		return true;
	};
	return { ...base, ctx, edits, answers };
}

test("settings renders toggle buttons and slideshow delay choices", async () => {
	const { db, ctx, replies } = createSettingsFixture("/settings");
	try {
		await settingsController.middleware()(ctx, () => Promise.resolve());
		const html = replies[0].options;
		expect((html.match(/data="settings:toggle:/g) ?? []).length).toEqual(10);
		expect(html).toContain('data="settings:delay:5">5s</tg-button>');
		expect(html).toContain('data="settings:toggle:clip"');
	} finally {
		db.close();
	}
});

test("boolean toggles persist in both private and group scopes and update the message", async () => {
	for (const scope of ["private", "group"] as const) {
		for (const [id, key] of [
			["clp", "cleanup"],
			["cpr", "captionReddit"],
			["clip", "youtubeClip"],
		] as const) {
			const { db, ctx, edits, answers, readPersisted } = createCallbackFixture(
				`settings:toggle:${id}`,
				scope,
			);
			try {
				for (const enabled of [false, true]) {
					await settingsController.middleware()(ctx, () => Promise.resolve());
					expect(readPersisted()[key]).toEqual(enabled);
					expect(edits.at(-1)?.html ?? "").toContain(
						`data="settings:toggle:${id}">${enabled ? "Enabled" : "Disabled"}`,
					);
				}
				expect(answers).toHaveLength(2);
			} finally {
				db.close();
			}
		}
	}
});

test("slideshow toggle and delay selection persist and refresh UI", async () => {
	const toggle = createCallbackFixture("settings:toggle:sld");
	try {
		for (const expected of [0, 1]) {
			await settingsController.middleware()(toggle.ctx, () => Promise.resolve());
			expect(responseSlideshowDelay(toggle.ctx)).toEqual(expected);
			expect(toggle.readPersisted().slideshowDelay).toEqual(expected);
			expect(
				(toggle.edits.at(-1)?.html ?? "").includes("settings:delay:"),
			).toEqual(expected > 0);
		}
	} finally {
		toggle.db.close();
	}

	for (const seconds of [0, 3, 10]) {
		const { db, ctx, readPersisted } = createCallbackFixture(
			`settings:delay:${seconds}`,
			"group",
		);
		try {
			await settingsController.middleware()(ctx, () => Promise.resolve());
			expect(responseSlideshowDelay(ctx)).toEqual(seconds);
			expect(readPersisted().slideshowDelay).toEqual(seconds);
		} finally {
			db.close();
		}
	}
});

test("malformed callback data is rejected without modifying settings", async () => {
	for (const data of [
		"settings:toggle:missing",
		"settings:delay:11",
		"settings:delay:-1",
		"settings:toggle:clp:extra",
	]) {
		const { db, ctx, edits, answers, readPersisted } =
			createCallbackFixture(data);
		try {
			await settingsController.middleware()(ctx, () => Promise.resolve());
			expect(readPersisted().slideshowDelay).toEqual(5);
			expect(edits).toEqual([]);
			expect(answers).toEqual([
				{ text: "settingsInvalidButton", show_alert: true },
			]);
		} finally {
			db.close();
		}
	}
});

test("callback failures distinguish write failures from refresh failures and ignore unchanged message", async () => {
	const failedSave = createCallbackFixture("settings:toggle:sld", "private", true);
	try {
		await settingsController.middleware()(failedSave.ctx, () => Promise.resolve());
		expect(responseSlideshowDelay(failedSave.ctx)).toEqual(5);
		expect(failedSave.answers).toEqual([
			{ text: "settingsUpdateFailed", show_alert: true },
		]);
	} finally {
		failedSave.db.close();
	}

	const failedEdit = createCallbackFixture("settings:toggle:sld");
	try {
		failedEdit.ctx.editMessageText = () =>
			Promise.reject(new Error("message deleted"));
		await settingsController.middleware()(failedEdit.ctx, () => Promise.resolve());
		expect(responseSlideshowDelay(failedEdit.ctx)).toEqual(0);
		expect(failedEdit.answers).toEqual([
			{ text: "settingsRefreshFailed", show_alert: true },
		]);
	} finally {
		failedEdit.db.close();
	}

	const unchanged = createCallbackFixture("settings:delay:5");
	try {
		unchanged.ctx.editMessageText = () =>
			Promise.reject(new Error("Bad Request: message is not modified"));
		await settingsController.middleware()(unchanged.ctx, () => Promise.resolve());
		expect(unchanged.answers).toEqual([undefined]);
	} finally {
		unchanged.db.close();
	}
});

test("partial stored settings inherit defaults and reject invalid slideshow delays", () => {
	const db = openDatabase(":memory:");
	try {
		db.sqlite
			.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
			.run(-42, "Old", JSON.stringify({ cleanup: false }));
		db.sqlite
			.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
			.run(42, JSON.stringify({ cleanup: false }));
		expect(getOrCreateChat({ db, chatId: -42, title: "Old" }).settings).toEqual(
			{ ...DEFAULT_SETTINGS, cleanup: false },
		);
		expect(getUserSettings({ db, userId: 42 })?.settings).toEqual({
			...DEFAULT_SETTINGS,
			cleanup: false,
		});
		for (const value of [undefined, -1, 11, 1.5, Number.NaN]) {
			expect(slideshowDelay({ slideshowDelay: value })).toEqual(1);
		}
	} finally {
		db.close();
	}
});

test("guest slideshow settings prefer receiver, then sender, then default", () => {
	const ctx = {
		guestMessage: {},
		chat: { type: "private" },
		objects: {
			guestReceiverUser: {
				settings: { ...DEFAULT_SETTINGS, slideshowDelay: 0 },
			},
			guestSenderUser: { settings: { ...DEFAULT_SETTINGS, slideshowDelay: 8 } },
		},
	} as unknown as CustomContext;
	expect(responseSlideshowDelay(ctx)).toEqual(0);
	ctx.objects.guestReceiverUser = null;
	expect(responseSlideshowDelay(ctx)).toEqual(8);
	ctx.objects.guestSenderUser = null;
	expect(responseSlideshowDelay(ctx)).toEqual(1);
});

test("group settings and callbacks target ephemeral messages", async () => {
	for (const command of ["/settings", "/lang"]) {
		const { db, ctx, extras } = createSettingsFixture(command, "group");
		try {
			Object.assign(ctx.message!, { message_id: 0, ephemeral_message_id: 17 });
			await settingsController.middleware()(ctx, () => Promise.resolve());
			expect(extras[0]).toEqual({
				reply_parameters: { ephemeral_message_id: 17 },
				ephemeral_message_parameters: { receiver_user_id: 42 },
			});
		} finally {
			db.close();
		}
	}

	const { db, ctx, edits, answers } = createCallbackFixture(
		"settings:delay:3",
		"group",
	);
	try {
		Object.assign(ctx.callbackQuery!.message!, {
			message_id: 0,
			ephemeral_message_id: 17,
		});
		let ephemeralEdit = false;
		ctx.editEphemeralMessageText = (async (message: InputRichMessage) => {
			ephemeralEdit = true;
			expect(message.html ?? "").toContain('data="settings:delay:3"');
			return true;
		}) as CustomContext["editEphemeralMessageText"];
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(ephemeralEdit).toEqual(true);
		expect(edits).toEqual([]);
		expect(answers).toEqual([undefined]);
	} finally {
		db.close();
	}
});

test("/lang replaces, normalizes, deduplicates, and rejects invalid lists", async () => {
	for (const scope of ["group", "private"] as const) {
		const { db, ctx, replies, readPersisted } = createSettingsFixture(
			"/lang@MediaViewApp RU, en,ru",
			scope,
		);
		try {
			await settingsController.middleware()(ctx, () => Promise.resolve());
			expect(readPersisted().languages).toEqual(["ru", "en"]);
			expect(replies[0]).toEqual({ key: "languagesNotice", options: "ru, en" });
		} finally {
			db.close();
		}
	}

	for (const command of ["/lang", "/lang en,", "/lang <b>", "/lang en ru"]) {
		const { db, ctx, replies, readPersisted } = createSettingsFixture(command);
		try {
			await settingsController.middleware()(ctx, () => Promise.resolve());
			expect(readPersisted().languages).toEqual(["en"]);
			expect(replies[0].key).toEqual(
				command === "/lang" ? "languagesNotice" : "languagesInvalid",
			);
		} finally {
			db.close();
		}
	}

	const failed = createSettingsFixture("/lang ru", "group", true);
	try {
		await settingsController.middleware()(failed.ctx, () => Promise.resolve());
		expect(failed.ctx.objects.chat?.settings.languages).toEqual(["en"]);
		expect(failed.replies[0].key).toEqual("settingsUpdateFailed");
	} finally {
		failed.db.close();
	}
});

test("private guest /settings and /lang target the caller and lock inline callbacks to the owner", async () => {
	const db = openDatabase(":memory:");
	const receiverSettings = { ...DEFAULT_SETTINGS, slideshowDelay: 9, languages: ["ja"] };
	db.sqlite
		.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
		.run(99, JSON.stringify(receiverSettings));

	const i18n = {
		t: (key: string, values?: { options?: string; languages?: string }) => {
			if (key === "settings") return `<h2>Chat settings</h2>${values?.options}`;
			if (key === "languagesLine") return `Languages: ${values?.languages} /lang`;
			if (key === "languagesNotice") return `Enabled: ${values?.languages}`;
			if (key === "enabled") return "Enabled";
			if (key === "disabled") return "Disabled";
			return key;
		},
	};

	const runGuestText = async (
		text: string,
		replyToUrl?: string,
	): Promise<{ guestResults: Record<string, unknown>[]; bot: Bot<CustomContext> }> => {
		const guestResults: Record<string, unknown>[] = [];
		const mentionLength = BOT_USER.username.length + 1;
		const ctx = new Context(
			{
				update_id: 1,
				guest_message: {
					message_id: 10,
					date: 0,
					guest_query_id: "gq-1",
					chat: { id: 99, type: "private", first_name: "Receiver" },
					from: { id: 42, is_bot: false, first_name: "Caller" },
					text,
					entities: [{ type: "mention", offset: 0, length: mentionLength }],
					...(replyToUrl && {
						reply_to_message: {
							message_id: 9,
							date: 0,
							chat: { id: 99, type: "private", first_name: "Receiver" },
							from: { id: 99, is_bot: false, first_name: "Receiver" },
							reply_to_message: undefined,
							text: replyToUrl,
							entities: [{ type: "url", offset: 0, length: replyToUrl.length }],
						},
					}),
				},
			},
			new Api("test"),
			BOT_USER,
		) as CustomContext;
		ctx.db = db;
		ctx.objects = {
			chat: null,
			user: null,
			guestReceiverUser: getUserSettings({ db, userId: 99 }),
			guestSenderUser: getUserSettings({ db, userId: 42 }),
		};
		Object.assign(ctx, {
			i18n,
			answerGuestQuery(result: Record<string, unknown>) {
				guestResults.push(result);
				return Promise.resolve({ inline_message_id: "inline-guest-1" });
			},
		});
		const bot = new Bot<CustomContext>("test");
		setupControllers(bot);
		await bot.middleware()(ctx, () => Promise.resolve());
		return { guestResults, bot };
	};

	try {
		const { guestResults: settingsRes } = await runGuestText(
			`@${BOT_USER.username} /settings`,
			"https://x.com/example/status/should-not-download",
		);
		expect(settingsRes).toHaveLength(1);
		const settingsHtml =
			(
				settingsRes[0].input_message_content as {
					rich_message?: InputRichMessage;
				}
			).rich_message?.html ?? "";
		expect(settingsHtml).toContain('data="settings:u:42:toggle:clp"');
		expect(settingsHtml).toContain('data="settings:u:42:delay:1">1s</tg-button>');
		expect(getUserSettings({ db, userId: 99 })?.settings).toEqual(receiverSettings);

		const runInlineCallback = async (clickerId: number, data: string) => {
			const edits: InputRichMessage[] = [];
			const answers: unknown[] = [];
			const ctx = new Context(
				{
					update_id: 2,
					callback_query: {
						id: "cb-guest",
						inline_message_id: "inline-guest-1",
						chat_instance: "inst-1",
						data,
						from: { id: clickerId, is_bot: false, first_name: "Clicker" },
					},
				},
				new Api("test"),
				BOT_USER,
			) as CustomContext;
			ctx.db = db;
			ctx.objects = {
				chat: null,
				user: null,
				guestReceiverUser: null,
				guestSenderUser: null,
			};
			Object.assign(ctx, { i18n });
			ctx.editMessageText = (async (message: string | InputRichMessage) => {
				if (typeof message === "string") throw new Error("Expected rich settings");
				edits.push(message);
				return true;
			}) as CustomContext["editMessageText"];
			ctx.answerCallbackQuery = (async (answer?: unknown) => {
				answers.push(answer);
				return true;
			}) as CustomContext["answerCallbackQuery"];
			await settingsController.middleware()(ctx, () => Promise.resolve());
			return { edits, answers };
		};

		const rejected = await runInlineCallback(99, "settings:u:42:toggle:clp");
		expect(rejected.edits).toEqual([]);
		expect(rejected.answers).toEqual([
			{ text: "settingsOwnerOnly", show_alert: true },
		]);
		expect(getUserSettings({ db, userId: 42 })?.settings.cleanup).toEqual(true);

		const accepted = await runInlineCallback(42, "settings:u:42:delay:4");
		expect(accepted.answers).toEqual([undefined]);
		expect(accepted.edits).toHaveLength(1);
		expect(accepted.edits[0].html ?? "").toContain('data="settings:u:42:delay:4"');
		expect(getUserSettings({ db, userId: 42 })?.settings.slideshowDelay).toEqual(4);
		expect(getUserSettings({ db, userId: 99 })?.settings.slideshowDelay).toEqual(9);

		const { guestResults: langRes } = await runGuestText(
			`@${BOT_USER.username} /lang ru, en`,
			"https://x.com/example/status/should-not-download",
		);
		expect(langRes).toHaveLength(1);
		expect(
			(langRes[0].input_message_content as { message_text?: string })
				.message_text,
		).toEqual("Enabled: ru, en");
		expect(getUserSettings({ db, userId: 42 })?.settings.languages).toEqual([
			"ru",
			"en",
		]);
		expect(getUserSettings({ db, userId: 99 })?.settings.languages).toEqual([
			"ja",
		]);
	} finally {
		db.close();
	}
});

test("group guest /settings and /lang persist to chat settings and support inline callbacks", async () => {
	const db = openDatabase(":memory:");
	const group = getOrCreateChat({ db, chatId: -10077, title: "Guest Group" });
	const i18n = {
		t: (key: string, values?: { options?: string; languages?: string }) => {
			if (key === "settings") return `<h2>Chat settings</h2>${values?.options}`;
			if (key === "languagesLine") return `Languages: ${values?.languages} /lang`;
			if (key === "languagesNotice") return `Enabled: ${values?.languages}`;
			if (key === "enabled") return "Enabled";
			if (key === "disabled") return "Disabled";
			return key;
		},
	};

	try {
		const guestResults: Record<string, unknown>[] = [];
		const text = `@${BOT_USER.username} /settings`;
		const ctx = new Context(
			{
				update_id: 1,
				guest_message: {
					message_id: 10,
					date: 0,
					guest_query_id: "gq-group",
					chat: { id: -10077, type: "supergroup", title: "Guest Group" },
					from: { id: 42, is_bot: false, first_name: "User" },
					text,
					entities: [
						{ type: "mention", offset: 0, length: BOT_USER.username.length + 1 },
					],
				},
			},
			new Api("test"),
			BOT_USER,
		) as CustomContext;
		ctx.db = db;
		ctx.objects = {
			chat: group,
			user: null,
			guestReceiverUser: null,
			guestSenderUser: null,
		};
		Object.assign(ctx, {
			i18n,
			answerGuestQuery(result: Record<string, unknown>) {
				guestResults.push(result);
				return Promise.resolve({ inline_message_id: "inline-group-1" });
			},
		});
		await settingsController.middleware()(ctx, () => Promise.resolve());
		const html =
			(
				guestResults[0].input_message_content as {
					rich_message?: InputRichMessage;
				}
			).rich_message?.html ?? "";
		expect(html).toContain('data="settings:c:-10077:toggle:clp"');

		const edits: InputRichMessage[] = [];
		const cbCtx = new Context(
			{
				update_id: 2,
				callback_query: {
					id: "cb-group",
					inline_message_id: "inline-group-1",
					chat_instance: "inst-group",
					data: "settings:c:-10077:toggle:clp",
					from: { id: 77, is_bot: false, first_name: "Member" },
				},
			},
			new Api("test"),
			BOT_USER,
		) as CustomContext;
		cbCtx.db = db;
		cbCtx.objects = {
			chat: null,
			user: null,
			guestReceiverUser: null,
			guestSenderUser: null,
		};
		Object.assign(cbCtx, { i18n });
		cbCtx.editMessageText = (async (message: string | InputRichMessage) => {
			if (typeof message === "string") throw new Error("Expected rich settings");
			edits.push(message);
			return true;
		}) as CustomContext["editMessageText"];
		cbCtx.answerCallbackQuery = (async () => true) as CustomContext["answerCallbackQuery"];
		await settingsController.middleware()(cbCtx, () => Promise.resolve());

		expect(getChat({ db, chatId: -10077 })?.settings.cleanup).toEqual(false);
		expect(edits[0].html ?? "").toContain(
			'data="settings:c:-10077:toggle:clp">Disabled',
		);
	} finally {
		db.close();
	}
});
