import { expect, test } from "bun:test";
import { Api, Context } from "grammy";
import type {
	ChatMember,
	InputRichMessage,
	Update,
	UserFromGetMe,
} from "grammy/types";
import { initLocaleEngine } from "../src/config/locale-engine.ts";
import { startController } from "../src/controllers/start.ts";
import type { CustomContext } from "../src/types/context.ts";

const i18n = initLocaleEngine(
	new URL("../src/locales/", import.meta.url).pathname,
);

const BOT_USER: UserFromGetMe = {
	id: 99,
	is_bot: true,
	first_name: "MediaView",
	username: "MediaViewApp",
	can_join_groups: true,
	can_read_all_group_messages: true,
	supports_inline_queries: false,
	can_connect_to_business: false,
	has_main_web_app: false,
	has_topics_enabled: false,
	allows_users_to_create_topics: false,
	can_manage_bots: false,
	supports_join_request_queries: false,
};

function createContext(
	update: Update,
	options: { failSend?: boolean } = {},
): { ctx: CustomContext; sent: InputRichMessage[] } {
	const sent: InputRichMessage[] = [];
	const ctx = new Context(update, new Api("test"), BOT_USER) as CustomContext;
	ctx.replyWithRichMessage = ((message: InputRichMessage) => {
		if (options.failSend) {
			return Promise.reject(new Error("Forbidden: bot was kicked"));
		}
		sent.push(message);
		return Promise.resolve(ctx.message);
	}) as CustomContext["replyWithRichMessage"];
	return { ctx, sent };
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
	expect(html).toContain("<h2>Media from any link</h2>");
	expect(html).toContain("<br><br><b>Send a link</b>");
	expect(html).toContain("<details><summary>More ways to use</summary>");
	expect(html).toContain("<details><summary>Source code</summary>");
	expect(html).toContain("@MediaViewApp");
	expect(html).toContain("<code>{link}</code>");
	expect(html).toContain("<code>{link:caption}</code>");
	expect(html).toContain("<b>never</b> sends anything on its own");
	expect(html).toContain("Browser extension");
	expect(html).toContain("https://github.com/chelokot/postfetch");
	expect(html).toContain("GitHub");
	expect(html).toContain("https://t.me/MediaViewApp?startgroup=true");
	expect(html).toContain('emoji-id="5404657863123550178"');
	expect(html).toContain('emoji-id="5431766850587347346"');
	expect(html).not.toContain("${platforms}");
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
