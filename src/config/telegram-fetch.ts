import { Readable } from "node:stream";

const TELEGRAM_POOL_IDLE_TIMEOUT_MS = 15_000;
const TELEGRAM_POOL_MAX_IDLE_PER_HOST = 2;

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
 * Bridges npm:grammy's Node fetch contract to Deno's native HTTP client with a
 * bounded idle socket pool so stale keep-alive sockets are not reused after idle gaps.
 */
export function createTelegramFetch(options?: {
	client?: Deno.HttpClient;
	fetch?: typeof globalThis.fetch;
}) {
	const ownedClient = options?.client
		? undefined
		: Deno.createHttpClient({
				poolIdleTimeout: TELEGRAM_POOL_IDLE_TIMEOUT_MS,
				poolMaxIdlePerHost: TELEGRAM_POOL_MAX_IDLE_PER_HOST,
			});
	const httpClient = options?.client ?? ownedClient;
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
				? (Readable.toWeb(init.body) as BodyInit)
				: init?.body;
		return baseFetch(input, {
			method: init?.method,
			headers,
			body,
			signal: controller.signal,
			...(httpClient && { client: httpClient }),
		});
	};

	return {
		fetch: telegramFetch as unknown as typeof fetch,
		close: () => ownedClient?.close(),
	};
}
