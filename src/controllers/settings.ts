import { Composer } from "grammy";
import type { InputRichMessageWithoutUpload } from "grammy/types";

import { escapeHtml } from "../helpers/html.ts";
import {
	getChat,
	getOrCreateUserSettings,
	setChatSetting,
	setUserSetting,
} from "../services/chat.ts";
import { parseGuestCommand } from "../services/context-message.ts";
import { answerGuestRich, answerGuestText } from "../services/guest-reply.ts";
import { enabledLanguages, parseLanguages } from "../services/languages.ts";
import { slideshowDelay } from "../services/slideshow.ts";
import type { CustomContext } from "../types/context.ts";
import type { Settings } from "../types/database.ts";

type SettingOption = {
	key: Exclude<keyof Settings, "slideshowDelay" | "languages">;
	labelKey: string;
	commandId: string;
};

const OPTIONS: SettingOption[] = [
	{ key: "cleanup", labelKey: "option.cleanup", commandId: "clp" },
	{ key: "captionReddit", labelKey: "option.captionReddit", commandId: "cpr" },
	{
		key: "captionSoundcloud",
		labelKey: "option.captionSoundcloud",
		commandId: "cpsc",
	},
	{
		key: "captionInstagram",
		labelKey: "option.captionInstagram",
		commandId: "cpig",
	},
	{ key: "captionTiktok", labelKey: "option.captionTiktok", commandId: "cptt" },
	{
		key: "captionTwitter",
		labelKey: "option.captionTwitter",
		commandId: "cptw",
	},
	{
		key: "captionYoutube",
		labelKey: "option.captionYoutube",
		commandId: "cpyt",
	},
	{
		key: "captionPinterest",
		labelKey: "option.captionPinterest",
		commandId: "cppn",
	},
	{ key: "youtubeClip", labelKey: "option.youtubeClip", commandId: "clip" },
];

const OPTION_BY_COMMAND_ID = new Map(
	OPTIONS.map((option) => [option.commandId, option]),
);

type SettingsTarget = {
	callbackPrefix: string;
	settings: Settings;
	replace: (settings: Settings) => void;
	set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
};

function renderSettingsOptions(
	ctx: CustomContext,
	settings: Settings,
	callbackPrefix: string,
): string {
	const options = OPTIONS.map((target) => {
		const enabled = settings[target.key];
		return `<p>${escapeHtml(ctx.i18n.t(target.labelKey))} ${toggleButton(ctx, callbackPrefix, target.commandId, enabled)}</p>`;
	}).join("\n");
	const delay = slideshowDelay(settings);
	const slider = `<p>${escapeHtml(ctx.i18n.t("option.slideshow"))} ${toggleButton(ctx, callbackPrefix, "sld", delay > 0)}</p>`;
	const languages = `<p>${escapeHtml(ctx.i18n.t("languagesLine", { languages: enabledLanguages(settings).join(", ") }))}</p>`;
	const delays =
		delay === 0
			? []
			: [1, 6].map((start) =>
					buttonRow(
						Array.from({ length: 5 }, (_, index) => {
							const seconds = start + index;
							return choiceButton(
								seconds === delay,
								`${callbackPrefix}:delay:${seconds}`,
								`${seconds}s`,
							);
						}),
					),
				);
	return [options, slider, ...delays, languages].join("\n");
}

function buttonRow(buttons: string[]): string {
	return `<tg-button-row>${buttons.join("")}</tg-button-row>`;
}

function choiceButton(selected: boolean, data: string, label: string): string {
	return `<tg-button type="callback_data"${selected ? ' style="primary"' : ""} data="${data}">${escapeHtml(label)}</tg-button>`;
}

function toggleButton(
	ctx: CustomContext,
	callbackPrefix: string,
	commandId: string,
	enabled: boolean,
): string {
	return `<tg-button type="callback_data" style="${enabled ? "success" : "danger"}" data="${callbackPrefix}:toggle:${commandId}">${escapeHtml(ctx.i18n.t(enabled ? "enabled" : "disabled"))}</tg-button>`;
}

function settingsMessage(
	ctx: CustomContext,
	settings: Settings,
	callbackPrefix: string,
): InputRichMessageWithoutUpload {
	return {
		html: ctx.i18n.t("settings", {
			options: renderSettingsOptions(ctx, settings, callbackPrefix),
		}),
	};
}

async function replySettings(
	ctx: CustomContext,
	settings: Settings,
	callbackPrefix: string,
) {
	const message = settingsMessage(ctx, settings, callbackPrefix);
	if (ctx.guestMessage) {
		await answerGuestRich(ctx, message);
		return;
	}
	await ctx.replyWithRichMessage(message, settingsReplyExtra(ctx));
}

async function replySettingsNotice(
	ctx: CustomContext,
	resourceKey: string,
	templateData?: Record<string, string>,
) {
	if (ctx.guestMessage) {
		await answerGuestText(ctx, ctx.i18n.t(resourceKey, templateData));
		return;
	}
	await ctx.text(resourceKey, templateData, settingsReplyExtra(ctx));
}

function settingsReplyExtra(ctx: CustomContext) {
	return {
		...(ctx.message?.ephemeral_message_id !== undefined && {
			reply_parameters: {
				ephemeral_message_id: ctx.message.ephemeral_message_id,
			},
		}),
		...((ctx.chat?.type === "group" || ctx.chat?.type === "supergroup") &&
			ctx.from && {
				ephemeral_message_parameters: { receiver_user_id: ctx.from.id },
			}),
	};
}

function createChatTarget(
	ctx: CustomContext,
	chatId: number,
	settings: Settings,
	callbackPrefix: string,
): SettingsTarget {
	return {
		callbackPrefix,
		settings,
		replace: (next) => {
			if (ctx.objects.chat?.chatId === chatId) {
				ctx.objects.chat.settings = next;
			}
		},
		set: (key, value) =>
			setChatSetting({
				db: ctx.db,
				chatId,
				key,
				value,
			}),
	};
}

function createUserTarget(
	ctx: CustomContext,
	userId: number,
	settings: Settings,
	callbackPrefix: string,
): SettingsTarget {
	return {
		callbackPrefix,
		settings,
		replace: (next) => {
			if (ctx.objects.user?.userId === userId) {
				ctx.objects.user.settings = next;
			}
			if (ctx.objects.guestReceiverUser?.userId === userId) {
				ctx.objects.guestReceiverUser.settings = next;
			}
			if (ctx.objects.guestSenderUser?.userId === userId) {
				ctx.objects.guestSenderUser.settings = next;
			}
		},
		set: (key, value) =>
			setUserSetting({
				db: ctx.db,
				userId,
				key,
				value,
			}),
	};
}

function getSettingsTarget(ctx: CustomContext): SettingsTarget | null {
	if (ctx.objects.chat && ctx.chat) {
		const chatId = ctx.chat.id;
		return createChatTarget(
			ctx,
			chatId,
			ctx.objects.chat.settings,
			ctx.guestMessage ? `settings:c:${chatId}` : "settings",
		);
	}

	if (ctx.chat?.type === "private" && ctx.objects.user) {
		return createUserTarget(
			ctx,
			ctx.objects.user.userId,
			ctx.objects.user.settings,
			"settings",
		);
	}

	if (ctx.guestMessage && ctx.chat?.type === "private" && ctx.from) {
		const caller = getOrCreateUserSettings({
			db: ctx.db,
			userId: ctx.from.id,
		});
		ctx.objects.user = caller;
		if (ctx.from.id === ctx.chat.id) {
			ctx.objects.guestReceiverUser = caller;
		} else {
			ctx.objects.guestSenderUser = caller;
		}
		return createUserTarget(
			ctx,
			caller.userId,
			caller.settings,
			`settings:u:${caller.userId}`,
		);
	}

	return null;
}

type CallbackResolution =
	| { ok: true; target: SettingsTarget; action: string }
	| { ok: false; reasonKey: string };

function resolveCallbackTarget(
	ctx: CustomContext,
	data: string,
): CallbackResolution {
	const scoped = data.match(/^settings:(u|c):(-?\d+):(.+)$/);
	if (scoped) {
		if (!ctx.callbackQuery?.inline_message_id && !ctx.callbackQuery?.message) {
			return { ok: false, reasonKey: "settingsGroupOnly" };
		}
		const kind = scoped[1];
		const id = Number(scoped[2]);
		const action = scoped[3];
		if (!Number.isSafeInteger(id)) {
			return { ok: false, reasonKey: "settingsInvalidButton" };
		}
		if (kind === "u") {
			if (ctx.from?.id !== id) {
				return { ok: false, reasonKey: "settingsOwnerOnly" };
			}
			const caller = getOrCreateUserSettings({ db: ctx.db, userId: id });
			ctx.objects.user = caller;
			return {
				ok: true,
				target: createUserTarget(ctx, id, caller.settings, `settings:u:${id}`),
				action,
			};
		}
		const chat = getChat({ db: ctx.db, chatId: id });
		if (!chat) {
			return { ok: false, reasonKey: "settingsGroupOnly" };
		}
		ctx.objects.chat = chat;
		return {
			ok: true,
			target: createChatTarget(ctx, id, chat.settings, `settings:c:${id}`),
			action,
		};
	}

	const target = getSettingsTarget(ctx);
	if (!ctx.callbackQuery?.message || !target) {
		return { ok: false, reasonKey: "settingsGroupOnly" };
	}
	return { ok: true, target, action: data.slice("settings:".length) };
}

export const settingsController = new Composer<CustomContext>();

settingsController.callbackQuery(/^settings:/, async (ctx) => {
	const resolved = resolveCallbackTarget(ctx, ctx.callbackQuery.data);
	if (!resolved.ok) {
		await ctx.answerCallbackQuery({
			text: ctx.i18n.t(resolved.reasonKey),
			show_alert: true,
		});
		return;
	}
	const { target, action } = resolved;
	const toggle = action.match(/^toggle:([a-z0-9]+)$/);
	const delay = action.match(/^delay:(10|[0-9])$/);
	const option = toggle ? OPTION_BY_COMMAND_ID.get(toggle[1]) : undefined;
	let key: Exclude<keyof Settings, "languages">;
	let value: Settings[typeof key];
	if (toggle?.[1] === "sld") {
		key = "slideshowDelay";
		value = slideshowDelay(target.settings) > 0 ? 0 : 1;
	} else if (option) {
		key = option.key;
		value = !target.settings[key];
	} else if (delay) {
		key = "slideshowDelay";
		value = Number(delay[1]);
	} else {
		await ctx.answerCallbackQuery({
			text: ctx.i18n.t("settingsInvalidButton"),
			show_alert: true,
		});
		return;
	}

	let saved = false;
	try {
		const settings = { ...target.settings, [key]: value };
		if (target.settings[key] !== value) {
			target.set(key, value);
			target.replace(settings);
		}
		saved = true;
		try {
			const updated = settingsMessage(ctx, settings, target.callbackPrefix);
			if (ctx.msg?.ephemeral_message_id !== undefined) {
				await ctx.editEphemeralMessageText(updated);
			} else {
				await ctx.editMessageText(updated);
			}
		} catch (error) {
			// Selecting an already-active delay needs only a callback acknowledgement.
			if (
				!(
					error instanceof Error &&
					error.message.includes("message is not modified")
				)
			)
				throw error;
		}
	} catch (error) {
		console.warn("[Settings] Button update failed", { key, saved, error });
		await ctx.answerCallbackQuery({
			text: ctx.i18n.t(
				saved ? "settingsRefreshFailed" : "settingsUpdateFailed",
			),
			show_alert: true,
		});
		return;
	}
	await ctx.answerCallbackQuery();
});

async function handleSettingsCommand(ctx: CustomContext) {
	const settingsTarget = getSettingsTarget(ctx);
	if (!settingsTarget) {
		await replySettingsNotice(ctx, "settingsGroupOnly");
		return;
	}

	await replySettings(
		ctx,
		settingsTarget.settings,
		settingsTarget.callbackPrefix,
	);
}

async function handleLangCommand(ctx: CustomContext, rawInput: string) {
	const target = getSettingsTarget(ctx);
	if (!target) {
		await replySettingsNotice(ctx, "settingsGroupOnly");
		return;
	}
	const input = rawInput.trim();
	let settings = target.settings;
	if (input) {
		const languages = parseLanguages(input);
		if (!languages) {
			await replySettingsNotice(ctx, "languagesInvalid");
			return;
		}
		try {
			target.set("languages", languages);
			settings = { ...settings, languages };
			target.replace(settings);
		} catch {
			await replySettingsNotice(ctx, "settingsUpdateFailed");
			return;
		}
	}
	await replySettingsNotice(ctx, "languagesNotice", {
		languages: enabledLanguages(settings).join(", "),
	});
}

settingsController.command("settings", handleSettingsCommand);

settingsController.command("lang", (ctx) => handleLangCommand(ctx, ctx.match));

settingsController.on(
	["guest_message:text", "guest_message:caption"],
	async (ctx, next) => {
		const parsed = parseGuestCommand(ctx.guestMessage, ctx.me.username);
		if (parsed?.command === "settings") {
			await handleSettingsCommand(ctx);
			return;
		}
		if (parsed?.command === "lang") {
			await handleLangCommand(ctx, parsed.args);
			return;
		}
		await next();
	},
);
