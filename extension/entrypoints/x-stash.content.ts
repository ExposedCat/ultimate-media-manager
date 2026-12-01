import { browser } from "wxt/browser";
import type {
	Chat,
	ExtensionRequest,
	ExtensionResponse,
	RequestPayloads,
	ResponsePayloads,
	ShareRequest,
	SharedPost,
	StashedPost,
} from "../lib/protocol";
import { MAX_SELECTION, X_PAGES } from "../lib/settings";
import {
	type XPostTarget,
	snapshotPost,
	xPost,
	xPostTargets,
} from "../lib/x-posts";
import pillCss from "./pill.css?inline";
import "./stash.css";

const stashIcon =
	'<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4.5 2.5h7v11L8 11l-3.5 2.5z"/></svg>';
const planeIcon =
	'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/></svg>';

function button(label: string, className: string) {
	const element = document.createElement("button");
	element.type = "button";
	element.className = className;
	element.setAttribute("aria-label", label);
	element.title = label;
	return element;
}

function request<K extends keyof RequestPayloads>(
	type: K,
	payload: RequestPayloads[K],
) {
	return browser.runtime
		.sendMessage<ExtensionRequest<K>, ExtensionResponse<ResponsePayloads[K]>>({
			type,
			payload,
		} as ExtensionRequest<K>)
		.catch(
			() =>
				({
					ok: false,
					status: 0,
					message: "Couldn’t reach Stash. Please try again.",
				}) as const,
		);
}

function initials(name: string) {
	return (
		name
			.trim()
			.split(/\s+/)
			.slice(0, 2)
			.map((part) => Array.from(part)[0])
			.join("")
			.toUpperCase() || "?"
	);
}

type PendingShare = {
	input: ShareRequest;
	accepted: boolean;
};

export default defineContentScript({
	matches: X_PAGES,
	runAt: "document_idle",
	main(ctx) {
		const selected = new Map<string, StashedPost>();
		const buttons = new Map<
			HTMLElement,
			{ button: HTMLButtonElement; target: XPostTarget }
		>();
		let pending: PendingShare | undefined;
		let sending = false;
		let chatLoad = 0;
		let refreshPending = false;
		let suppressFocusRefresh = false;
		let chats: Chat[] = [];
		let renderedChats: Chat[] | undefined;
		let status = "";
		let action: { label: string; run: () => void } | undefined;

		const host = document.createElement("ummr-stash");
		host.hidden = true;
		const shadow = host.attachShadow({ mode: "closed" });
		const css = new CSSStyleSheet();
		css.replaceSync(pillCss);
		shadow.adoptedStyleSheets = [css];
		const pill = document.createElement("section");
		pill.className = "pill";
		pill.setAttribute("aria-label", "Share stashed posts");
		const plane = document.createElement("span");
		plane.className = "plane";
		plane.innerHTML = planeIcon;
		const count = document.createElement("span");
		count.className = "count";
		const targets = document.createElement("div");
		targets.className = "targets";
		targets.setAttribute("aria-label", "Telegram chats");
		const notice = document.createElement("span");
		notice.className = "status";
		notice.setAttribute("role", "status");
		const actionButton = button("", "action");
		const clear = button("Clear Stash selection", "clear");
		clear.textContent = "×";
		pill.append(plane, count, targets, notice, actionButton, clear);
		shadow.append(pill);
		document.body.append(host);

		const darkMode = matchMedia("(prefers-color-scheme: dark)");
		ctx.addEventListener(darkMode, "change", updateTheme);
		function updateTheme() {
			for (const node of [document.body, document.documentElement]) {
				const bg = getComputedStyle(node).backgroundColor;
				if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") continue;
				host.style.setProperty("--stash-surface", bg);
				const [r = 255, g = 255, b = 255] =
					bg.match(/[\d.]+/g)?.map(Number) ?? [];
				host.toggleAttribute(
					"data-dark",
					r * 0.299 + g * 0.587 + b * 0.114 < 128,
				);
				return;
			}
			host.style.removeProperty("--stash-surface");
			const scheme = getComputedStyle(document.documentElement).colorScheme;
			host.toggleAttribute(
				"data-dark",
				scheme === "dark" || (scheme !== "light" && darkMode.matches),
			);
		}

		function syncButtons() {
			for (const {
				button,
				target: { id },
			} of buttons.values()) {
				const pressed = String(selected.has(id));
				if (button.getAttribute("aria-pressed") !== pressed)
					button.setAttribute("aria-pressed", pressed);
				button.disabled = Boolean(pending);
			}
		}

		function paint() {
			host.hidden = !selected.size && !status;
			count.textContent = `${selected.size} selected`;
			count.setAttribute("aria-label", `${selected.size} selected posts`);
			notice.textContent = status;
			actionButton.hidden = !action;
			actionButton.textContent = action?.label ?? "";
			actionButton.title = action?.label ?? "";
			actionButton.setAttribute("aria-label", action?.label ?? "");
			clear.hidden = sending;
			clear.title = pending ? "Dismiss share status" : "Clear Stash selection";
			clear.setAttribute("aria-label", clear.title);
			const visibleChats = pending ? undefined : chats;
			if (visibleChats !== renderedChats) {
				renderedChats = visibleChats;
				targets.replaceChildren();
				for (const chat of visibleChats ?? []) {
					const chatButton = button(`Send to ${chat.name}`, "chat");
					chatButton.title = chat.name;
					const avatar = document.createElement("span");
					avatar.className = "avatar";
					avatar.textContent = initials(chat.name);
					const label = document.createElement("span");
					label.className = "chat-name";
					label.textContent = chat.name;
					chatButton.append(avatar, label);
					if (chat.avatar?.startsWith("data:image/jpeg;base64,")) {
						const image = document.createElement("img");
						image.alt = "";
						image.src = chat.avatar;
						image.addEventListener("error", () => image.remove(), {
							once: true,
						});
						avatar.append(image);
					}
					chatButton.addEventListener("click", (event) => {
						if (!event.isTrusted || pending || !selected.size) return;
						pending = {
							input: {
								id: crypto.randomUUID(),
								chatId: chat.id,
								posts: [...selected.values()],
							},
							accepted: false,
						};
						void send();
					});
					targets.append(chatButton);
				}
			}
			syncButtons();
		}

		function error(message: string, next?: { label: string; run: () => void }) {
			status = message;
			action = next;
			paint();
		}

		function signIn() {
			void request("account", undefined).then((response) => {
				if (!response.ok)
					error(response.message, { label: "Sign in", run: signIn });
			});
		}

		async function loadChats(silent = false, refresh = false) {
			if (!selected.size || pending) return;
			const attempt = ++chatLoad;
			if (!silent) error("");
			const loading = setTimeout(() => {
				if (
					!silent &&
					attempt === chatLoad &&
					!chats.length &&
					!pending &&
					selected.size
				)
					error("Finding chats…");
			}, 150);
			const response = await request(
				"chats",
				refresh ? { refresh } : undefined,
			);
			clearTimeout(loading);
			if (attempt !== chatLoad || !selected.size || pending) return;
			chats = response.ok ? response.data.chats : [];
			if (!response.ok) {
				error(
					response.message,
					response.status === 401
						? { label: "Sign in", run: signIn }
						: { label: "Retry", run: () => void loadChats(false, true) },
				);
			} else if (!chats.length) {
				error("No Telegram chats available.", {
					label: "Refresh",
					run: () => void loadChats(false, true),
				});
			} else if (
				!silent ||
				!status ||
				action?.label === "Sign in" ||
				action?.label === "Refresh" ||
				action?.label === "Retry" ||
				status === "Finding chats…"
			) {
				error("");
			} else {
				paint();
			}
		}

		function settle(posts: SharedPost[]) {
			let failed = 0;
			let unknown = 0;
			for (const { url, state } of posts) {
				const id = xPost(url)?.id;
				if (state === "failed") {
					failed++;
				} else {
					if (id) selected.delete(id);
					if (state === "unknown") unknown++;
				}
			}
			pending = undefined;
			sending = false;
			if (!selected.size) chats = [];
			if (unknown) error("Delivery couldn’t be confirmed. Check Telegram.");
			else if (failed)
				error("Couldn’t send the selection. Choose a chat to retry.");
			else error("");
		}

		async function send() {
			if (!pending || sending) return;
			sending = true;
			error("Sending…");
			const share = pending;
			let response = share.accepted
				? await request("poll", { id: share.input.id })
				: await request("share", share.input);
			while (response.ok && !ctx.isInvalid) {
				share.accepted = true;
				const posts = response.data.posts;
				if (
					posts.every(({ state }) => state !== "queued" && state !== "sending")
				) {
					settle(posts);
					return;
				}
				await new Promise((resolve) => setTimeout(resolve, 1_500));
				if (ctx.isInvalid) return;
				response = await request("poll", { id: share.input.id });
			}
			if (response.ok || ctx.isInvalid) return;
			sending = false;
			const rejected =
				!share.accepted && [400, 401, 403, 429].includes(response.status);
			if (rejected) pending = undefined;
			if (response.status === 401) {
				chats = [];
				error(response.message, { label: "Sign in", run: signIn });
			} else if (rejected) {
				if (response.status === 403)
					chats = chats.filter(({ id }) => id !== share.input.chatId);
				error(response.message);
			} else {
				error("Delivery status unavailable.", {
					label: "Check share",
					run: () => void send(),
				});
			}
		}

		function toggle(target: XPostTarget) {
			if (pending) return;
			const first = !selected.size;
			if (selected.has(target.id)) selected.delete(target.id);
			else if (selected.size < MAX_SELECTION)
				selected.set(target.id, snapshotPost(target));
			else {
				error(`Choose up to ${MAX_SELECTION} posts.`);
				return;
			}
			if (!selected.size) {
				chatLoad++;
				chats = [];
				error("");
			} else if (first) {
				updateTheme();
				void loadChats();
			} else {
				paint();
			}
		}

		function scan() {
			refreshPending = false;
			if (ctx.isInvalid) return;
			const active = new Set<HTMLElement>();
			for (const target of xPostTargets()) {
				const { element, toolbar, before, quote } = target;
				active.add(element);
				const existing = buttons.get(element);
				if (existing?.button.parentElement === (toolbar ?? element)) {
					existing.target = target;
					continue;
				}
				existing?.button.remove();
				const control = button(
					quote ? "Stash quoted post" : "Stash post",
					"ummr-stash-button",
				);
				control.setAttribute("data-navigation-stop", "");
				control.innerHTML = `${stashIcon}<span>Stash</span>`;
				control.toggleAttribute("data-quote", quote);
				if (!toolbar) {
					control.setAttribute("data-corner", "");
					if (getComputedStyle(element).position === "static")
						element.style.position = "relative";
				}
				control.addEventListener("click", (event) => {
					event.preventDefault();
					event.stopPropagation();
					const current = buttons.get(element);
					if (event.isTrusted && current) toggle(current.target);
				});
				buttons.set(element, { button: control, target });
				(toolbar ?? element).insertBefore(control, before ?? null);
			}
			for (const [element, entry] of buttons) {
				if (active.has(element)) continue;
				entry.button.remove();
				buttons.delete(element);
			}
			syncButtons();
		}

		clear.addEventListener("click", (event) => {
			if (!event.isTrusted || sending) return;
			chatLoad++;
			selected.clear();
			pending = undefined;
			chats = [];
			error("");
		});
		actionButton.addEventListener("click", (event) => {
			if (event.isTrusted) action?.run();
		});
		const observer = new MutationObserver(() => {
			if (refreshPending) return;
			refreshPending = true;
			setTimeout(scan, 75);
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["href", "data-href", "data-testid"],
		});
		ctx.addEventListener(window, "focus", () => {
			if (suppressFocusRefresh) return;
			suppressFocusRefresh = true;
			setTimeout(() => {
				suppressFocusRefresh = false;
			}, 1_000);
			if (pending && !sending && action?.label === "Sign in") void send();
			else void loadChats(true);
		});
		const themeObserver = new MutationObserver(() => {
			if (!host.hidden) updateTheme();
		});
		for (const node of [document.body, document.documentElement]) {
			themeObserver.observe(node, {
				attributes: true,
				attributeFilter: ["style", "class", "data-theme", "data-color-mode"],
			});
		}
		ctx.onInvalidated(() => {
			themeObserver.disconnect();
			observer.disconnect();
			host.remove();
			for (const { button } of buttons.values()) button.remove();
		});
		void request("chats", undefined);
		scan();
	},
});
