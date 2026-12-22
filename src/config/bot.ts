import type { I18n } from "@grammyjs/i18n";
import { type SpanDefinitions, openTelemetry } from "@grammyjs/opentelemetry";
import { run } from "@grammyjs/runner";
import { DiagLogLevel } from "@opentelemetry/api";
import { Bot as TelegramBot } from "grammy";

import { channelPostController } from "../controllers/channel-post.ts";
import { contextMessageController } from "../controllers/context-message.ts";
import { developerNoticeController } from "../controllers/developer-notice.ts";
import { downloadController } from "../controllers/download.ts";
import { mediaDownloadController } from "../controllers/media-download.ts";
import { settingsController } from "../controllers/settings.ts";
import { startController } from "../controllers/start.ts";
import {
	getOrCreateChat,
	getOrCreateUserSettings,
	getUserSettings,
} from "../services/chat.ts";
import { createReplyWithTextFunc } from "../services/context.ts";
import type { BotTelemetryEvents, CustomContext } from "../types/context.ts";
import type { Chat, Database, UserSettings } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import { telegramApiRetry } from "./api-retry.ts";
import { APP_ENV } from "./env.ts";
import { initLocaleEngine } from "./locale-engine.ts";
import { createTelegramFetch } from "./telegram-fetch.ts";

function extendContext(bot: Bot, database: Database) {
	bot.use(async (ctx, next) => {
		ctx.text = createReplyWithTextFunc(ctx);
		ctx.db = database;
		ctx.objects = {
			chat: null,
			user: null,
			guestReceiverUser: null,
			guestSenderUser: null,
		};

		if (ctx.chat?.type === "channel") {
			// Channel posts have no sender, but use the channel's settings.
			ctx.objects.chat = await getOrCreateChat({
				db: database,
				chatId: ctx.chat.id,
				title: ctx.chat.title,
			});
		} else if (ctx.chat && ctx.from) {
			let chat: Chat | null = null;
			let user: UserSettings | null = null;
			let guestReceiverUser: UserSettings | null = null;
			let guestSenderUser: UserSettings | null = null;

			if (ctx.chat.type === "private") {
				if (ctx.guestMessage) {
					const [receiver, sender] = await Promise.all([
						getUserSettings({
							db: database,
							userId: ctx.chat.id,
						}),
						ctx.from.id !== ctx.chat.id
							? getUserSettings({
									db: database,
									userId: ctx.from.id,
								})
							: Promise.resolve(null),
					]);
					guestReceiverUser = receiver;
					guestSenderUser = sender;
				} else {
					user = await getOrCreateUserSettings({
						db: database,
						userId: ctx.from.id,
					});
				}
			} else {
				chat = await getOrCreateChat({
					db: database,
					chatId: ctx.chat.id,
					title: ctx.chat.title,
				});
			}

			ctx.objects = { chat, user, guestReceiverUser, guestSenderUser };
		}

		await next();
	});
}

function setupMiddlewares(bot: Bot, localeEngine: I18n) {
	const telemetryServiceName = "ultimate-media-manager";
	const { telemetryMiddleware, telemetryTransformer } = openTelemetry<
		SpanDefinitions,
		BotTelemetryEvents
	>(telemetryServiceName, {
		logLevel: DiagLogLevel.WARN,
	});
	bot.use(telemetryMiddleware);
	bot.api.config.use(telemetryTransformer);
	bot.use(localeEngine.middleware());
	bot.catch(console.error);
}

export function setupControllers(bot: Bot) {
	// Explicit downloads take priority over contextual and automatic handling,
	// including their forward and bot checks.
	bot.use(downloadController);

	bot.use(channelPostController);

	bot.use(contextMessageController);

	bot.use(startController);
	bot.use(settingsController);
	bot.use(developerNoticeController);

	bot.use(mediaDownloadController);
}

export async function startBot(database: Database) {
	const localesPath = new URL("../locales/", import.meta.url).pathname;

	const i18n = initLocaleEngine(localesPath);
	const telegramFetch = createTelegramFetch();
	const bot = new TelegramBot<CustomContext>(APP_ENV.TOKEN, {
		client: {
			baseFetchConfig: {},
			fetch: telegramFetch.fetch,
		},
	});

	bot.api.config.use(telegramApiRetry());

	setupMiddlewares(bot, i18n);
	extendContext(bot, database);
	setupControllers(bot);

	await Promise.all([
		bot.api.setMyCommands([
			{ command: "start", description: "About the bot" },
			{ command: "help", description: "How to use the bot" },
			{
				command: "download",
				description: "Download media from a replied link",
			},
			{
				command: "settings",
				description: "Configure captions, slideshows, languages and cleanup",
				is_ephemeral: true,
			},
			{
				command: "lang",
				description: "Set allowed post languages",
				is_ephemeral: true,
			},
		]),
		bot.api.deleteWebhook(),
		bot.init(),
	]);

	return { bot, i18n, runner: run(bot) };
}
