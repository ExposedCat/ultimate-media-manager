import type { Database as SqliteDatabase } from "bun:sqlite";

export type Settings = {
	/** Allowed original X text languages, ordered by translation preference. */
	languages: string[];
	/** Seconds per slideshow item. Zero disables video conversion. */
	slideshowDelay: number;
	youtubeClip: boolean;
	cleanup: boolean;
	captionReddit: boolean;
	captionSoundcloud: boolean;
	captionInstagram: boolean;
	captionTiktok: boolean;
	captionTwitter: boolean;
	captionYoutube: boolean;
	captionPinterest: boolean;
};

export type Chat = {
	chatId: number;
	title: string;
	settings: Settings;
};

export type UserSettings = {
	userId: number;
	settings: Settings;
};

export type AvatarEmojiRecord = {
	_id: string;
	customEmojiId: string;
	stickerFileId: string;
	packName: string;
	lastUsedAt: Date;
};

export type Database = {
	sqlite: SqliteDatabase;
	cleanupExpired(nowMs?: number): void;
	close(): void;
};
