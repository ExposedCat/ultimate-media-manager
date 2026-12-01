export type Chat = { id: number; name: string; avatar?: string };
export type StashedPost = {
	url: string;
	hasVideo: boolean;
	media: string[];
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
};

export type ResponsePayloads = {
	account: null;
	chats: { chats: Chat[] };
	share: { posts: SharedPost[] };
	queue: QueueStatus;
	dismiss: null;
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
