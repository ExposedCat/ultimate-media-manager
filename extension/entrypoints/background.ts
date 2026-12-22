import { browser } from "wxt/browser";
import type { ExtensionRequest, ExtensionResponse } from "../lib/protocol";
import { DEFAULT_ORIGIN } from "../lib/settings";

function tabCookieStore(tab: object | undefined) {
	return tab && "cookieStoreId" in tab && typeof tab.cookieStoreId === "string"
		? tab.cookieStoreId
		: undefined;
}

export default defineBackground(() => {
	const origin = new URL(import.meta.env.WXT_STASH_ORIGIN || DEFAULT_ORIGIN)
		.origin;
	const cookieName = origin.startsWith("https:")
		? "__Host-ummr_session"
		: "ummr_session";

	const openAccount = (storeId?: string) =>
		browser.tabs.create({
			url: origin,
			...(storeId && { cookieStoreId: storeId }),
		});

	browser.runtime.onInstalled.addListener(({ reason }) => {
		if (reason === "install") void openAccount();
	});
	browser.action.onClicked.addListener((tab) => {
		void openAccount(tabCookieStore(tab));
	});

	// The cookie store and current session identify the browser account, including
	// Firefox containers. Nothing from this cache is written to disk.
	const chats = new Map<
		string,
		{
			token: string;
			inFlight: boolean;
			result: Promise<ExtensionResponse<unknown>>;
		}
	>();
	const queues = new Map<
		string,
		{
			token: string;
			expiresAt: number;
			result: Promise<ExtensionResponse<unknown>>;
		}
	>();
	const QUEUE_COALESCE_MS = 750;

	async function handle(
		request: ExtensionRequest,
		storeId: string | undefined,
	): Promise<ExtensionResponse<unknown>> {
		if (request.type === "account") {
			await openAccount(storeId);
			return { ok: true, data: null };
		}
		const cookie = await browser.cookies.get({
			name: cookieName,
			url: origin,
			storeId,
		});
		const store = cookie?.storeId ?? storeId ?? "";
		if (!cookie) {
			chats.delete(store);
			queues.delete(store);
			return {
				ok: false,
				status: 401,
				message: "Sign in with Telegram to send posts.",
			};
		}

		let path: string;
		let body: string | undefined;
		switch (request.type) {
			case "chats": {
				const cached = chats.get(store);
				if (
					cached?.token === cookie.value &&
					!request.payload?.rerank &&
					(!request.payload?.refresh || cached.inFlight)
				)
					return cached.result;
				const path = request.payload?.refresh
					? "/api/chats?refresh=1"
					: "/api/chats";
				const result = api(path, cookie.value);
				const entry = {
					token: cookie.value,
					inFlight: true,
					result,
				};
				chats.set(store, entry);
				try {
					const response = await result;
					if (response.ok) entry.inFlight = false;
					return response;
				} finally {
					if (entry.inFlight && chats.get(store) === entry) chats.delete(store);
				}
			}
			case "share":
				queues.delete(store);
				path = "/api/shares";
				body = JSON.stringify(request.payload);
				break;
			case "queue": {
				const now = Date.now();
				const cached = queues.get(store);
				if (cached?.token === cookie.value && now < cached.expiresAt) {
					return cached.result;
				}
				const result = api("/api/shares", cookie.value);
				const entry = {
					token: cookie.value,
					expiresAt: now + QUEUE_COALESCE_MS,
					result,
				};
				queues.set(store, entry);
				try {
					const response = await result;
					if (!response.ok && queues.get(store) === entry) {
						queues.delete(store);
					}
					return response;
				} catch (error) {
					if (queues.get(store) === entry) queues.delete(store);
					throw error;
				}
			}
			case "dismiss":
				queues.delete(store);
				path = `/api/shares/${encodeURIComponent(request.payload.id)}/dismiss`;
				body = "{}";
				break;
			default:
				return { ok: false, status: 400, message: "Unknown Stash action." };
		}
		const response = await api(path, cookie.value, body);
		if (
			!response.ok &&
			[401, 403].includes(response.status) &&
			chats.get(store)?.token === cookie.value
		)
			chats.delete(store);
		return response;
	}

	async function api(
		path: string,
		token: string,
		body?: string,
	): Promise<ExtensionResponse<unknown>> {
		const response = await fetch(`${origin}${path}`, {
			method: body ? "POST" : "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				...(body && { "Content-Type": "application/json" }),
			},
			body,
			credentials: "omit",
			redirect: "error",
			signal: AbortSignal.timeout(25_000),
		});
		const data = await response.json();
		if (response.ok) return { ok: true, data };
		return {
			ok: false,
			status: response.status,
			message:
				typeof data.message === "string"
					? data.message
					: "Stash is temporarily unavailable.",
		};
	}

	browser.runtime.onMessage.addListener(
		(request: ExtensionRequest, sender, respond) => {
			if (
				!request ||
				sender.id !== browser.runtime.id ||
				sender.frameId !== 0 ||
				!/^https:\/\/(?:www\.)?x\.com\//.test(sender.url ?? "")
			)
				return false;
			void handle(request, tabCookieStore(sender.tab)).then(respond, () => {
				respond({
					ok: false,
					status: 0,
					message: "Couldn’t reach Stash. Please try again.",
				});
			});
			return true;
		},
	);
});
