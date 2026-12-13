import type { InputRichMessageWithoutUpload } from "grammy/types";
import type { Collection } from "mongodb";

export type YoutubeClipUnit = "s" | "m";

export type YoutubeClipSettings = {
	enabled: boolean;
	unit: YoutubeClipUnit;
	/** Default offsets around a link's timecode, in `unit`. */
	before: number;
	after: number;
};

export type Settings = {
	/** Allowed original X text languages, ordered by translation preference. */
	languages: string[];
	/** Seconds per slideshow item. Zero disables video conversion. */
	slideshowDelay: number;
	youtubeClip: YoutubeClipSettings;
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
	chat: Collection<Chat>;
	userSettings: Collection<UserSettings>;
	developerNoticeCounter: Collection<DeveloperNoticeCounter>;
	developerNotice: Collection<DeveloperNoticeRecord>;
	avatarEmoji: Collection<AvatarEmojiRecord>;
};
