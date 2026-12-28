import { expect, test } from "bun:test";
import { Api, Bot, Context } from "grammy";
import type { Message, MessageOrigin } from "grammy/types";

import { setupControllers } from "../src/config/bot.ts";
import { DEFAULT_SETTINGS } from "../src/services/chat.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import type { CustomContext } from "../src/types/context.ts";
import { BOT_USER as botInfo } from "./helpers.ts";

const origins: MessageOrigin[] = [
	{
		type: "channel",
		date: 0,
		chat: { id: -100, type: "channel", title: "Channel" },
		message_id: 1,
	},
	{
		type: "user",
		date: 0,
		sender_user: { id: 43, is_bot: true, first_name: "Source bot" },
	},
];

test("automatic YouTube video downloads use @vid attribution and normal cleanup", async () => {
	const url = "https://www.youtube.com/watch?v=abcdefghijk";
	const bot = new Bot<CustomContext>("test");
	setupControllers(bot);
	setCachedMedia(url, { kind: "video", fileId: "cached-video" });
	try {
		for (const { username, text, cleanup, failSend, expected } of [
			{
				username: "vid",
				text: url,
				cleanup: true,
				expected: ["setMessageReaction", "sendRichMessage", "deleteMessage"],
			},
			{
				username: "VID",
				text: url,
				cleanup: false,
				expected: ["setMessageReaction", "sendRichMessage"],
			},
			{
				username: "vid",
				text: `Watch this ${url}`,
				cleanup: true,
				expected: ["setMessageReaction", "sendRichMessage"],
			},
			{
				username: "vid",
				text: url,
				cleanup: true,
				failSend: true,
				expected: ["setMessageReaction", "sendRichMessage", "sendMessage"],
			},
			{ username: "other_bot", text: url, cleanup: true, expected: [] },
			{ username: undefined, text: `@vid ${url}`, cleanup: true, expected: [] },
		]) {
			const calls: string[] = [];
			const api = new Api("test", {
				fetch: async (input: URL | string) => {
					const method = String(input).split("/").pop() ?? "";
					calls.push(method);
					if (failSend && method === "sendRichMessage") {
						return Response.json({
							ok: false,
							error_code: 403,
							description: "Forbidden",
						});
					}
					return Response.json({ ok: true, result: true });
				},
			});
			const ctx = new Context(
				{
					update_id: 1,
					message: {
						message_id: 2,
						date: 0,
						chat: { id: -42, type: "group", title: "Group" },
						from: { id: 42, is_bot: false, first_name: "User" },
						via_bot: username
							? { id: 43, first_name: "Inline bot", is_bot: true, username }
							: undefined,
						text,
						entities: [
							{ type: "url", offset: text.indexOf(url), length: url.length },
						],
					},
				},
				api,
				botInfo,
			) as CustomContext;
			Object.assign(ctx, {
				i18n: { t: (key: string) => key },
				telemetry: { event() {} },
				objects: { chat: { settings: { ...DEFAULT_SETTINGS, cleanup } } },
			});
			await bot.middleware()(ctx, () => Promise.resolve());
			expect(calls).toEqual(expected);
		}
	} finally {
		deleteCachedMedia(url);
	}
});

for (const origin of origins) {
	for (const reply of [false, true]) {
		test(`/download handles ${origin.type} forwards ${reply ? "in replies" : "directly"}`, async () => {
			const url = `https://x.com/example/status/download-${origin.type}-${reply}`;
			const command = `/download@${botInfo.username}`;
			const source = {
				message_id: 1,
				date: 0,
				chat: { id: -42, type: "supergroup", title: "Group" },
				from: { id: 43, is_bot: true, first_name: "Source bot" },
				forward_origin: origin,
				reply_to_message: undefined,
				text: url,
				entities: [{ type: "url", offset: 0, length: url.length }],
			} satisfies Message.TextMessage;
			const ctx = new Context(
				{
					update_id: 1,
					message: {
						...source,
						message_id: 2,
						...(reply && {
							from: { id: 42, is_bot: false, first_name: "User" },
							forward_origin: undefined,
							reply_to_message: source,
						}),
						text: reply ? command : `${command} ${url}`,
						entities: [
							{ type: "bot_command", offset: 0, length: command.length },
							...(!reply
								? [
										{
											type: "url" as const,
											offset: command.length + 1,
											length: url.length,
										},
									]
								: []),
						],
					},
				},
				new Api("test"),
				botInfo,
			) as CustomContext;
			const messages: unknown[] = [];
			Object.assign(ctx, {
				i18n: { t: (key: string) => key },
				telemetry: { event() {} },
				replyWithRichMessage: (message: unknown) => {
					messages.push(message);
					return Promise.resolve({});
				},
			});
			ctx.api.setMessageReaction = () => Promise.resolve(true);
			const bot = new Bot<CustomContext>("test");
			setupControllers(bot);
			let fallthrough = false;
			setCachedMedia(url, { kind: "image", fileId: "cached-photo" });
			try {
				await bot.middleware()(ctx, () => {
					fallthrough = true;
					return Promise.resolve();
				});
				expect(messages.length).toEqual(1);
				expect(fallthrough).toEqual(false);
			} finally {
				deleteCachedMedia(url);
			}
		});
	}
}

for (const reply of [false, true]) {
	test(`guest mode @mention /download works ${reply ? "in replies" : "directly"}`, async () => {
		const url = `https://x.com/example/status/guest-download-${reply}`;
		const mention = `@${botInfo.username}`;
		const text = reply ? `${mention} /download` : `${mention} /download ${url}`;
		const replied = {
			message_id: 1,
			date: 0,
			chat: { id: 99, type: "private" as const, first_name: "Receiver" },
			from: { id: 99, is_bot: false, first_name: "Receiver" },
			reply_to_message: undefined,
			text: url,
			entities: [{ type: "url" as const, offset: 0, length: url.length }],
		};
		const ctx = new Context(
			{
				update_id: 1,
				guest_message: {
					message_id: 2,
					date: 0,
					guest_query_id: "gq-dl",
					chat: { id: 99, type: "private", first_name: "Receiver" },
					from: { id: 42, is_bot: false, first_name: "Caller" },
					...(reply && { reply_to_message: replied }),
					text,
					entities: [
						{ type: "mention", offset: 0, length: mention.length },
						...(!reply
							? [
									{
										type: "url" as const,
										offset: text.indexOf(url),
										length: url.length,
									},
								]
							: []),
					],
				},
			},
			new Api("test"),
			botInfo,
		) as CustomContext;
		const guestResults: unknown[] = [];
		Object.assign(ctx, {
			i18n: { t: (key: string) => key },
			telemetry: { event() {} },
			answerGuestQuery(result: unknown) {
				guestResults.push(result);
				return Promise.resolve({ inline_message_id: "inline-dl-1" });
			},
		});
		const bot = new Bot<CustomContext>("test");
		setupControllers(bot);
		let fallthrough = false;
		setCachedMedia(url, { kind: "image", fileId: "cached-photo" });
		try {
			await bot.middleware()(ctx, () => {
				fallthrough = true;
				return Promise.resolve();
			});
			expect(guestResults).toHaveLength(1);
			expect(fallthrough).toEqual(false);
		} finally {
			deleteCachedMedia(url);
		}
	});
}
