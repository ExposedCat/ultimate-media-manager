import { Database as SqliteDatabase } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import type {
	InputRichBlock,
	InputRichMessage,
	InputRichMessageWithoutUpload,
	RichBlock,
	RichBlockCaption,
	RichText,
} from "grammy/types";

import type { BotTelemetryEvents, DownloadContext } from "../types/context.ts";
import type { Database } from "../types/database.ts";

export const DEVELOPER_NOTICE_ID = "lifebox";
export const DEVELOPER_NOTICE_INTERVAL = 30;
export const DEVELOPER_NOTICE_AUTO_ENABLED = false;
export const DEVELOPER_NOTICE_CALLBACK_PATTERN = /^dn:(g|q):([A-Za-z0-9_-]+)$/;

const LIFEBOX_GROUPS_CACHE_TTL_MS = 5 * 60_000;
const LIFEBOX_GROUPS_ERROR_TTL_MS = 60_000;

type LifeboxGroupsCache = {
	path: string;
	groupIds: Set<number> | null;
	expiresAt: number;
};

let lifeboxGroupsCache: LifeboxGroupsCache | null = null;

export function clearLifeboxGroupsCache() {
	lifeboxGroupsCache = null;
}

function readLifeboxGroupIds(sqlitePath: string): Set<number> {
	const sqlite = new SqliteDatabase(sqlitePath, { readonly: true });
	try {
		sqlite.run("PRAGMA query_only = ON");
		sqlite.run("PRAGMA busy_timeout = 100");
		const rows = sqlite
			.query<{ group_id: number }, []>("SELECT group_id FROM groups")
			.all();
		return new Set(rows.map((row) => row.group_id));
	} finally {
		sqlite.close();
	}
}

export function isLifeboxChat(
	chatId: number,
	options: { lifeboxSqlitePath?: string; now?: number } = {},
): boolean {
	const sqlitePath =
		options.lifeboxSqlitePath ??
		(Bun.env.LIFEBOX_SQLITE_PATH?.trim() || undefined);
	if (!sqlitePath) return false;

	const now = options.now ?? Date.now();
	if (
		lifeboxGroupsCache &&
		lifeboxGroupsCache.path === sqlitePath &&
		now < lifeboxGroupsCache.expiresAt
	) {
		return (
			lifeboxGroupsCache.groupIds === null ||
			lifeboxGroupsCache.groupIds.has(chatId)
		);
	}

	const previous =
		lifeboxGroupsCache?.path === sqlitePath
			? lifeboxGroupsCache.groupIds
			: null;
	try {
		const groupIds = readLifeboxGroupIds(sqlitePath);
		lifeboxGroupsCache = {
			path: sqlitePath,
			groupIds,
			expiresAt: now + LIFEBOX_GROUPS_CACHE_TTL_MS,
		};
		return groupIds.has(chatId);
	} catch (error) {
		console.warn("[DeveloperNotice] Failed to read Lifebox groups database", {
			sqlitePath,
			error,
		});
		lifeboxGroupsCache = {
			path: sqlitePath,
			groupIds: previous,
			expiresAt: now + LIFEBOX_GROUPS_ERROR_TTL_MS,
		};
		return previous === null || previous.has(chatId);
	}
}

export function formatNoticeDay(date: Date): string {
	return date.toISOString().slice(0, 10);
}

export function shouldShowDeveloperNotice(mediaCount: number): boolean {
	return (
		mediaCount === 1 ||
		(mediaCount > 0 && mediaCount % DEVELOPER_NOTICE_INTERVAL === 0)
	);
}

export type DeveloperNoticeMode = "group" | "guest";

export type DeveloperNoticeContext = Pick<
	DownloadContext,
	"chat" | "guestMessage" | "from" | "telemetry" | "db"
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

export type DeveloperNoticeChatType = "private" | "group" | "supergroup";

const PRIVATE_DEVELOPER_NOTICE_TEXT =
	"See @Lifebox_Public for amazing chat mood tracking. No ads, no subs, 100% free.";
const GROUP_DEVELOPER_NOTICE_TEXT =
	"📊 Add @Lifebox_Robot for amazing chat statistics. No ads, no subs, 100% free.";

export function buildDeveloperNoticeHtml(
	_callbackData: string,
	chatType: DeveloperNoticeChatType,
) {
	const text =
		chatType === "private"
			? PRIVATE_DEVELOPER_NOTICE_TEXT
			: GROUP_DEVELOPER_NOTICE_TEXT;
	return [
		"<blockquote>",
		`<p>${text}</p>`,
		"<cite>Developer Notice</cite>",
		"</blockquote>",
	].join("\n");
}

export function appendDeveloperNotice<
	T extends InputRichMessage | InputRichMessageWithoutUpload,
>(message: T, callbackData: string, chatType: DeveloperNoticeChatType): T {
	const noticeHtml = buildDeveloperNoticeHtml(callbackData, chatType);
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

function endsWithWhitespace(text: RichText): boolean {
	if (typeof text === "string") return /[ \t]$/.test(text);
	if (Array.isArray(text)) {
		return text.length > 0 && endsWithWhitespace(text[text.length - 1]);
	}
	if ("text" in text) return endsWithWhitespace(text.text);
	return false;
}

function trimTrailingSpace(text: RichText): RichText {
	if (typeof text === "string") return text.replace(/[ \t]+$/, "");
	if (Array.isArray(text) && text.length > 0) {
		const last = trimTrailingSpace(text[text.length - 1]);
		const next =
			last === "" ? text.slice(0, -1) : [...text.slice(0, -1), last];
		return next.length === 0 ? "" : next.length === 1 ? next[0] : next;
	}
	return text;
}

export function stripCustomEmojiFromRichText(text: RichText): RichText {
	if (typeof text === "string") return text;
	if (Array.isArray(text)) {
		const result: RichText[] = [];
		let removedPrevious = false;
		for (const item of text) {
			if (
				typeof item === "object" &&
				!Array.isArray(item) &&
				item.type === "custom_emoji"
			) {
				removedPrevious = true;
				continue;
			}
			let cleaned = stripCustomEmojiFromRichText(item);
			if (removedPrevious) {
				if (
					typeof cleaned === "string" &&
					(result.length === 0 || endsWithWhitespace(result[result.length - 1]))
				) {
					cleaned = cleaned.replace(/^[ \t]+/, "");
				}
				removedPrevious = false;
			}
			if (cleaned !== "" && (!Array.isArray(cleaned) || cleaned.length > 0)) {
				result.push(cleaned);
			}
		}
		if (
			removedPrevious &&
			result.length > 0 &&
			endsWithWhitespace(result[result.length - 1])
		) {
			const trimmed = trimTrailingSpace(result[result.length - 1]);
			if (trimmed === "") {
				result.pop();
			} else {
				result[result.length - 1] = trimmed;
			}
		}
		if (result.length === 0) return "";
		return result.length === 1 ? result[0] : result;
	}
	if (text.type === "custom_emoji") return "";
	if (text.type === "button") {
		return {
			...text,
			button: {
				...text.button,
				text: stripCustomEmojiFromRichText(text.button.text),
			},
		};
	}
	if ("text" in text) {
		const inner = stripCustomEmojiFromRichText(text.text);
		if (inner === "") return "";
		return { ...text, text: inner };
	}
	return text;
}

function stripCustomEmojiFromCaption(
	caption: RichBlockCaption,
): RichBlockCaption {
	return {
		text: stripCustomEmojiFromRichText(caption.text),
		...(caption.credit !== undefined && {
			credit: stripCustomEmojiFromRichText(caption.credit),
		}),
	};
}

export function stripCustomEmojiFromHtml(html: string): string {
	return html
		.replace(/[ \t]*<tg-emoji\b[^>]*>[\s\S]*?<\/tg-emoji>(?=$|<\/)/g, "")
		.replace(/(?<=^|[>\s])<tg-emoji\b[^>]*>[\s\S]*?<\/tg-emoji>[ \t]*/g, "")
		.replace(/<tg-emoji\b[^>]*>[\s\S]*?<\/tg-emoji>/g, "");
}

export function stripCustomEmojiFromRichMessage<
	T extends InputRichMessage | InputRichMessageWithoutUpload,
>(message: T): T {
	if (!message.html) return message;
	return {
		...message,
		html: stripCustomEmojiFromHtml(message.html),
	};
}

export function richBlockToInputBlock(block: RichBlock): InputRichBlock {
	switch (block.type) {
		case "paragraph":
		case "heading":
		case "pre":
		case "footer":
		case "thinking":
			return {
				...block,
				text: stripCustomEmojiFromRichText(block.text),
			};
		case "divider":
		case "mathematical_expression":
		case "anchor":
			return block;
		case "pullquote":
			return {
				...block,
				text: stripCustomEmojiFromRichText(block.text),
				...(block.credit !== undefined && {
					credit: stripCustomEmojiFromRichText(block.credit),
				}),
			};
		case "table":
			return {
				...block,
				cells: block.cells.map((row) =>
					row.map((cell) => ({
						...cell,
						...(cell.text !== undefined && {
							text: stripCustomEmojiFromRichText(cell.text),
						}),
					})),
				),
				...(block.caption !== undefined && {
					caption: stripCustomEmojiFromRichText(block.caption),
				}),
			};
		case "buttons":
			return {
				...block,
				buttons: block.buttons.map((button) => ({
					...button,
					text: stripCustomEmojiFromRichText(button.text),
				})),
			};
		case "map":
			return {
				...block,
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
			};
		case "expandable_blockquote":
			return {
				type: "expandable_blockquote",
				text: stripCustomEmojiFromRichText(block.text),
				...(block.credit !== undefined && {
					credit: stripCustomEmojiFromRichText(block.credit),
				}),
			};
		case "blockquote":
			return {
				type: "blockquote",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.credit !== undefined && {
					credit: stripCustomEmojiFromRichText(block.credit),
				}),
			};
		case "collage":
			return {
				type: "collage",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
			};
		case "slideshow":
			return {
				type: "slideshow",
				blocks: richBlocksToInputBlocks(block.blocks),
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
			};
		case "details":
			return {
				type: "details",
				summary: stripCustomEmojiFromRichText(block.summary),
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
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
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
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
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
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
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
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
			};
		case "document":
			return {
				type: "document",
				document: {
					type: "document",
					media: block.document.file_id,
				},
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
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
				...(block.caption && {
					caption: stripCustomEmojiFromCaption(block.caption),
				}),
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

function incrementDailyMediaCounter(
	db: Database,
	chatId: number,
	day: string,
): number | null {
	const row = db.sqlite
		.query<{ media_count: number }, [number, string]>(
			`INSERT INTO developer_notice_counters (chat_id, day, media_count)
			 VALUES (?, ?, 1)
			 ON CONFLICT(chat_id) DO UPDATE SET
			   media_count = CASE WHEN day = excluded.day THEN media_count + 1 ELSE 1 END,
			   day = excluded.day
			 RETURNING media_count`,
		)
		.get(chatId, day);
	return row?.media_count ?? null;
}

export function getDeveloperNoticeRecord(db: Database, id: string) {
	const row = db.sqlite
		.query<
			{
				id: string;
				chat_id: number;
				chat_type: string;
				mode: "group" | "guest";
				sent_at: number;
				dismissed_at: number | null;
				clean_message: string;
			},
			[string]
		>(
			`SELECT id, chat_id, chat_type, mode, sent_at, dismissed_at, clean_message
			 FROM developer_notices
			 WHERE id = ?`,
		)
		.get(id);
	if (!row) return null;
	return {
		_id: row.id,
		chatId: row.chat_id,
		chatType: row.chat_type,
		mode: row.mode,
		sentAt: new Date(row.sent_at),
		...(row.dismissed_at !== null && {
			dismissedAt: new Date(row.dismissed_at),
		}),
		cleanMessage: JSON.parse(row.clean_message) as InputRichMessageWithoutUpload,
	};
}

export function markDeveloperNoticeDismissed(
	db: Database,
	id: string,
	dismissedAt: Date,
): boolean {
	const result = db.sqlite
		.query(
			`UPDATE developer_notices
			 SET dismissed_at = ?
			 WHERE id = ? AND dismissed_at IS NULL`,
		)
		.run(dismissedAt.getTime(), id);
	return result.changes > 0;
}

export async function reserveDeveloperNotice(
	ctx: DeveloperNoticeContext,
	options: {
		force?: boolean;
		autoEnabled?: boolean;
		now?: Date;
		lifeboxSqlitePath?: string;
	} = {},
): Promise<DeveloperNoticeReservation | null> {
	const chat = ctx.chat;
	const db = ctx.db;
	const force = options.force === true;
	const autoEnabled = options.autoEnabled ?? DEVELOPER_NOTICE_AUTO_ENABLED;
	if (!chat || (!force && !autoEnabled) || (!db && !force)) return null;

	if (chat.type === "channel") return null;
	const isGuest = Boolean(ctx.guestMessage);
	const isGroupChat = chat.type === "group" || chat.type === "supergroup";
	const isGroup = !isGuest && isGroupChat;
	if (!force && !isGuest && !isGroup) return null;

	const mode: DeveloperNoticeMode = isGuest ? "guest" : "group";
	const now = options.now ?? new Date();
	if (
		!force &&
		isGroupChat &&
		isLifeboxChat(chat.id, {
			lifeboxSqlitePath: options.lifeboxSqlitePath,
			now: now.getTime(),
		})
	) {
		return null;
	}

	const day = formatNoticeDay(now);
	let mediaCount: number | undefined;
	let rollbackCounter: () => Promise<void> = async () => {};

	if (!force && db) {
		try {
			const count = incrementDailyMediaCounter(db, chat.id, day);
			if (count === null) return null;
			mediaCount = count;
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
				db.sqlite
					.query(
						`UPDATE developer_notice_counters
						 SET media_count = media_count - 1
						 WHERE chat_id = ? AND day = ? AND media_count > 0`,
					)
					.run(chat.id, day);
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

	const shouldInject =
		force || (mediaCount !== undefined && shouldShowDeveloperNotice(mediaCount));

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

	const sentAt = now;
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
		appendTo: (message) =>
			appendDeveloperNotice(message, callbackData, chat.type),
		prepare: async (cleanMessage) => {
			if (mode !== "guest" || !noticeId || !db) return;
			try {
				db.sqlite
					.query(
						`INSERT INTO developer_notices (id, chat_id, chat_type, mode, sent_at, dismissed_at, clean_message)
						 VALUES (?, ?, ?, 'guest', ?, NULL, ?)
						 ON CONFLICT(id) DO UPDATE SET
						   chat_id = excluded.chat_id,
						   chat_type = excluded.chat_type,
						   mode = excluded.mode,
						   sent_at = excluded.sent_at,
						   dismissed_at = NULL,
						   clean_message = excluded.clean_message`,
					)
					.run(
						noticeId,
						chat.id,
						chat.type,
						sentAt.getTime(),
						JSON.stringify(cleanMessage),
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
					db.sqlite
						.query("DELETE FROM developer_notices WHERE id = ?")
						.run(noticeId);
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
