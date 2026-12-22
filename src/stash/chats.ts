import { GrammyError } from "grammy";
import type { ChatFullInfo, ChatMember } from "grammy/types";
import { mergeSettings } from "../services/chat.ts";
import type { Chat, Database, UserSettings } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";

type Destination = { id: number; name: string; avatar?: string };

const DISCOVERY_CONCURRENCY = 5;
const CHAT_META_TTL_MS = 5 * 60 * 1000;
const MAX_CHAT_META_ENTRIES = 1_024;

type CachedChatMeta = {
	chat: ChatFullInfo | null;
	botCanShare: boolean;
	until: number;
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
	private readonly lists = new Map<number, Destination[]>();
	private readonly loading = new Map<number, Promise<Destination[]>>();
	private readonly avatarCache = new Map<
		string,
		{ url: string; until: number }
	>();
	private readonly chatMetaCache = new Map<number, CachedChatMeta>();

	constructor(
		private readonly db: Database,
		private readonly bot: Bot,
		private readonly cacheChatId: number,
	) {}

	private getCachedChatMeta(chatId: number): CachedChatMeta | undefined {
		const cached = this.chatMetaCache.get(chatId);
		if (!cached) return undefined;
		if (cached.until <= Date.now()) {
			this.chatMetaCache.delete(chatId);
			return undefined;
		}
		this.chatMetaCache.delete(chatId);
		this.chatMetaCache.set(chatId, cached);
		return cached;
	}

	private setCachedChatMeta(
		chatId: number,
		chat: ChatFullInfo | null,
		botCanShare: boolean,
	) {
		this.chatMetaCache.delete(chatId);
		if (this.chatMetaCache.size >= MAX_CHAT_META_ENTRIES) {
			const oldest = this.chatMetaCache.keys().next().value;
			if (oldest !== undefined) this.chatMetaCache.delete(oldest);
		}
		this.chatMetaCache.set(chatId, {
			chat,
			botCanShare,
			until: Date.now() + CHAT_META_TTL_MS,
		});
	}

	private async chatInfo(chatId: number, userId: number, useMetaCache = false) {
		const api = this.bot.api;
		try {
			if (chatId === userId) return await api.getChat(chatId);
			const cachedMeta = useMetaCache
				? this.getCachedChatMeta(chatId)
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
			this.setCachedChatMeta(chatId, chat, botCanShare);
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
			const row = this.db.sqlite
				.query<{ user_id: number; settings: string }, [number]>(
					"SELECT user_id, settings FROM user_settings WHERE user_id = ?",
				)
				.get(chatId);
			settings = row
				? { userId: row.user_id, settings: mergeSettings(JSON.parse(row.settings)) }
				: null;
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
		if (cached && cached.until > Date.now()) {
			this.avatarCache.delete(fileId);
			this.avatarCache.set(fileId, cached);
			return cached.url;
		}
		if (cached) this.avatarCache.delete(fileId);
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
			if (this.avatarCache.size >= 256) {
				const oldest = this.avatarCache.keys().next().value;
				if (oldest !== undefined) this.avatarCache.delete(oldest);
			}
			this.avatarCache.set(fileId, { url, until: Date.now() + 15 * 60 * 1000 });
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
		const cached = this.lists.get(account.id);
		if (!refresh && cached) {
			this.lists.delete(account.id);
			this.lists.set(account.id, cached);
			return cached;
		}

		const load = this.discover(account, refresh);
		this.loading.set(account.id, load);
		try {
			const chats = await load;
			if (this.loading.get(account.id) === load) {
				this.lists.delete(account.id);
				if (this.lists.size >= 128)
					this.lists.delete(this.lists.keys().next().value as number);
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

		const destinations = new Map<number, Destination>();
		let nextIndex = 0;
		const worker = async () => {
			while (nextIndex < chatIds.length) {
				const id = chatIds[nextIndex++];
				const chat = await this.chatInfo(id, account.id, !refresh);
				if (!chat) continue;
				destinations.set(id, {
					id,
					name: chat.type === "private" ? account.name : chat.title,
					avatar: await this.avatar(chat.photo?.small_file_id),
				});
			}
		};
		await Promise.all(
			Array.from(
				{ length: Math.min(DISCOVERY_CONCURRENCY, chatIds.length) },
				worker,
			),
		);
		return [...destinations.values()].sort((a, b) =>
			a.name.localeCompare(b.name),
		);
	}
}
