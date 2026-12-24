import type { Api, Bot as TelegramBot } from "grammy";

import type { CustomContext } from "./context.ts";

export type Bot = TelegramBot<CustomContext>;

export type Extra = Parameters<Api["sendMessage"]>[2];
