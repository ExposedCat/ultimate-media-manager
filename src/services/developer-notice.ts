import { randomBytes } from "node:crypto";
import type {
	InputRichBlock,
	InputRichMessage,
	InputRichMessageWithoutUpload,
	RichBlock,
	RichText,
} from "grammy/types";

import type { BotTelemetryEvents, DownloadContext } from "../types/context.ts";

export const DEVELOPER_NOTICE_ID = "lifebox";
export const DEVELOPER_NOTICE_INTERVAL = 30;
export const DEVELOPER_NOTICE_AUTO_ENABLED = false;
export const LIFEBOX_BOT_USERNAME = "@Lifebox_Robot";
export const DEVELOPER_NOTICE_CALLBACK_PATTERN = /^dn:(g|q):([A-Za-z0-9_-]+)$/;

const MEMBERSHIP_CACHE_TTL_MS = 15 * 60_000;
const MEMBERSHIP_ERROR_TTL_MS = 5 * 60_000;
const LIFEBOX_ID_ERROR_COOLDOWN_MS = 60_000;
const MAX_MEMBERSHIP_CACHE_ENTRIES = 5_000;

export type DeveloperNoticeMode = "group" | "guest";

export type DeveloperNoticeContext = Pick<
	DownloadContext,
	"api" | "chat" | "guestMessage" | "from" | "telemetry" | "db"
>;

export type ParsedDeveloperNoticeCallback =
	| { mode: "group"; sentAtMs: number }
	| { mode: "guest"; noticeId: string };

export type DeveloperNoticeReservation = {
	mode: DeveloperNoticeMode;
	callbackData: string | null;
	appendTo<T extends InputRichMessage | InputRichMessageWithoutUpload>(
		message: T,
	): T;
	prepare(cleanMessage: InputRichMessageWithoutUpload): Promise<void>;
	commit(): Promise<void>;
	rollback(): Promise<void>;
};

type MembershipCacheEntry = {
	isMember: boolean;
	expiresAt: number;
};

type ChatMemberApi = Pick<
	DownloadContext["api"],
	"getChat" | "getChatMember"
>;

let cachedLifeboxUserId: number | null = null;
let lifeboxLookupRetryAfter = 0;
let lifeboxLookupInFlight: Promise<number | null> | null = null;

const membershipCache = new Map<number, MembershipCacheEntry>();
const membershipInFlight = new Map<number, Promise<boolean>>();

export function clearDeveloperNoticeCaches() {
	cachedLifeboxUserId = null;
	lifeboxLookupRetryAfter = 0;
	lifeboxLookupInFlight = null;
	membershipCache.clear();
	membershipInFlight.clear();
}

export function buildDeveloperNoticeHtml(callbackData: string) {
	return [
		"<blockquote>",
		"<p>See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.</p>",
		`<cite>Developer Notice <tg-button type="callback_data" data="${callbackData}">Dismiss</tg-button></cite>`,
		"</blockquote>",
	].join("\n");
}

export function appendDeveloperNotice<
	T extends InputRichMessage | InputRichMessageWithoutUpload,
>(message: T, callbackData: string): T {
	const noticeHtml = buildDeveloperNoticeHtml(callbackData);
	return {
		...message,
		html: [message.html, noticeHtml].filter(Boolean).join("\n"),
	};
}

export function parseDeveloperNoticeCallback(
	data: string,
): ParsedDeveloperNoticeCallback | null {
	const match = data.match(DEVELOPER_NOTICE_CALLBACK_PATTERN);
	if (!match) return null;
	const [, modeFlag, token] = match;
	if (modeFlag === "g") {
		const sentAtMs = Number.parseInt(token, 36);
		if (!Number.isSafeInteger(sentAtMs) || sentAtMs <= 0) return null;
		return { mode: "group", sentAtMs };
	}
	return { mode: "guest", noticeId: token };
}

function richTextHasDeveloperNoticeButton(text: RichText): boolean {
	if (typeof text === "string") return false;
	if (Array.isArray(text)) {
		return text.some(richTextHasDeveloperNoticeButton);
	}
	if (text.type === "button") {
		return (
			"callback_data" in text.button &&
			DEVELOPER_NOTICE_CALLBACK_PATTERN.test(text.button.callback_data)
		);
	}
	if ("text" in text) {
		return richTextHasDeveloperNoticeButton(text.text);
	}
	return false;
}

export function isDeveloperNoticeBlock(block: RichBlock): boolean {
	return (
		block.type === "blockquote" &&
		block.credit !== undefined &&
		richTextHasDeveloperNoticeButton(block.credit)
	);
}

export function richBlockToInputBlock(block: RichBlock): InputRichBlock {
	switch (block.type) {
		case "paragraph":
		case "heading":
		case "pre":
		case "footer":
		case "divider":
		case "mathematical_expression":
		case "anchor":
		case "pullquote":
		case "table":
		case "buttons":
		case "map":
		case "thinking":
			return block;
		case "expandable_blockquote":
			return {
				type: "expandable_blockquote",
				text: block.text,
				...(block.credit !== undefined && { credit: block.credit }),
			};
		case "blockquote":
			return {
				type: "blockquote",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.credit !== undefined && { credit: block.credit }),
			};
		case "collage":
			return {
				type: "collage",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.caption && { caption: block.caption }),
			};
		case "slideshow":
			return {
				type: "slideshow",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.caption && { caption: block.caption }),
			};
		case "details":
			return {
				type: "details",
				summary: block.summary,
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.is_open && { is_open: block.is_open }),
			};
		case "list":
			return {
				type: "list",
				items: block.items.map(({ label: _label, blocks, ...rest }) => ({
					...rest,
					blocks: richBlocksToInputBlocks(blocks),
				})),
			};
		case "photo": {
			const best = block.photo[block.photo.length - 1];
			return {
				type: "photo",
				photo: {
					type: "photo",
					media: best.file_id,
					...(block.has_spoiler && { has_spoiler: true }),
				},
				...(block.caption && { caption: block.caption }),
			};
		}
		case "video":
			return {
				type: "video",
				video: {
					type: "video",
					media: block.video.file_id,
					supports_streaming: true,
					...(block.video.width && { width: block.video.width }),
					...(block.video.height && { height: block.video.height }),
					...(block.video.duration && { duration: block.video.duration }),
					...(block.has_spoiler && { has_spoiler: true }),
				},
				...(block.caption && { caption: block.caption }),
			};
		case "animation":
			return {
				type: "animation",
				animation: {
					type: "animation",
					media: block.animation.file_id,
					...(block.animation.width && { width: block.animation.width }),
					...(block.animation.height && { height: block.animation.height }),
					...(block.animation.duration && {
						duration: block.animation.duration,
					}),
					...(block.has_spoiler && { has_spoiler: true }),
				},
				...(block.caption && { caption: block.caption }),
			};
		case "audio":
			return {
				type: "audio",
				audio: {
					type: "audio",
					media: block.audio.file_id,
					...(block.audio.duration && { duration: block.audio.duration }),
					...(block.audio.performer && { performer: block.audio.performer }),
					...(block.audio.title && { title: block.audio.title }),
				},
				...(block.caption && { caption: block.caption }),
			};
		case "document":
			return {
				type: "document",
				document: {
					type: "document",
					media: block.document.file_id,
				},
				...(block.caption && { caption: block.caption }),
			};
		case "voice_note":
			return {
				type: "voice_note",
				voice_note: {
					type: "voice_note",
					media: block.voice_note.file_id,
					...(block.voice_note.duration && {
						duration: block.voice_note.duration,
					}),
				},
				...(block.caption && { caption: block.caption }),
			};
		default: {
			const exhaustive: never = block;
			return exhaustive;
		}
	}
}

export function richBlocksToInputBlocks(blocks: RichBlock[]): InputRichBlock[] {
	return blocks.map(richBlockToInputBlock);
}

export function stripDeveloperNoticeBlocks(blocks: RichBlock[]): {
	removed: boolean;
	blocks: InputRichBlock[];
} {
	const remaining = blocks.filter((block) => !isDeveloperNoticeBlock(block));
	if (remaining.length === blocks.length || remaining.length === 0) {
		return { removed: false, blocks: [] };
	}
	return { removed: true, blocks: richBlocksToInputBlocks(remaining) };
}

async function resolveLifeboxUserId(api: ChatMemberApi): Promise<number | null> {
	if (cachedLifeboxUserId !== null) return cachedLifeboxUserId;
	if (Date.now() < lifeboxLookupRetryAfter) return null;
	if (lifeboxLookupInFlight) return lifeboxLookupInFlight;

	lifeboxLookupInFlight = (async () => {
		try {
			const chat = await api.getChat(LIFEBOX_BOT_USERNAME);
			cachedLifeboxUserId = chat.id;
			return chat.id;
		} catch (error) {
			lifeboxLookupRetryAfter = Date.now() + LIFEBOX_ID_ERROR_COOLDOWN_MS;
			console.warn("[DeveloperNotice] Failed to resolve Lifebox bot user ID", {
				username: LIFEBOX_BOT_USERNAME,
				error,
			});
			return null;
		} finally {
			lifeboxLookupInFlight = null;
		}
	})();

	return lifeboxLookupInFlight;
}

function setMembershipCache(chatId: number, entry: MembershipCacheEntry) {
	if (membershipCache.has(chatId)) {
		membershipCache.delete(chatId);
	} else if (membershipCache.size >= MAX_MEMBERSHIP_CACHE_ENTRIES) {
		const oldest = membershipCache.keys().next().value;
		if (oldest !== undefined) membershipCache.delete(oldest);
	}
	membershipCache.set(chatId, entry);
}

export async function isLifeboxMember(
	api: ChatMemberApi,
	chatId: number,
): Promise<boolean> {
	const now = Date.now();
	const cached = membershipCache.get(chatId);
	if (cached && now < cached.expiresAt) {
		return cached.isMember;
	}

	const pending = membershipInFlight.get(chatId);
	if (pending) return pending;

	const request = (async () => {
		const lifeboxUserId = await resolveLifeboxUserId(api);
		if (lifeboxUserId === null) return true;
		try {
			const member = await api.getChatMember(chatId, lifeboxUserId);
			const isMember =
				member.status === "creator" ||
				member.status === "administrator" ||
				member.status === "member" ||
				(member.status === "restricted" && member.is_member);
			setMembershipCache(chatId, {
				isMember,
				expiresAt: Date.now() + MEMBERSHIP_CACHE_TTL_MS,
			});
			return isMember;
		} catch (error) {
			console.warn("[DeveloperNotice] Failed to check Lifebox membership", {
				chatId,
				lifeboxUserId,
				error,
			});
			setMembershipCache(chatId, {
				isMember: true,
				expiresAt: Date.now() + MEMBERSHIP_ERROR_TTL_MS,
			});
			return true;
		} finally {
			membershipInFlight.delete(chatId);
		}
	})();

	membershipInFlight.set(chatId, request);
	return request;
}

export function emitDeveloperNoticeTelemetry(
	telemetry: DownloadContext["telemetry"],
	attributes: BotTelemetryEvents["developer_notice"],
) {
	try {
		telemetry?.event("developer_notice", attributes);
	} catch (error) {
		console.warn("[DeveloperNotice] Failed to emit telemetry event", {
			action: attributes.action,
			chatId: attributes.chat_id,
			error,
		});
	}
}

export async function reserveDeveloperNotice(
	ctx: DeveloperNoticeContext,
	options: { force?: boolean; autoEnabled?: boolean } = {},
): Promise<DeveloperNoticeReservation | null> {
	const chat = ctx.chat;
	const db = ctx.db;
	const force = options.force === true;
	const autoEnabled = options.autoEnabled ?? DEVELOPER_NOTICE_AUTO_ENABLED;
	if (!chat || (!force && !autoEnabled) || (!db && !force)) return null;

	const isGuest = Boolean(ctx.guestMessage);
	const isGroup =
		!isGuest && (chat.type === "group" || chat.type === "supergroup");
	if (!force && !isGuest && !isGroup) return null;
	if (force && chat.type === "channel") return null;

	const mode: DeveloperNoticeMode = isGuest ? "guest" : "group";
	let mediaCount: number | undefined;
	let rollbackCounter: () => Promise<void> = async () => {};

	if (!force && db) {
		try {
			const updated = await db.developerNoticeCounter.findOneAndUpdate(
				{ chatId: chat.id },
				{ $inc: { mediaCount: 1 } },
				{ upsert: true, returnDocument: "after" },
			);
			if (!updated.value) return null;
			mediaCount = updated.value.mediaCount;
		} catch (error) {
			console.warn("[DeveloperNotice] Failed to increment chat media counter", {
				chatId: chat.id,
				mode,
				error,
			});
			return null;
		}

		let rolledBack = false;
		rollbackCounter = async () => {
			if (rolledBack) return;
			rolledBack = true;
			try {
				await db.developerNoticeCounter.updateOne(
					{ chatId: chat.id, mediaCount: { $gt: 0 } },
					{ $inc: { mediaCount: -1 } },
				);
			} catch (error) {
				console.warn(
					"[DeveloperNotice] Failed to rollback chat media counter",
					{
						chatId: chat.id,
						mode,
						error,
					},
				);
			}
		};
	}

	const shouldCheckNotice =
		force ||
		(mediaCount !== undefined && mediaCount % DEVELOPER_NOTICE_INTERVAL === 0);
	let shouldInject = shouldCheckNotice;
	if (!force && shouldCheckNotice && mode === "group") {
		shouldInject = !(await isLifeboxMember(ctx.api, chat.id));
	}

	if (!shouldInject) {
		return {
			mode,
			callbackData: null,
			appendTo: (message) => message,
			prepare: async () => {},
			commit: async () => {},
			rollback: rollbackCounter,
		};
	}

	const sentAt = new Date();
	const noticeId =
		mode === "guest" ? randomBytes(9).toString("base64url") : null;
	const callbackData =
		mode === "guest"
			? `dn:q:${noticeId}`
			: `dn:g:${sentAt.getTime().toString(36)}`;
	const chatTitle = "title" in chat && chat.title ? chat.title : undefined;
	let storedGuestNotice = false;

	return {
		mode,
		callbackData,
		appendTo: (message) => appendDeveloperNotice(message, callbackData),
		prepare: async (cleanMessage) => {
			if (mode !== "guest" || !noticeId || !db) return;
			try {
				await db.developerNotice.replaceOne(
					{ _id: noticeId },
					{
						chatId: chat.id,
						chatType: chat.type,
						mode: "guest",
						sentAt,
						cleanMessage,
					},
					{ upsert: true },
				);
				storedGuestNotice = true;
			} catch (error) {
				console.warn("[DeveloperNotice] Failed to store guest notice", {
					chatId: chat.id,
					noticeId,
					error,
				});
			}
		},
		commit: async () => {
			emitDeveloperNoticeTelemetry(ctx.telemetry, {
				notice: DEVELOPER_NOTICE_ID,
				action: "sent",
				mode,
				chat_id: String(chat.id),
				chat_type: chat.type,
				...(chatTitle && { chat_title: chatTitle }),
				...(ctx.from && { user_id: String(ctx.from.id) }),
				...(mediaCount !== undefined && { media_count: mediaCount }),
				sent_at_ms: sentAt.getTime(),
			});
		},
		rollback: async () => {
			await rollbackCounter();
			if (storedGuestNotice && noticeId && db) {
				storedGuestNotice = false;
				try {
					await db.developerNotice.deleteOne({ _id: noticeId });
				} catch (error) {
					console.warn("[DeveloperNotice] Failed to clean up guest notice", {
						chatId: chat.id,
						noticeId,
						error,
					});
				}
			}
		},
	};
}
