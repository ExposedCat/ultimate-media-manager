import type { Database as SqliteDatabase } from "bun:sqlite";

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
	errors: false,
};

const MAX_CACHE_ENTRIES = 4_096;

type StoredSettings = Partial<Omit<Settings, "youtubeClip">> & {
	youtubeClip?: boolean | { enabled?: boolean };
};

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
	chats: Map<number, Chat>;
	users: Map<number, UserSettings | null>;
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
		chats: new Map(),
		users: new Map(),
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

function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
	if (!map.has(key)) return undefined;
	const value = map.get(key) as V;
	map.delete(key);
	map.set(key, value);
	return value;
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V) {
	map.delete(key);
	if (map.size >= MAX_CACHE_ENTRIES) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

export function mergeSettings(stored?: StoredSettings): Settings {
	const merged = { ...DEFAULT_SETTINGS, ...stored };
	const clip = stored?.youtubeClip;
	return {
		...merged,
		youtubeClip:
			typeof clip === "boolean"
				? clip
				: typeof clip?.enabled === "boolean"
					? clip.enabled
					: DEFAULT_SETTINGS.youtubeClip,
	};
}

function parseSettings(raw: string): Settings {
	return mergeSettings(JSON.parse(raw) as StoredSettings);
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

export function clearChatCache(db: Database) {
	const store = stores.get(db.sqlite);
	if (!store) return;
	store.chats.clear();
	store.users.clear();
}

export async function getOrCreateChat(args: {
	db: Database;
	chatId: number;
	title: string;
}): Promise<Chat> {
	const store = getStore(args.db);
	const cached = lruGet(store.chats, args.chatId);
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
	lruSet(store.chats, args.chatId, chat);
	return cloneChat(chat);
}

export async function setChatSetting<K extends keyof Settings>(args: {
	db: Database;
	chatId: number;
	key: K;
	value: Settings[K];
}): Promise<void> {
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
	const cached = store.chats.get(args.chatId);
	if (cached) {
		cached.settings = next;
	}
}

export async function getUserSettings(args: {
	db: Database;
	userId: number;
}): Promise<UserSettings | null> {
	const store = getStore(args.db);
	if (store.users.has(args.userId)) {
		const cached = lruGet(store.users, args.userId) ?? null;
		return cached ? cloneUser(cached) : null;
	}

	const row = store.selectUser.get(args.userId) as UserRow | null;
	const user = row
		? { userId: row.user_id, settings: parseSettings(row.settings) }
		: null;
	lruSet(store.users, args.userId, user);
	return user ? cloneUser(user) : null;
}

export async function getOrCreateUserSettings(args: {
	db: Database;
	userId: number;
}): Promise<UserSettings> {
	const store = getStore(args.db);
	const cached = lruGet(store.users, args.userId);
	if (cached) {
		return cloneUser(cached);
	}

	store.insertUser.run(args.userId, JSON.stringify(DEFAULT_SETTINGS));
	const row = store.selectUser.get(args.userId) as UserRow;
	const user: UserSettings = {
		userId: row.user_id,
		settings: parseSettings(row.settings),
	};
	lruSet(store.users, args.userId, user);
	return cloneUser(user);
}

export async function setUserSetting<K extends keyof Settings>(args: {
	db: Database;
	userId: number;
	key: K;
	value: Settings[K];
}): Promise<void> {
	const store = getStore(args.db);
	const row = store.selectUser.get(args.userId) as UserRow | null;
	if (!row) return;
	const next: Settings = {
		...parseSettings(row.settings),
		[args.key]: args.value,
	};
	store.updateUserSettings.run(JSON.stringify(next), args.userId);
	const cached = store.users.get(args.userId);
	if (cached) {
		cached.settings = next;
	}
}
