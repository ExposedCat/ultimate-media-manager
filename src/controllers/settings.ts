import { Composer } from "grammy";
import type { InputRichMessage } from "grammy/types";

import { APP_ENV } from "../config/env.ts";
import { escapeHtml } from "../helpers/html.ts";
import { setChatSetting, setUserSetting } from "../services/chat.ts";
import { enabledLanguages, parseLanguages } from "../services/languages.ts";
import { slideshowDelay } from "../services/slideshow.ts";
import {
	YOUTUBE_CLIP_OFFSETS,
	YOUTUBE_CLIP_UNITS,
} from "../services/youtube-clip.ts";
import type { CustomContext } from "../types/context.ts";
import type { Settings, YoutubeClipSettings } from "../types/database.ts";

type SettingOption = {
	key: Exclude<keyof Settings, "slideshowDelay" | "languages" | "youtubeClip">;
	labelKey: string;
	commandId: string;
	adminOnly?: boolean;
};

const SETTING_COMMAND_PATTERN = /^set_([a-z0-9]+)_(on|off)$/;
const CLIP_OFFSET_CALLBACK = new RegExp(
	`^settings:clip:(before|after):(${YOUTUBE_CLIP_OFFSETS.join("|")})$`,
);

const OPTIONS: SettingOption[] = [
	{ key: "cleanup", labelKey: "option.cleanup", commandId: "clp" },
	{
		key: "captionReddit",
		labelKey: "option.captionReddit",
		commandId: "cpr",
	},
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
	{
		key: "captionTiktok",
		labelKey: "option.captionTiktok",
		commandId: "cptt",
	},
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
	{
		key: "errors",
		labelKey: "option.errors",
		commandId: "err",
		adminOnly: true,
	},
];

const OPTION_BY_COMMAND_ID = new Map(
	OPTIONS.map((option) => [option.commandId, option]),
);
const SETTING_COMMANDS = OPTIONS.flatMap((option) => [
	`set_${option.commandId}_on`,
	`set_${option.commandId}_off`,
]);
type SettingsTarget = {
	settings: Settings;
	replace: (settings: Settings) => void;
	set: <K extends keyof Settings>(
		key: K,
		value: Settings[K],
	) => Promise<unknown>;
};

function isAdmin(userId: number | undefined) {
	return APP_ENV.ADMIN_ID !== undefined && String(userId) === APP_ENV.ADMIN_ID;
}

function getCommandName(text: string) {
	const [command] = text.split(/\s+/, 1);
	return command?.replace(/^\//, "").split("@")[0];
}

function parseSettingCommand(text: string) {
	const commandName = getCommandName(text);
	const match = commandName?.match(SETTING_COMMAND_PATTERN);
	if (!match) {
		return null;
	}

	const [, commandId, state] = match;
	const target = OPTION_BY_COMMAND_ID.get(commandId);
	if (!target) {
		return null;
	}

	return { target, value: state === "on" };
}

function renderSettingsOptions(ctx: CustomContext, settings: Settings): string {
	const options = OPTIONS.filter(
		(target) => !target.adminOnly || isAdmin(ctx.from?.id),
	)
		.map((target) => {
			const enabled = settings[target.key];
			return `<p>${escapeHtml(ctx.i18n.t(target.labelKey))} ${toggleButton(ctx, target.commandId, enabled)}</p>`;
		})
		.join("\n");
	const delay = slideshowDelay(settings);
	const slider = `<p>${escapeHtml(ctx.i18n.t("option.slideshow"))} ${toggleButton(ctx, "sld", delay > 0)}</p>`;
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
								`settings:delay:${seconds}`,
								`${seconds}s`,
							);
						}),
					),
				);
	return [
		options,
		slider,
		...delays,
		...renderYoutubeClip(ctx, settings.youtubeClip),
		languages,
	].join("\n");
}

function renderYoutubeClip(
	ctx: CustomContext,
	clip: YoutubeClipSettings,
): string[] {
	const toggle = `<p>${escapeHtml(ctx.i18n.t("option.youtubeClip"))} ${toggleButton(ctx, "clip", clip.enabled)}</p>`;
	if (!clip.enabled) return [toggle];
	const units = YOUTUBE_CLIP_UNITS.map((unit) =>
		choiceButton(
			unit === clip.unit,
			`settings:clip:unit:${unit}`,
			ctx.i18n.t(`clipUnit.${unit}`),
		),
	);
	const offsets = (side: "before" | "after", sign: string) =>
		YOUTUBE_CLIP_OFFSETS.map((offset) =>
			choiceButton(
				offset === clip[side],
				`settings:clip:${side}:${offset}`,
				`${sign}${offset}${clip.unit}`,
			),
		);
	return [
		toggle,
		buttonRow(units),
		buttonRow(offsets("before", "−")),
		buttonRow(offsets("after", "+")),
	];
}

function buttonRow(buttons: string[]): string {
	return `<tg-button-row>${buttons.join("")}</tg-button-row>`;
}

function choiceButton(selected: boolean, data: string, label: string): string {
	return `<tg-button type="callback_data"${selected ? ' style="primary"' : ""} data="${data}">${escapeHtml(label)}</tg-button>`;
}

function toggleButton(
	ctx: CustomContext,
	commandId: string,
	enabled: boolean,
): string {
	return `<tg-button type="callback_data" style="${enabled ? "success" : "danger"}" data="settings:toggle:${commandId}">${escapeHtml(ctx.i18n.t(enabled ? "enabled" : "disabled"))}</tg-button>`;
}

function settingsMessage(
	ctx: CustomContext,
	settings: Settings,
): InputRichMessage {
	return {
		html: ctx.i18n.t("settings", {
			options: renderSettingsOptions(ctx, settings),
		}),
	};
}

async function replySettings(ctx: CustomContext, settings: Settings) {
	await ctx.replyWithRichMessage(
		settingsMessage(ctx, settings),
		settingsReplyExtra(ctx),
	);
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

function getSettingsTarget(ctx: CustomContext): SettingsTarget | null {
	if (ctx.objects.chat && ctx.chat) {
		const chatId = ctx.chat.id;
		return {
			settings: ctx.objects.chat.settings,
			replace: (settings) => {
				if (ctx.objects.chat) {
					ctx.objects.chat.settings = settings;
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

	if (ctx.chat?.type === "private" && ctx.objects.user) {
		const userId = ctx.objects.user.userId;
		return {
			settings: ctx.objects.user.settings,
			replace: (settings) => {
				if (ctx.objects.user) {
					ctx.objects.user.settings = settings;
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

	return null;
}

export const settingsController = new Composer<CustomContext>();

settingsController.callbackQuery(/^settings:/, async (ctx) => {
	const target = getSettingsTarget(ctx);
	if (!ctx.callbackQuery.message || !target) {
		await ctx.answerCallbackQuery({
			text: ctx.i18n.t("settingsGroupOnly"),
			show_alert: true,
		});
		return;
	}
	const data = ctx.callbackQuery.data;
	const toggle = data.match(/^settings:toggle:([a-z0-9]+)$/);
	const delay = data.match(/^settings:delay:(10|[0-9])$/);
	const clipUnit = YOUTUBE_CLIP_UNITS.find(
		(unit) => data === `settings:clip:unit:${unit}`,
	);
	const clipOffset = data.match(CLIP_OFFSET_CALLBACK);
	const option = toggle ? OPTION_BY_COMMAND_ID.get(toggle[1]) : undefined;
	const clip = target.settings.youtubeClip;
	let key: Exclude<keyof Settings, "languages">;
	let value: Settings[typeof key];
	if (toggle?.[1] === "sld") {
		key = "slideshowDelay";
		value = slideshowDelay(target.settings) > 0 ? 0 : 1;
	} else if (toggle?.[1] === "clip") {
		key = "youtubeClip";
		value = { ...clip, enabled: !clip.enabled };
	} else if (clipUnit) {
		key = "youtubeClip";
		value = { ...clip, unit: clipUnit };
	} else if (clipOffset) {
		const offset = Number(clipOffset[2]);
		key = "youtubeClip";
		value =
			clipOffset[1] === "before"
				? { ...clip, before: offset }
				: { ...clip, after: offset };
	} else if (option) {
		if (option.adminOnly && !isAdmin(ctx.from.id)) {
			await ctx.answerCallbackQuery({
				text: ctx.i18n.t("optionAdminOnly", {
					option: ctx.i18n.t(option.labelKey),
				}),
				show_alert: true,
			});
			return;
		}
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
			await target.set(key, value);
			target.replace(settings);
		}
		saved = true;
		try {
			if (ctx.msg?.ephemeral_message_id !== undefined) {
				await ctx.editEphemeralMessageText(settingsMessage(ctx, settings));
			} else {
				await ctx.editMessageText(settingsMessage(ctx, settings));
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

settingsController.command("settings", async (ctx) => {
	if (!ctx.message) {
		return;
	}

	const settingsTarget = getSettingsTarget(ctx);
	if (!settingsTarget) {
		await ctx.text("settingsGroupOnly", {}, settingsReplyExtra(ctx));
		return;
	}

	await replySettings(ctx, settingsTarget.settings);
});

settingsController.command("lang", async (ctx) => {
	const target = getSettingsTarget(ctx);
	if (!target) {
		await ctx.text("settingsGroupOnly", {}, settingsReplyExtra(ctx));
		return;
	}
	const input = ctx.match.trim();
	let settings = target.settings;
	if (input) {
		const languages = parseLanguages(input);
		if (!languages) {
			await ctx.text("languagesInvalid", {}, settingsReplyExtra(ctx));
			return;
		}
		try {
			await target.set("languages", languages);
			settings = { ...settings, languages };
			target.replace(settings);
		} catch {
			await ctx.text("settingsUpdateFailed", {}, settingsReplyExtra(ctx));
			return;
		}
	}
	await ctx.text(
		"languagesNotice",
		{ languages: enabledLanguages(settings).join(", ") },
		settingsReplyExtra(ctx),
	);
});

for (const command of SETTING_COMMANDS) {
	settingsController.command(command, async (ctx) => {
		if (!ctx.message) {
			return;
		}

		const settingsTarget = getSettingsTarget(ctx);
		if (!settingsTarget) {
			await ctx.text("settingsGroupOnly");
			return;
		}

		const parsed = parseSettingCommand(ctx.message.text);
		if (!parsed) {
			await replySettings(ctx, settingsTarget.settings);
			return;
		}

		const { target, value } = parsed;
		if (target.adminOnly && !isAdmin(ctx.from?.id)) {
			await ctx.text("optionAdminOnly", {
				option: ctx.i18n.t(target.labelKey),
			});
			return;
		}

		const settings = { ...settingsTarget.settings, [target.key]: value };
		await settingsTarget.set(target.key, value);
		settingsTarget.replace(settings);

		await replySettings(ctx, settings);
	});
}

for (const value of [
	"on",
	"off",
	...Array.from({ length: 11 }, (_, n) => String(n)),
]) {
	settingsController.command(`set_sld_${value}`, async (ctx) => {
		const target = getSettingsTarget(ctx);
		if (!target) {
			await ctx.text("settingsGroupOnly");
			return;
		}
		const delay = value === "on" ? 1 : value === "off" ? 0 : Number(value);
		const settings = { ...target.settings, slideshowDelay: delay };
		await target.set("slideshowDelay", delay);
		target.replace(settings);
		await replySettings(ctx, settings);
	});
}
