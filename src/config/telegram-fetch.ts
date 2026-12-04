import { Readable } from "node:stream";

type PolyfillAbortSignal = {
	readonly aborted: boolean;
	addEventListener(
		type: "abort",
		listener: () => void,
		options?: { once?: boolean },
	): void;
};

type GrammyFetchInit = Omit<RequestInit, "body" | "signal"> & {
	body?: RequestInit["body"] | Readable;
	signal?: PolyfillAbortSignal | AbortSignal | null;
};

/**
 * Bridges npm:grammy's Node fetch contract to Bun's native fetch client so
 * requests do not go through node-fetch's keep-alive Agent pool.
 */
export function createTelegramFetch(options?: {
	fetch?: typeof globalThis.fetch;
}) {
	const baseFetch = options?.fetch ?? globalThis.fetch;

	const telegramFetch = (
		input: string | URL | Request,
		init?: GrammyFetchInit,
	): Promise<Response> => {
		const controller = new AbortController();
		const signal = init?.signal;
		if (signal) {
			if (signal.aborted) {
				controller.abort();
			} else {
				signal.addEventListener("abort", () => controller.abort(), {
					once: true,
				});
			}
		}
		const headers = new Headers(init?.headers);
		headers.delete("connection");
		const body =
			init?.body instanceof Readable
				? (Readable.toWeb(init.body) as unknown as RequestInit["body"])
				: init?.body;
		return baseFetch(input, {
			method: init?.method,
			headers,
			body,
			signal: controller.signal,
		});
	};

	return {
		fetch: telegramFetch as unknown as typeof fetch,
	};
}
