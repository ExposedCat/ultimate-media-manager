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
		if (!cookie)
			return {
				ok: false,
				status: 401,
				message: "Sign in with Telegram to send posts.",
			};

		let path: string;
		let body: string | undefined;
		switch (request.type) {
			case "chats":
				path = "/api/chats";
				break;
			case "share":
				path = "/api/shares";
				body = JSON.stringify(request.payload);
				break;
			case "poll":
				path = `/api/shares/${encodeURIComponent(request.payload.id)}`;
				break;
			default:
				return { ok: false, status: 400, message: "Unknown Stash action." };
		}
		const response = await fetch(`${origin}${path}`, {
			method: body ? "POST" : "GET",
			headers: {
				Authorization: `Bearer ${cookie.value}`,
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
