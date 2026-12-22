import { APP_ENV } from "../config/env.ts";

const proxy = APP_ENV.WARP_PROXY;

const PROXY_RETRY_ATTEMPTS = 10;
const INITIAL_RETRY_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1_000;

export const warpFetch: typeof fetch | undefined = proxy
	? warpClientFetch(proxy)
	: undefined;

function warpClientFetch(proxyUrl: string): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const requestInit = { ...init, proxy: proxyUrl } as RequestInit;
		let delay = INITIAL_RETRY_DELAY_MS;
		for (let attempt = 1; attempt < PROXY_RETRY_ATTEMPTS; attempt++) {
			try {
				return await fetch(input, requestInit);
			} catch (error) {
				if (init?.signal?.aborted) {
					throw error;
				}
				await Bun.sleep(delay);
				delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
			}
		}
		return await fetch(input, requestInit);
	}) as typeof fetch;
}
