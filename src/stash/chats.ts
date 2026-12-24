import { GrammyError } from "grammy";
import type { ChatFullInfo, ChatMember } from "grammy/types";
import { mapConcurrent } from "../helpers/concurrency.ts";
import { LruCache } from "../helpers/lru.ts";
import { getUserSettings, mergeSettings } from "../services/chat.ts";
import type { Chat, Database, UserSettings } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";

type Destination = { id: number; name: string; avatar?: string };

const DISCOVERY_CONCURRENCY = 5;
const CHAT_META_TTL_MS = 5 * 60 * 1000;
const AVATAR_TTL_MS = 15 * 60 * 1000;

type CachedChatMeta = {
	chat: ChatFullInfo | null;
	botCanShare: boolean;
};

function canShare(member: ChatMember, chat: ChatFullInfo) {
	switch (member.status) {
		case "creator":
			return true;
		case "administrator":
			return chat.type !== "channel" || member.can_post_messages === true;
		case "member":
			return (
				chat.type !== "channel" &&
				(chat.permissions === undefined ||
					chat.permissions.can_send_messages === true)
			);
		case "restricted":
			return member.is_member && member.can_send_messages;
		default:
			return false;
	}
}

export class StashChats {
	private readonly lists = new LruCache<number, Destination[]>(128);
	private readonly loading = new Map<number, Promise<Destination[]>>();
	private readonly avatarCache = new LruCache<string, string>(
		256,
		AVATAR_TTL_MS,
	);
	private readonly chatMetaCache = new LruCache<number, CachedChatMeta>(
		1_024,
		CHAT_META_TTL_MS,
	);

	constructor(
		private readonly db: Database,
		private readonly bot: Bot,
		private readonly cacheChatId: number,
	) {}

	private async chatInfo(chatId: number, userId: number, useMetaCache = false) {
		const api = this.bot.api;
		try {
			if (chatId === userId) return await api.getChat(chatId);
			const cachedMeta = useMetaCache
				? this.chatMetaCache.get(chatId)
				: undefined;
			if (cachedMeta) {
				if (!cachedMeta.chat || !cachedMeta.botCanShare) return null;
				const member = await api.getChatMember(chatId, userId);
				if (member.status === "left" || member.status === "kicked") return null;
				return canShare(member, cachedMeta.chat) ? cachedMeta.chat : null;
			}
			const member = await api.getChatMember(chatId, userId);
			if (member.status === "left" || member.status === "kicked") return null;
			const [chat, bot] = await Promise.all([
				api.getChat(chatId),
				api.getChatMember(chatId, this.bot.botInfo.id),
			]);
			const botCanShare = canShare(bot, chat);
			this.chatMetaCache.set(chatId, { chat, botCanShare });
			return canShare(member, chat) && botCanShare ? chat : null;
		} catch (error) {
			if (error instanceof GrammyError && [400, 403].includes(error.error_code))
				return null;
			throw error;
		}
	}

	async authorizedChat(chatId: number, account: StashAccount) {
		if (chatId === this.cacheChatId || (chatId > 0 && chatId !== account.id))
			return null;
		let settings: Chat | UserSettings | null;
		if (chatId === account.id) {
			settings = getUserSettings({ db: this.db, userId: chatId });
		} else {
			const row = this.db.sqlite
				.query<{ chat_id: number; title: string; settings: string }, [number]>(
					"SELECT chat_id, title, settings FROM chats WHERE chat_id = ?",
				)
				.get(chatId);
			settings = row
				? {
						chatId: row.chat_id,
						title: row.title,
						settings: mergeSettings(JSON.parse(row.settings)),
					}
				: null;
		}
		if (!settings) return null;
		const info = await this.chatInfo(chatId, account.id);
		return info ? { settings, info } : null;
	}

	private async avatar(fileId: string | undefined) {
		if (!fileId) return;
		const cached = this.avatarCache.get(fileId);
		if (cached) return cached;
		try {
			const file = await this.bot.api.getFile(fileId);
			if (!file.file_path) return;
			// Keep the bot-token-bearing file URL on the server.
			const response = await fetch(
				`https://api.telegram.org/file/bot${this.bot.token}/${file.file_path}`,
				{ signal: AbortSignal.timeout(5_000) },
			);
			if (
				!response.ok ||
				Number(response.headers.get("content-length")) > 64_000
			) {
				await response.body?.cancel();
				return;
			}
			const bytes = new Uint8Array(await response.arrayBuffer());
			if (bytes.length > 64_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
				return;
			const url = `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
			this.avatarCache.set(fileId, url);
			return url;
		} catch {
			return;
		}
	}

	invalidate(userId: number) {
		this.lists.delete(userId);
		this.loading.delete(userId);
	}

	async list(account: StashAccount, refresh = false): Promise<Destination[]> {
		const pending = this.loading.get(account.id);
		if (pending) return pending;
		const cached = !refresh ? this.lists.get(account.id) : undefined;
		if (cached) return cached;

		const load = this.discover(account, refresh);
		this.loading.set(account.id, load);
		try {
			const chats = await load;
			if (this.loading.get(account.id) === load) {
				this.lists.set(account.id, chats);
			}
			return chats;
		} finally {
			if (this.loading.get(account.id) === load)
				this.loading.delete(account.id);
		}
	}

	private async discover(
		account: StashAccount,
		refresh = false,
	): Promise<Destination[]> {
		const privateChat =
			account.id === this.cacheChatId
				? null
				: this.db.sqlite
						.query<{ user_id: number }, [number]>(
							"SELECT user_id FROM user_settings WHERE user_id = ?",
						)
						.get(account.id);
		const groupRows = this.db.sqlite
			.query<{ chat_id: number }, [number]>(
				"SELECT chat_id FROM chats WHERE chat_id < 0 AND chat_id != ?",
			)
			.all(this.cacheChatId);

		const chatIds: number[] = [];
		if (privateChat) chatIds.push(account.id);
		for (const row of groupRows) {
			chatIds.push(row.chat_id);
		}

		const resolved = await mapConcurrent(
			chatIds,
			DISCOVERY_CONCURRENCY,
			async (id): Promise<Destination | null> => {
				const chat = await this.chatInfo(id, account.id, !refresh);
				if (!chat) return null;
				return {
					id,
					name: chat.type === "private" ? account.name : chat.title,
					avatar: await this.avatar(chat.photo?.small_file_id),
				};
			},
		);
		return resolved
			.filter((d): d is Destination => d !== null)
			.sort((a, b) => a.name.localeCompare(b.name));
	}
}
