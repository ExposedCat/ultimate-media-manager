import type {
	ScreenTimeSettings,
	ScreenTimeSite,
	ScreenTimeState,
} from "./screentime";

export type Chat = { id: number; name: string; avatar?: string };
export type StashedComment = {
	text: string;
	authorName?: string;
	authorHandle?: string;
	authorAvatar?: string;
	likeCount?: number;
};
export type StashedPost = {
	url: string;
	hasVideo: boolean;
	media: string[];
	comments?: StashedComment[];
};
export type ShareRequest = { id: string; chatId: number; posts: StashedPost[] };
export type SharedPost = {
	url: string;
	state: "queued" | "sending" | "sent" | "failed" | "unknown";
};

export type QueueStatus = {
	active: number;
	lastSent: string | null;
	issue: { input: ShareRequest; state: "failed" | "unknown" } | null;
};

export type RequestPayloads = {
	account: undefined;
	chats: { refresh?: boolean; rerank?: boolean } | undefined;
	share: ShareRequest;
	queue: undefined;
	dismiss: { id: string };
	"screentime:get": undefined;
	"screentime:tick": { site: ScreenTimeSite; deltaMs: number };
	"screentime:set": ScreenTimeSettings;
	"screentime:snooze": { site: ScreenTimeSite; minutes?: number };
	"tab:close": undefined;
};

export type ResponsePayloads = {
	account: null;
	chats: { chats: Chat[] };
	share: { posts: SharedPost[] };
	queue: QueueStatus;
	dismiss: null;
	"screentime:get": ScreenTimeState;
	"screentime:tick": ScreenTimeState;
	"screentime:set": ScreenTimeState;
	"screentime:snooze": ScreenTimeState;
	"tab:close": null;
};

export type ExtensionRequest<
	K extends keyof RequestPayloads = keyof RequestPayloads,
> = {
	[T in K]: { type: T; payload: RequestPayloads[T] };
}[K];

export type ExtensionResponse<T> =
	| { ok: true; data: T }
	| {
			ok: false;
			status: number;
			message: string;
	  };
