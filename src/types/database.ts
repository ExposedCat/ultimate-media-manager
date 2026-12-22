import type { Database as SqliteDatabase } from "bun:sqlite";
import type { InputRichMessageWithoutUpload } from "grammy/types";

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
	errors: boolean;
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

export type DeveloperNoticeCounter = {
	chatId: number;
	day: string;
	mediaCount: number;
};

export type DeveloperNoticeRecord = {
	_id: string;
	chatId: number;
	chatType: string;
	mode: "group" | "guest";
	sentAt: Date;
	dismissedAt?: Date;
	cleanMessage: InputRichMessageWithoutUpload;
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
