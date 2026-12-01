import type { I18n } from "@grammyjs/i18n";
import type { Db } from "mongodb";
import type { Database } from "../types/database.ts";
import type { Bot } from "../types/telegram.ts";
import { StashAuth } from "./auth.ts";
import { StashChats } from "./chats.ts";
import { accountPage, accountStyles } from "./page.ts";
import { parseShare } from "./selection.ts";
import { StashShares } from "./shares.ts";

const privateHeaders = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
};

function json(data: unknown, status = 200) {
	return Response.json(data, { status, headers: privateHeaders });
}

function redirect(location: string, cookies: string[] = []) {
	const headers = new Headers({ ...privateHeaders, Location: location });
	for (const cookie of cookies) headers.append("Set-Cookie", cookie);
	return new Response(null, { status: 303, headers });
}

async function smallJson(request: Request) {
	if (
		!request.body ||
		request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
	)
		return null;
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let length = 0;
	let text = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return JSON.parse(text + decoder.decode());
			length += value.length;
			if (length > 4 * 1024 * 1024) {
				await reader.cancel();
				return null;
			}
			text += decoder.decode(value, { stream: true });
		}
	} catch {
		return null;
	} finally {
		reader.releaseLock();
	}
}

function configuredOrigin(value: string) {
	const url = new URL(value);
	const local =
		url.protocol === "http:" &&
		["localhost", "127.0.0.1"].includes(url.hostname);
	if (
		(!local && url.protocol !== "https:") ||
		url.username ||
		url.password ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	)
		throw new Error(
			"STASH_ORIGIN must be an HTTPS origin or an HTTP loopback origin",
		);
	return url.origin;
}

async function downloadExtension(
	browser: "chromium" | "firefox",
	install = false,
) {
	try {
		const file = await Deno.open(
			new URL(`./public/stash-${browser}.zip`, import.meta.url),
			{ read: true },
		);
		return new Response(file.readable, {
			headers: {
				"Content-Type": install ? "application/x-xpinstall" : "application/zip",
				"Content-Disposition": install
					? 'inline; filename="stash-firefox.xpi"'
					: `attachment; filename="stash-${browser}.zip"`,
				"Cache-Control": "public, max-age=300",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch (error) {
		if (error instanceof Deno.errors.NotFound)
			return new Response("Extension build unavailable", { status: 404 });
		throw error;
	}
}

export async function createStashHandler(
	database: Database,
	mongo: Db,
	bot: Bot,
	i18n: I18n,
) {
	const value = Deno.env.get("STASH_ORIGIN")?.trim();
	if (!value) return undefined;
	const origin = configuredOrigin(value);
	const id =
		Deno.env.get("STASH_TELEGRAM_CLIENT_ID")?.trim() || String(bot.botInfo.id);
	const secret = Deno.env.get("STASH_TELEGRAM_CLIENT_SECRET")?.trim();
	const auth = new StashAuth(mongo, origin, id, secret);
	const chats = new StashChats(
		database,
		bot,
		Number(Deno.env.get("CACHE_CHAT_ID")),
	);
	const shares = new StashShares(mongo, chats, bot, i18n);
	await Promise.all([auth.init(), shares.init()]);

	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const path = url.pathname;
		const method = request.method;
		try {
			if (path === "/" && method === "GET") {
				const account = await auth.account(request);
				return accountPage(
					account,
					auth.configured,
					url.searchParams.has("login_error"),
					request.headers,
				);
			}
			if (path === "/stash.css" && method === "GET") return accountStyles();
			if (path === "/downloads/stash-chromium.zip" && method === "GET") {
				return await downloadExtension("chromium");
			}
			if (path === "/downloads/stash-firefox.zip" && method === "GET") {
				return await downloadExtension("firefox");
			}
			if (path === "/downloads/stash-firefox.xpi" && method === "GET") {
				return await downloadExtension("firefox", true);
			}
			if (
				method === "POST" &&
				(path === "/auth/telegram" || path === "/auth/logout")
			) {
				if (request.headers.get("origin") !== origin) {
					return json({ message: "Unexpected request origin." }, 403);
				}
				if (path === "/auth/logout")
					return redirect("/", [await auth.logout(request)]);
				if (!auth.configured) return redirect("/");
				if (await auth.account(request)) return redirect("/");
				const { url, cookie } = await auth.begin();
				return redirect(url, [cookie]);
			}
			if (path === "/auth/telegram/callback" && method === "GET") {
				try {
					const cookies = await auth.complete(request);
					return cookies ? redirect("/", cookies) : redirect("/?login_error=1");
				} catch (error) {
					console.error(
						"[Stash] Telegram login failed",
						error instanceof Error ? error.message : "Unknown error",
					);
					return redirect("/?login_error=1");
				}
			}
			if (path.startsWith("/api/")) {
				const account = await auth.account(request, true);
				if (!account)
					return json({ message: "Sign in with Telegram to send posts." }, 401);
				if (path === "/api/chats" && method === "GET") {
					return json({
						chats: await shares.rankedChats(
							account,
							url.searchParams.has("refresh"),
						),
					});
				}
				if (path === "/api/shares" && method === "GET")
					return json(await shares.queue(account));
				if (
					path.startsWith("/api/shares/") &&
					path.endsWith("/dismiss") &&
					method === "POST"
				) {
					await shares.dismiss(
						account,
						path.slice("/api/shares/".length, -"/dismiss".length),
					);
					return json(null);
				}
				if (path === "/api/shares" && method === "POST") {
					const input = parseShare(await smallJson(request));
					if (!input)
						return json(
							{ message: "Choose a chat and up to 20 X posts." },
							400,
						);
					const { posts, status } = await shares.start(account, input);
					return json({ posts }, status);
				}
				if (path.startsWith("/api/shares/") && method === "GET") {
					const share = await shares.get(
						account,
						path.slice("/api/shares/".length),
					);
					if (share) return json({ posts: share.posts });
				}
			}
			return json({ message: "Not found." }, 404);
		} catch (error) {
			console.error("[Stash] Request failed", path, error);
			return json({ message: "Stash is temporarily unavailable." }, 503);
		}
	};
}
