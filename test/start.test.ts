import { expect, test } from "bun:test";
import { Api, Context } from "grammy";
import type {
	ChatMember,
	InlineQueryResult,
	InputRichMessage,
	Update,
} from "grammy/types";
import { initLocaleEngine } from "../src/config/locale-engine.ts";
import { startController } from "../src/controllers/start.ts";
import type { CustomContext } from "../src/types/context.ts";
import { BOT_USER } from "./helpers.ts";

const i18n = initLocaleEngine(
	new URL("../src/locales/", import.meta.url).pathname,
);

function createContext(
	update: Update,
	options: { failSend?: boolean } = {},
): {
	ctx: CustomContext;
	sent: InputRichMessage[];
	guestSent: InlineQueryResult[];
} {
	const sent: InputRichMessage[] = [];
	const guestSent: InlineQueryResult[] = [];
	const ctx = new Context(update, new Api("test"), BOT_USER) as CustomContext;
	ctx.replyWithRichMessage = ((message: InputRichMessage) => {
		if (options.failSend) {
			return Promise.reject(new Error("Forbidden: bot was kicked"));
		}
		sent.push(message);
		return Promise.resolve(ctx.message);
	}) as CustomContext["replyWithRichMessage"];
	ctx.answerGuestQuery = (result: InlineQueryResult) => {
		guestSent.push(result);
		return Promise.resolve({ inline_message_id: "guest-1" });
	};
	return { ctx, sent, guestSent };
}

async function runStartController(
	update: Update,
	options: { failSend?: boolean } = {},
) {
	const { ctx, sent } = createContext(update, options);
	const localeMiddleware = i18n.middleware();
	const handler = startController.middleware();
	await localeMiddleware(ctx, async () => {
		await handler(ctx, async () => {});
	});
	return sent;
}

function commandUpdate(
	command: string,
	chat:
		| { id: number; type: "private"; first_name: string }
		| { id: number; type: "group" | "supergroup"; title: string },
): Update {
	return {
		update_id: 1,
		message: {
			message_id: 1,
			date: 0,
			chat,
			from: { id: 42, is_bot: false, first_name: "User" },
			text: command,
			entities: [
				{
					type: "bot_command",
					offset: 0,
					length: command.length,
				},
			],
		},
	};
}

function memberUpdate(
	chat:
		| { id: number; type: "private"; first_name: string }
		| { id: number; type: "group" | "supergroup" | "channel"; title: string },
	oldMember: ChatMember,
	newMember: ChatMember,
): Update {
	return {
		update_id: 1,
		my_chat_member: {
			chat,
			from: { id: 42, is_bot: false, first_name: "User" },
			date: 0,
			old_chat_member: oldMember,
			new_chat_member: newMember,
		},
	};
}

function member(
	status: "left" | "kicked" | "member" | "administrator",
): ChatMember {
	if (status === "administrator") {
		return {
			status: "administrator",
			user: BOT_USER,
			can_be_edited: false,
			is_anonymous: false,
			can_manage_chat: true,
			can_delete_messages: true,
			can_manage_video_chats: false,
			can_restrict_members: false,
			can_promote_members: false,
			can_change_info: false,
			can_invite_users: false,
			can_post_stories: false,
			can_edit_stories: false,
			can_delete_stories: false,
			can_send_welcome_messages: false,
		};
	}
	if (status === "kicked") {
		return { status: "kicked", user: BOT_USER, until_date: 0 };
	}
	return { status, user: BOT_USER };
}

function restrictedMember(
	isMember: boolean,
	canSendMessages: boolean,
): ChatMember {
	return {
		status: "restricted",
		user: BOT_USER,
		is_member: isMember,
		can_send_messages: canSendMessages,
		can_send_audios: canSendMessages,
		can_send_documents: canSendMessages,
		can_send_photos: canSendMessages,
		can_send_videos: canSendMessages,
		can_send_video_notes: canSendMessages,
		can_send_voice_notes: canSendMessages,
		can_send_polls: false,
		can_send_other_messages: false,
		can_add_web_page_previews: false,
		can_change_info: false,
		can_invite_users: false,
		can_pin_messages: false,
		can_manage_topics: false,
		can_react_to_messages: false,
		can_edit_tag: false,
		until_date: 0,
	};
}

test("/start and /help send the rich greeting message", async () => {
	const privateChat = { id: 42, type: "private" as const, first_name: "User" };
	const groupChat = { id: -42, type: "supergroup" as const, title: "Group" };

	const startSent = await runStartController(
		commandUpdate("/start", privateChat),
	);
	const helpSent = await runStartController(commandUpdate("/help", groupChat));

	expect(startSent).toHaveLength(1);
	expect(helpSent).toEqual(startSent);

	const html = startSent[0].html ?? "";
	expect(html.length).toBeGreaterThan(100);
	expect(html).not.toContain("${");
	expect(html).not.toContain("MongoDB");
});

test("sends the rich greeting when added to a group or supergroup", async () => {
	const group = { id: -10, type: "group" as const, title: "Group" };
	const supergroup = {
		id: -10010,
		type: "supergroup" as const,
		title: "Supergroup",
	};

	const addedToGroup = await runStartController(
		memberUpdate(group, member("left"), member("member")),
	);
	const addedAsAdmin = await runStartController(
		memberUpdate(supergroup, member("left"), member("administrator")),
	);
	const readdedAfterKick = await runStartController(
		memberUpdate(supergroup, member("kicked"), member("member")),
	);

	expect(addedToGroup).toHaveLength(1);
	expect(addedAsAdmin).toHaveLength(1);
	expect(readdedAfterKick).toHaveLength(1);
	expect(addedAsAdmin).toEqual(addedToGroup);
});

test("does not send when promoted, removed, restricted without send rights, or added to a channel", async () => {
	const group = { id: -10, type: "supergroup" as const, title: "Group" };
	const channel = { id: -10020, type: "channel" as const, title: "Channel" };
	const privateChat = { id: 42, type: "private" as const, first_name: "User" };

	expect(
		await runStartController(
			memberUpdate(group, member("member"), member("administrator")),
		),
	).toEqual([]);
	expect(
		await runStartController(
			memberUpdate(group, member("administrator"), member("member")),
		),
	).toEqual([]);
	expect(
		await runStartController(
			memberUpdate(group, member("member"), member("left")),
		),
	).toEqual([]);
	expect(
		await runStartController(
			memberUpdate(group, member("left"), restrictedMember(true, false)),
		),
	).toEqual([]);
	expect(
		await runStartController(
			memberUpdate(channel, member("left"), member("administrator")),
		),
	).toEqual([]);
	expect(
		await runStartController(
			memberUpdate(privateChat, member("kicked"), member("member")),
		),
	).toEqual([]);
});

test("handles send failure cleanly when added to a group", async () => {
	const group = { id: -10, type: "group" as const, title: "Group" };
	const sent = await runStartController(
		memberUpdate(group, member("left"), member("member")),
		{ failSend: true },
	);
	expect(sent).toEqual([]);
});

test("guest mode /start and /help answer via answerGuestQuery with the rich greeting", async () => {
	const dmGreeting = await runStartController(
		commandUpdate("/start", { id: 42, type: "private", first_name: "User" }),
	);

	for (const cmd of ["/start", "/help"]) {
		const text = `@${BOT_USER.username} ${cmd}`;
		const { ctx, sent, guestSent } = createContext({
			update_id: 2,
			guest_message: {
				message_id: 2,
				date: 0,
				guest_query_id: "gq-start",
				chat: { id: 99, type: "private", first_name: "Receiver" },
				from: { id: 42, is_bot: false, first_name: "Caller" },
				text,
				entities: [
					{ type: "mention", offset: 0, length: BOT_USER.username.length + 1 },
				],
			},
		});
		await i18n.middleware()(ctx, async () => {
			await startController.middleware()(ctx, async () => {});
		});
		expect(sent).toEqual([]);
		expect(guestSent).toHaveLength(1);
		const first = guestSent[0];
		expect(first.type).toEqual("article");
		if (first.type === "article" && "rich_message" in first.input_message_content) {
			expect(first.input_message_content.rich_message.html).toEqual(
				dmGreeting[0].html,
			);
		} else {
			throw new Error("Expected rich_message article result");
		}
	}
});
