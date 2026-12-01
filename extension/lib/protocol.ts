export type Chat = { id: number; name: string; avatar?: string };
export type StashedPost = {
	url: string;
	author: string;
	text: string;
	quote: boolean;
	media: string[];
};
export type ShareRequest = { id: string; chatId: number; posts: StashedPost[] };
export type SharedPost = {
	url: string;
	state: "queued" | "sending" | "sent" | "failed" | "unknown";
};

export type RequestPayloads = {
	account: undefined;
	chats: { refresh?: boolean } | undefined;
	share: ShareRequest;
	poll: { id: string };
};

export type ResponsePayloads = {
	account: null;
	chats: { chats: Chat[] };
	share: { posts: SharedPost[] };
	poll: { posts: SharedPost[] };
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
