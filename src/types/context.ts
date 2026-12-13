import type { I18nContextFlavor, TemplateData } from "@grammyjs/i18n";
import type {
	OpenTelemetryContext,
	SpanDefinitions,
} from "@grammyjs/opentelemetry";
import type { Context, SessionFlavor } from "grammy";

import type { Chat, Database, UserSettings } from "./database.ts";
import type { Extra } from "./telegram.ts";

export type ContextObjects = {
	chat: Chat | null;
	user: UserSettings | null;
	guestReceiverUser: UserSettings | null;
	guestSenderUser: UserSettings | null;
};

export type CustomContextFields = {
	text: (
		text: string,
		templateData?: TemplateData,
		extra?: Extra,
	) => ReturnType<Context["reply"]>;

	objects: ContextObjects;

	db: Database;
};

export type BotTelemetryEvents = {
	download: {
		platform: string;
		url: string;
		result: boolean;
	};
	developer_notice: {
		notice: string;
		action: "sent" | "dismissed";
		mode: "group" | "guest";
		chat_id: string;
		chat_type: string;
		chat_title?: string;
		user_id?: string;
		media_count?: number;
		sent_at_ms: number;
		dismiss_delay_ms?: number;
	};
};

export type CustomContext = Context &
	CustomContextFields &
	I18nContextFlavor &
	OpenTelemetryContext<SpanDefinitions, BotTelemetryEvents> &
	SessionFlavor<unknown>;

export type DownloadSettingsContext = Pick<
	CustomContext,
	"chat" | "guestMessage" | "objects"
>;

export type DownloadContext = DownloadSettingsContext &
	Pick<
		CustomContext,
		| "api"
		| "msg"
		| "from"
		| "i18n"
		| "reply"
		| "replyWithRichMessage"
		| "answerGuestQuery"
	> &
	Partial<Pick<CustomContext, "telemetry" | "db" | "me">>;
