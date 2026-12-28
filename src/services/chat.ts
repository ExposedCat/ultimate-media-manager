import type { Database as SqliteDatabase } from "bun:sqlite";

import { LruCache } from "../helpers/lru.ts";
import type {
	Chat,
	Database,
	Settings,
	UserSettings,
} from "../types/database.ts";

export const DEFAULT_SETTINGS: Settings = {
	languages: ["en"],
	slideshowDelay: 1,
	youtubeClip: true,
	cleanup: true,
	captionReddit: true,
	captionSoundcloud: true,
	captionInstagram: true,
	captionTiktok: true,
	captionTwitter: true,
	captionYoutube: true,
	captionPinterest: true,
};

const MAX_CACHE_ENTRIES = 4_096;

type ChatRow = {
	chat_id: number;
	title: string;
	settings: string;
};

type UserRow = {
	user_id: number;
	settings: string;
};

type ChatStore = {
	chats: LruCache<number, Chat>;
	users: LruCache<number, UserSettings | null>;
	selectChat: ReturnType<SqliteDatabase["prepare"]>;
	upsertChat: ReturnType<SqliteDatabase["prepare"]>;
	updateChatTitle: ReturnType<SqliteDatabase["prepare"]>;
	selectChatSettings: ReturnType<SqliteDatabase["prepare"]>;
	updateChatSettings: ReturnType<SqliteDatabase["prepare"]>;
	selectUser: ReturnType<SqliteDatabase["prepare"]>;
	insertUser: ReturnType<SqliteDatabase["prepare"]>;
	updateUserSettings: ReturnType<SqliteDatabase["prepare"]>;
};

const stores = new WeakMap<SqliteDatabase, ChatStore>();

function getStore(db: Database): ChatStore {
	const existing = stores.get(db.sqlite);
	if (existing) return existing;
	const store: ChatStore = {
		chats: new LruCache(MAX_CACHE_ENTRIES),
		users: new LruCache(MAX_CACHE_ENTRIES),
		selectChat: db.sqlite.prepare(
			"SELECT chat_id, title, settings FROM chats WHERE chat_id = ?",
		),
		upsertChat: db.sqlite.prepare(
			`INSERT INTO chats (chat_id, title, settings)
			 VALUES (?, ?, ?)
			 ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title
			 RETURNING chat_id, title, settings`,
		),
		updateChatTitle: db.sqlite.prepare(
			"UPDATE chats SET title = ? WHERE chat_id = ?",
		),
		selectChatSettings: db.sqlite.prepare(
			"SELECT settings FROM chats WHERE chat_id = ?",
		),
		updateChatSettings: db.sqlite.prepare(
			"UPDATE chats SET settings = ? WHERE chat_id = ?",
		),
		selectUser: db.sqlite.prepare(
			"SELECT user_id, settings FROM user_settings WHERE user_id = ?",
		),
		insertUser: db.sqlite.prepare(
			"INSERT OR IGNORE INTO user_settings (user_id, settings) VALUES (?, ?)",
		),
		updateUserSettings: db.sqlite.prepare(
			"UPDATE user_settings SET settings = ? WHERE user_id = ?",
		),
	};
	stores.set(db.sqlite, store);
	return store;
}

export function mergeSettings(stored?: Partial<Settings>): Settings {
	return { ...DEFAULT_SETTINGS, ...stored };
}

function parseSettings(raw: string): Settings {
	return mergeSettings(JSON.parse(raw) as Partial<Settings>);
}

function cloneChat(chat: Chat): Chat {
	return {
		chatId: chat.chatId,
		title: chat.title,
		settings: {
			...chat.settings,
			languages: [...chat.settings.languages],
		},
	};
}

function cloneUser(user: UserSettings): UserSettings {
	return {
		userId: user.userId,
		settings: {
			...user.settings,
			languages: [...user.settings.languages],
		},
	};
}

export function getChat(args: { db: Database; chatId: number }): Chat | null {
	const store = getStore(args.db);
	const cached = store.chats.get(args.chatId);
	if (cached) {
		return cloneChat(cached);
	}

	const row = store.selectChat.get(args.chatId) as ChatRow | null;
	if (!row) return null;
	const chat: Chat = {
		chatId: row.chat_id,
		title: row.title,
		settings: parseSettings(row.settings),
	};
	store.chats.set(args.chatId, chat);
	return cloneChat(chat);
}

export function getOrCreateChat(args: {
	db: Database;
	chatId: number;
	title: string;
}): Chat {
	const store = getStore(args.db);
	const cached = store.chats.get(args.chatId);
	if (cached) {
		if (cached.title !== args.title) {
			store.updateChatTitle.run(args.title, args.chatId);
			cached.title = args.title;
		}
		return cloneChat(cached);
	}

	const row = store.upsertChat.get(
		args.chatId,
		args.title,
		JSON.stringify(DEFAULT_SETTINGS),
	) as ChatRow;
	const chat: Chat = {
		chatId: row.chat_id,
		title: row.title,
		settings: parseSettings(row.settings),
	};
	store.chats.set(args.chatId, chat);
	return cloneChat(chat);
}

export function setChatSetting<K extends keyof Settings>(args: {
	db: Database;
	chatId: number;
	key: K;
	value: Settings[K];
}): void {
	const store = getStore(args.db);
	const row = store.selectChatSettings.get(args.chatId) as
		| { settings: string }
		| null;
	if (!row) return;
	const next: Settings = {
		...parseSettings(row.settings),
		[args.key]: args.value,
	};
	store.updateChatSettings.run(JSON.stringify(next), args.chatId);
	const cached = store.chats.peek(args.chatId);
	if (cached) {
		cached.settings = next;
	}
}

export function getUserSettings(args: {
	db: Database;
	userId: number;
}): UserSettings | null {
	const store = getStore(args.db);
	if (store.users.has(args.userId)) {
		const cached = store.users.get(args.userId) ?? null;
		return cached ? cloneUser(cached) : null;
	}

	const row = store.selectUser.get(args.userId) as UserRow | null;
	const user = row
		? { userId: row.user_id, settings: parseSettings(row.settings) }
		: null;
	store.users.set(args.userId, user);
	return user ? cloneUser(user) : null;
}

export function getOrCreateUserSettings(args: {
	db: Database;
	userId: number;
}): UserSettings {
	const store = getStore(args.db);
	const cached = store.users.get(args.userId);
	if (cached) {
		return cloneUser(cached);
	}

	store.insertUser.run(args.userId, JSON.stringify(DEFAULT_SETTINGS));
	const row = store.selectUser.get(args.userId) as UserRow;
	const user: UserSettings = {
		userId: row.user_id,
		settings: parseSettings(row.settings),
	};
	store.users.set(args.userId, user);
	return cloneUser(user);
}

export function setUserSetting<K extends keyof Settings>(args: {
	db: Database;
	userId: number;
	key: K;
	value: Settings[K];
}): void {
	const store = getStore(args.db);
	const row = store.selectUser.get(args.userId) as UserRow | null;
	if (!row) return;
	const next: Settings = {
		...parseSettings(row.settings),
		[args.key]: args.value,
	};
	store.updateUserSettings.run(JSON.stringify(next), args.userId);
	const cached = store.users.peek(args.userId);
	if (cached) {
		cached.settings = next;
	}
}
