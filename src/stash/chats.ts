import { GrammyError } from "grammy";
import type { ChatFullInfo, ChatMember } from "grammy/types";
import type { Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import type { StashAccount } from "./auth.ts";

type Destination = { id: number; name: string; avatar?: string };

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

	constructor(
		private readonly db: Database,
		private readonly bot: Bot,
		private readonly cacheChatId: number,
	) {}

	private async chatInfo(chatId: number, userId: number) {
		const api = this.bot.api;
		try {
			if (chatId === userId) return await api.getChat(chatId);
			const member = await api.getChatMember(chatId, userId);
			if (member.status === "left" || member.status === "kicked") return null;
			const chat = await api.getChat(chatId);
			if (!canShare(member, chat)) return null;
			const bot = await api.getChatMember(chatId, this.bot.botInfo.id);
			return canShare(bot, chat) ? chat : null;
		} catch (error) {
			if (error instanceof GrammyError && [400, 403].includes(error.error_code))
				return null;
			throw error;
		}
	}

	async authorizedChat(chatId: number, account: StashAccount) {
		if (chatId === this.cacheChatId || (chatId > 0 && chatId !== account.id))
			return null;
		const settings =
			chatId === account.id
				? await this.db.userSettings.findOne({ userId: chatId })
				: await this.db.chat.findOne({ chatId });
		if (!settings) return null;
		const info = await this.chatInfo(chatId, account.id);
		return info ? { settings, info } : null;
	}

	private async avatar(fileId: string | undefined) {
		if (!fileId) return;
		const cached = this.avatarCache.get(fileId);
		if (cached && cached.until > Date.now()) return cached.url;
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
			const url = `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`;
			if (this.avatarCache.size >= 256) this.avatarCache.clear();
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

		const load = this.discover(account);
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

	private async discover(account: StashAccount): Promise<Destination[]> {
		const privateChat =
			account.id === this.cacheChatId
				? null
				: await this.db.userSettings.findOne(
						{ userId: account.id },
						{ projection: { _id: 1 } },
					);
		const destinations = new Map<number, Destination>();
		const batch: number[] = [];
		const add = async (id: number) => {
			const chat = await this.chatInfo(id, account.id);
			if (!chat) return;
			destinations.set(id, {
				id,
				name: chat.type === "private" ? account.name : chat.title,
				avatar: await this.avatar(chat.photo?.small_file_id),
			});
		};
		if (privateChat) batch.push(account.id);

		const cursor = this.db.chat.find(
			{ chatId: { $lt: 0, $ne: this.cacheChatId } },
			{ projection: { chatId: 1 } },
		);
		const seen = new Set<number>();
		for await (const { chatId } of cursor) {
			if (seen.has(chatId)) continue;
			seen.add(chatId);
			batch.push(chatId);
			if (batch.length >= 5) await Promise.all(batch.splice(0).map(add));
		}
		await Promise.all(batch.map(add));
		return [...destinations.values()].sort((a, b) =>
			a.name.localeCompare(b.name),
		);
	}
}
