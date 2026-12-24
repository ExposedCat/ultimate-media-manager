import { expect, test } from "bun:test";
import { Api, Context } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { openDatabase } from "../src/config/database.ts";
import { settingsController } from "../src/controllers/settings.ts";
import {
	DEFAULT_SETTINGS,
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
