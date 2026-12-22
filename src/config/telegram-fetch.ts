import { Readable } from "node:stream";

type PolyfillAbortSignal = {
	readonly aborted: boolean;
	addEventListener(
		type: "abort",
		listener: () => void,
		options?: { once?: boolean },
	): void;
	removeEventListener?(type: "abort", listener: () => void): void;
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
		const rawSignal = init?.signal;
		let signal: AbortSignal | undefined;
		let cleanup: (() => void) | undefined;
		if (rawSignal instanceof AbortSignal) {
			signal = rawSignal;
		} else if (rawSignal) {
			const controller = new AbortController();
			if (rawSignal.aborted) {
				controller.abort();
			} else {
				const onAbort = () => controller.abort();
				rawSignal.addEventListener("abort", onAbort, { once: true });
				cleanup = () => rawSignal.removeEventListener?.("abort", onAbort);
			}
			signal = controller.signal;
		}
		const headers = new Headers(init?.headers);
		headers.delete("connection");
		const body =
			init?.body instanceof Readable
				? (Readable.toWeb(init.body) as unknown as RequestInit["body"])
				: init?.body;
		const promise = baseFetch(input, {
			method: init?.method,
			headers,
			body,
			...(signal && { signal }),
		});
		return cleanup ? promise.finally(cleanup) : promise;
	};

	return {
		fetch: telegramFetch as unknown as typeof fetch,
	};
}
