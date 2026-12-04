import { APP_ENV } from "../config/env.ts";

const proxy = APP_ENV.WARP_PROXY;

const PROXY_RETRY_ATTEMPTS = 10;
const PROXY_RETRY_DELAY_MS = 1000;

export const warpFetch: typeof fetch | undefined = proxy
	? warpClientFetch(proxy)
	: undefined;

function warpClientFetch(proxyUrl: string): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const requestInit = { ...init, proxy: proxyUrl } as RequestInit;
		for (let attempt = 1; attempt < PROXY_RETRY_ATTEMPTS; attempt++) {
			try {
				return await fetch(input, requestInit);
			} catch {
				await Bun.sleep(PROXY_RETRY_DELAY_MS);
			}
		}
		return await fetch(input, requestInit);
	}) as typeof fetch;
}
