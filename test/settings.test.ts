import { expect, test } from "bun:test";
import { Api, Context } from "grammy";
import type { InputRichMessage } from "grammy/types";
import { openDatabase } from "../src/config/database.ts";
import { APP_ENV } from "../src/config/env.ts";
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
import type { Database, Settings } from "../src/types/database.ts";

function settingsContext(
	command: string,
	scope: "private" | "group" = "private",
	failWrite = false,
) {
	const extras: unknown[] = [];
	const writes: { collection: string; id: number; settings: Settings }[] = [];
	const replies: { key: string; options: string }[] = [];
	const db = openDatabase(":memory:");
	const initialSettings = { ...DEFAULT_SETTINGS, slideshowDelay: 5 };
	db.sqlite
		.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
		.run(-42, "Group", JSON.stringify(initialSettings));
	db.sqlite
		.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
		.run(42, JSON.stringify(initialSettings));
	const originalPrepare = db.sqlite.prepare.bind(db.sqlite);
	db.sqlite.prepare = ((sql: string) => {
		const stmt = originalPrepare(sql);
		if (sql.startsWith("UPDATE chats SET settings")) {
			const originalRun = stmt.run.bind(stmt);
			stmt.run = ((settingsJson: string, chatId: number) => {
				if (failWrite) throw new Error("database unavailable");
				writes.push({
					collection: "chat",
					id: chatId,
					settings: JSON.parse(settingsJson) as Settings,
				});
				return originalRun(settingsJson, chatId);
			}) as typeof stmt.run;
		} else if (sql.startsWith("UPDATE user_settings SET settings")) {
			const originalRun = stmt.run.bind(stmt);
			stmt.run = ((settingsJson: string, userId: number) => {
				if (failWrite) throw new Error("database unavailable");
				writes.push({
					collection: "user",
					id: userId,
					settings: JSON.parse(settingsJson) as Settings,
				});
				return originalRun(settingsJson, userId);
			}) as typeof stmt.run;
		}
		return stmt;
	}) as typeof db.sqlite.prepare;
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
		{
			id: 99,
			is_bot: true,
			first_name: "Bot",
			username: "slider_test_bot",
			can_join_groups: true,
			can_read_all_group_messages: true,
			supports_inline_queries: false,
			can_connect_to_business: false,
			has_main_web_app: false,
			has_topics_enabled: false,
			allows_users_to_create_topics: false,
			can_manage_bots: false,
			supports_join_request_queries: false,
		},
	) as CustomContext;
	ctx.db = db;
	ctx.objects = {
		chat:
			scope === "group"
				? {
						chatId: -42,
						title: "Group",
						settings: { ...DEFAULT_SETTINGS, slideshowDelay: 5 },
					}
				: null,
		user:
			scope === "private"
				? { userId: 42, settings: { ...DEFAULT_SETTINGS, slideshowDelay: 5 } }
				: null,
		guestReceiverUser: null,
		guestSenderUser: null,
	};
	Object.assign(ctx, {
		i18n: {
			t: (
				key: string,
				values?: { seconds?: number; options?: string; languages?: string },
			) => {
				if (key === "settings")
					return `<h2>Chat settings</h2>${values?.options}`;
				if (key === "languagesLine")
					return `Languages: ${values?.languages} /lang`;
				if (key === "languagesNotice")
					return `Use /lang [lang1],[lang2],... to set allowed languages. Each call overrides list entirely.\nEnabled: ${values?.languages}`;
				if (key === "enabled") return "Enabled";
				if (key === "disabled") return "Disabled";
				return values?.seconds !== undefined
					? `${key} ${values.seconds}s`
					: key;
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
	return { ctx, writes, replies, extras };
}

function callbackContext(
	data: string,
	scope: "private" | "group" = "private",
	failWrite = false,
) {
	const base = settingsContext("/settings", scope, failWrite);
	const message = base.ctx.message;
	if (!message) throw new Error("Missing test message");
	const ctx = new Context(
		{
			update_id: 2,
			callback_query: {
				id: "settings-click",
				chat_instance: "test",
				data,
				from: { id: 42, is_bot: false, first_name: "User" },
				message: { ...message, from: base.ctx.me },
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

test("settings show status buttons and delay choices without command links", async () => {
	const { ctx, replies } = settingsContext("/settings");
	await settingsController.middleware()(ctx, () => Promise.resolve());
	const html = replies[0].options;
	expect(html.includes("/set_")).toEqual(false);
	expect((html.match(/data="settings:toggle:/g) ?? []).length).toEqual(10);
	expect(html).toContain('<p>option.cleanup <tg-button type="callback_data" style="success" data="settings:toggle:clp">Enabled</tg-button></p>');
	expect(html.includes("settings:toggle:err")).toEqual(false);
	expect(html).toContain('style="primary" data="settings:delay:5">5s</tg-button>');
	expect(html).toContain('<p>option.youtubeClip <tg-button type="callback_data" style="success" data="settings:toggle:clip">Enabled</tg-button></p>');
	expect(html.includes("settings:clip:")).toEqual(false);
	expect((html.match(/<tg-button-row>/g) ?? []).length).toEqual(2);
	expect(html).toContain('<p>option.slideshow <tg-button type="callback_data" style="success" data="settings:toggle:sld">Enabled</tg-button></p>\n<tg-button-row>');
	for (let seconds = 1; seconds <= 10; seconds++)
		expect(html).toContain(`data="settings:delay:${seconds}">${seconds}s</tg-button>`);
});

test("status clicks persist each boolean setting and update the original message in both directions", async () => {
	for (const scope of ["private", "group"] as const) {
		for (const [id, key] of [
			["clp", "cleanup"],
			["cpr", "captionReddit"],
			["cpsc", "captionSoundcloud"],
			["cpig", "captionInstagram"],
			["cptt", "captionTiktok"],
			["cptw", "captionTwitter"],
			["cpyt", "captionYoutube"],
			["cppn", "captionPinterest"],
			["clip", "youtubeClip"],
		]) {
			const { ctx, writes, replies, edits, answers } = callbackContext(
				`settings:toggle:${id}`,
				scope,
			);
			for (const enabled of [false, true]) {
				await settingsController.middleware()(ctx, () => Promise.resolve());
				expect(writes.at(-1)?.collection).toEqual(
					scope === "private" ? "user" : "chat",
				);
				expect(writes.at(-1)?.id).toEqual(scope === "private" ? 42 : -42);
				expect(writes.at(-1)?.settings[key as keyof Settings]).toEqual(enabled);
				expect(edits.at(-1)?.html ?? "").toContain(`style="${enabled ? "success" : "danger"}" data="settings:toggle:${id}">${enabled ? "Enabled" : "Disabled"}`);
			}
			expect(answers.length).toEqual(2);
			expect(replies).toEqual([]);
		}
	}
});

test("slideshow clicks toggle off/default on and select any valid delay", async () => {
	const toggle = callbackContext("settings:toggle:sld");
	for (const expected of [0, 1]) {
		await settingsController.middleware()(toggle.ctx, () => Promise.resolve());
		expect(responseSlideshowDelay(toggle.ctx)).toEqual(expected);
		expect((toggle.edits.at(-1)?.html ?? "").includes("settings:delay:")).toEqual(expected > 0);
		expect(toggle.writes.at(-1)?.settings.slideshowDelay).toEqual(expected);
	}
	for (let seconds = 0; seconds <= 10; seconds++) {
		const { ctx, edits, answers } = callbackContext(
			`settings:delay:${seconds}`,
			"group",
		);
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(responseSlideshowDelay(ctx)).toEqual(seconds);
		expect(edits[0].html ?? "").toContain(`style="${seconds ? "success" : "danger"}" data="settings:toggle:sld">${seconds ? "Enabled" : "Disabled"}`);
		expect(answers.length).toEqual(1);
	}
});

test("Show errors is visible only to ADMIN_ID without an admin-only suffix", async () => {
	const originalAdmin = APP_ENV.ADMIN_ID;
	try {
		for (const scope of ["private", "group"] as const) {
			for (const admin of [undefined, "7", "42"]) {
				APP_ENV.ADMIN_ID = admin;
				const { ctx, replies } = settingsContext("/settings", scope);
				await settingsController.middleware()(ctx, () => Promise.resolve());
				const html = replies[0].options;
				expect(html.includes("option.errors")).toEqual(admin === "42");
				expect(html.includes("settings:toggle:err")).toEqual(admin === "42");
				expect(html.includes("adminOnly")).toEqual(false);
				expect(html.includes(" · ")).toEqual(false);
			}
		}
	} finally {
		APP_ENV.ADMIN_ID = originalAdmin;
	}
});

test("admin-only settings check the clicking user", async () => {
	const originalAdmin = APP_ENV.ADMIN_ID;
	try {
		APP_ENV.ADMIN_ID = "7";
		const denied = callbackContext("settings:toggle:err", "group");
		await settingsController.middleware()(denied.ctx, () => Promise.resolve());
		expect(denied.writes).toEqual([]);
		expect(denied.edits).toEqual([]);
		expect(denied.answers).toEqual([
			{ text: "optionAdminOnly", show_alert: true },
		]);
		APP_ENV.ADMIN_ID = "42";
		const allowed = callbackContext("settings:toggle:err", "group");
		await settingsController.middleware()(allowed.ctx, () => Promise.resolve());
		expect(allowed.writes[0].settings.errors).toEqual(true);
	} finally {
		APP_ENV.ADMIN_ID = originalAdmin;
	}
});

test("malformed callback values are acknowledged without changing settings", async () => {
	for (const data of [
		"settings:toggle:missing",
		"settings:delay:11",
		"settings:delay:-1",
		"settings:delay:1.5",
		"settings:delay:01",
		"settings:toggle:clp:extra",
		"settings:clip:unit:s",
		"settings:clip:unit:h",
		"settings:clip:before:1",
		"settings:clip:after:30",
		"settings:clip:after:0",
		"settings:clip:after:01",
		"settings:clip:after:-1",
	]) {
		const { ctx, writes, edits, answers } = callbackContext(data);
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(writes).toEqual([]);
		expect(edits).toEqual([]);
		expect(answers).toEqual([
			{ text: "settingsInvalidButton", show_alert: true },
		]);
	}
});

test("callback failures distinguish unsaved settings from failed message refreshes", async () => {
	const failedSave = callbackContext("settings:toggle:sld", "private", true);
	await settingsController.middleware()(failedSave.ctx, () =>
		Promise.resolve(),
	);
	expect(responseSlideshowDelay(failedSave.ctx)).toEqual(5);
	expect(failedSave.edits).toEqual([]);
	expect(failedSave.answers).toEqual([
		{ text: "settingsUpdateFailed", show_alert: true },
	]);
	const failedEdit = callbackContext("settings:toggle:sld");
	failedEdit.ctx.editMessageText = () =>
		Promise.reject(new Error("message deleted"));
	await settingsController.middleware()(failedEdit.ctx, () =>
		Promise.resolve(),
	);
	expect(responseSlideshowDelay(failedEdit.ctx)).toEqual(0);
	expect(failedEdit.answers).toEqual([
		{ text: "settingsRefreshFailed", show_alert: true },
	]);
});

test("selecting the current delay acknowledges Telegram's unchanged-message response", async () => {
	const { ctx, writes, answers } = callbackContext("settings:delay:5");
	ctx.editMessageText = () =>
		Promise.reject(new Error("Bad Request: message is not modified"));
	await settingsController.middleware()(ctx, () => Promise.resolve());
	expect(writes).toEqual([]);
	expect(answers).toEqual([undefined]);
});

test("slideshow commands persist on/off and every allowed delay in groups and private chats", async () => {
	for (const scope of ["private", "group"] as const) {
		for (const [command, expected] of [
			["on", 1],
			["off", 0],
			...Array.from(
				{ length: 11 },
				(_, value) => [String(value), value] as const,
			),
		] as const) {
			const { ctx, writes, replies } = settingsContext(
				`/set_sld_${command}@slider_test_bot`,
				scope,
			);
			await settingsController.middleware()(ctx, () => {
				throw new Error("command not handled");
			});
			expect(writes.length).toEqual(1);
			expect(writes[0].collection).toEqual(
				scope === "private" ? "user" : "chat",
			);
			expect(writes[0].id).toEqual(scope === "private" ? 42 : -42);
			expect(writes[0].settings.slideshowDelay).toEqual(expected);
			expect(responseSlideshowDelay(ctx)).toEqual(expected);
			expect(replies[0].options).toContain(`style="${expected ? "success" : "danger"}" data="settings:toggle:sld">${expected ? "Enabled" : "Disabled"}`);
			if (expected) {
				expect(replies[0].options).toContain(`style="primary" data="settings:delay:${expected}">${expected}s</tg-button>`);
			} else {
				expect(replies[0].options.includes("settings:delay:")).toEqual(false);
			}
		}
	}
});

test("invalid slideshow commands do not modify settings", async () => {
	for (const value of ["11", "-1", "1.5", "01", "yes"]) {
		const { ctx, writes, replies } = settingsContext(`/set_sld_${value}`);
		let passed = false;
		await settingsController.middleware()(ctx, () => {
			passed = true;
			return Promise.resolve();
		});
		expect(passed).toEqual(true);
		expect(writes).toEqual([]);
		expect(replies).toEqual([]);
	}
});

test("failed setting writes do not change the active setting or report success", async () => {
	const { ctx, replies } = settingsContext("/set_sld_off", "group", true);
	await expect(
		settingsController.middleware()(ctx, () => Promise.resolve()),
	).rejects.toThrow("database unavailable");
	expect(responseSlideshowDelay(ctx)).toEqual(5);
	expect(replies).toEqual([]);
});

test("existing boolean settings still work", async () => {
	const { ctx, writes } = settingsContext("/set_clp_off");
	await settingsController.middleware()(ctx, () => Promise.resolve());
	expect(writes[0].settings.cleanup).toEqual(false);
	expect(ctx.objects.user?.settings.cleanup).toEqual(false);
});

test("old stored settings inherit the slideshow default without losing preferences", async () => {
	const oldSettings = { cleanup: false, errors: true };
	const db = openDatabase(":memory:");
	try {
		db.sqlite
			.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
			.run(-42, "Old", JSON.stringify(oldSettings));
		db.sqlite
			.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
			.run(42, JSON.stringify(oldSettings));
		const chat = await getOrCreateChat({ db, chatId: -42, title: "Old" });
		const user = await getUserSettings({ db, userId: 42 });
		expect(chat.settings).toEqual({ ...DEFAULT_SETTINGS, ...oldSettings });
		expect(user?.settings).toEqual({ ...DEFAULT_SETTINGS, ...oldSettings });
		expect(slideshowDelay({})).toEqual(1);
		for (const value of [-1, 11, 1.5, Number.NaN])
			expect(slideshowDelay({ slideshowDelay: value })).toEqual(1);
	} finally {
		db.close();
	}
});

test("legacy object youtubeClip settings normalize to their enabled boolean", async () => {
	const db = openDatabase(":memory:");
	try {
		db.sqlite
			.query("INSERT INTO chats (chat_id, title, settings) VALUES (?, ?, ?)")
			.run(
				-42,
				"Legacy",
				JSON.stringify({
					youtubeClip: { enabled: false, unit: "m", before: 1, after: 1 },
				}),
			);
		db.sqlite
			.query("INSERT INTO user_settings (user_id, settings) VALUES (?, ?)")
			.run(
				42,
				JSON.stringify({
					youtubeClip: { enabled: true, unit: "s", after: 30 },
				}),
			);
		const chat = await getOrCreateChat({ db, chatId: -42, title: "Legacy" });
		const user = await getUserSettings({ db, userId: 42 });
		expect(chat.settings.youtubeClip).toEqual(false);
		expect(user?.settings.youtubeClip).toEqual(true);
	} finally {
		db.close();
	}
});

test("guest slideshow settings prefer the receiver, then the sender, then the default", () => {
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

test("settings and language replies target the ephemeral sender in groups", async () => {
	for (const command of ["/settings", "/lang"]) {
		const { ctx, extras } = settingsContext(command, "group");
		if (!ctx.message) throw new Error("Missing test message");
		Object.assign(ctx.message, { message_id: 0, ephemeral_message_id: 17 });
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(extras[0]).toEqual({
			reply_parameters: { ephemeral_message_id: 17 },
			ephemeral_message_parameters: { receiver_user_id: 42 },
		});
	}
});

test("settings callbacks edit ephemeral messages with the ephemeral API", async () => {
	const { ctx, edits, answers } = callbackContext("settings:delay:3", "group");
	if (!ctx.callbackQuery?.message) throw new Error("Missing callback message");
	Object.assign(ctx.callbackQuery.message, {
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
});

test("language commands replace the entire list, normalize and deduplicate in both scopes", async () => {
	for (const scope of ["group", "private"] as const) {
		const { ctx, writes, replies } = settingsContext(
			"/lang@slider_test_bot RU, en,ru",
			scope,
		);
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(writes[0].settings.languages).toEqual(["ru", "en"]);
		expect((ctx.objects.chat ?? ctx.objects.user)?.settings.languages).toEqual([
			"ru",
			"en",
		]);
		expect(replies[0]).toEqual({ key: "languagesNotice", options: "ru, en" });
		const { ctx: next, writes: nextWrites } = settingsContext(
			"/lang de",
			scope,
		);
		next.objects = ctx.objects;
		await settingsController.middleware()(next, () => Promise.resolve());
		expect(nextWrites[0].settings.languages).toEqual(["de"]);
	}
});

test("language help and invalid lists never change settings", async () => {
	for (const command of [
		"/lang",
		"/lang en,",
		"/lang <b>",
		"/lang en ru",
		"/lang ,",
	]) {
		const { ctx, writes, replies } = settingsContext(command);
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(writes).toEqual([]);
		expect(replies[0].key).toEqual(command === "/lang" ? "languagesNotice" : "languagesInvalid");
		expect(ctx.objects.user?.settings.languages).toEqual(["en"]);
	}
});

test("failed language writes preserve the list and report failure", async () => {
	const { ctx, writes, replies } = settingsContext("/lang ru", "group", true);
	await settingsController.middleware()(ctx, () => Promise.resolve());
	expect(writes).toEqual([]);
	expect(ctx.objects.chat?.settings.languages).toEqual(["en"]);
	expect(replies[0].key).toEqual("settingsUpdateFailed");
});

test("language line follows the slideshow times and remains when slideshows are off", async () => {
	for (const delay of [0, 3]) {
		const { ctx, replies } = settingsContext("/settings");
		if (!ctx.objects.user) throw new Error("Missing test user");
		ctx.objects.user.settings.slideshowDelay = delay;
		ctx.objects.user.settings.languages = ["en", "ru"];
		await settingsController.middleware()(ctx, () => Promise.resolve());
		expect(replies[0].options.endsWith("<p>Languages: en, ru /lang</p>")).toEqual(true);
	}
});
