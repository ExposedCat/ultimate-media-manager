import type { ContentScriptContext } from "wxt/utils/content-script-context";
import { browser } from "wxt/browser";
import pillCss from "../entrypoints/pill.css?inline";
import type {
	Chat,
	ExtensionRequest,
	ExtensionResponse,
	QueueStatus,
	RequestPayloads,
	ResponsePayloads,
	ShareRequest,
	StashedPost,
} from "./protocol";
import type { ScreenTimeSite } from "./screentime";
import { mountScreenTimeGuard } from "./screentime-guard";
import { MAX_SELECTION } from "./settings";
import { platformPost } from "./platform-urls";
import { xPost } from "./x-posts";
import { ytPost } from "./yt-shorts";

export type StashTarget = {
	id: string;
	url: string;
	element: HTMLElement;
	toolbar?: HTMLElement;
	before?: Element;
	quote: boolean;
	label?: string;
	buttonStyle?: "x" | "yt-short" | "floating" | "page-fab" | "comment";
};

export type StashAdapter<T extends StashTarget = StashTarget> = {
	site?: ScreenTimeSite;
	isActivePage: () => boolean;
	isScreenTimeActive?: () => boolean;
	findTargets: (reuse?: ReadonlyMap<HTMLElement, T>) => T[];
	snapshot: (target: T) => StashedPost;
	dirtyCardSelector: string;
	observeAttributeFilter: string[];
	onRouteChange?: (callback: () => void) => () => void;
};

const stashIcon =
	'<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4.5 2.5h7v11L8 11l-3.5 2.5z"/></svg>';
const planeIcon =
	'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/></svg>';
const reloadIcon =
	'<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.35-3.42L13 6"/><path d="M13 2.5V6H9.5"/></svg>';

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

function parseRestoredId(url: string): string | undefined {
	return xPost(url)?.id ?? ytPost(url)?.id ?? platformPost(url)?.id;
}

function mergeSelectedPosts(entries: StashedPost[]): StashedPost[] {
	const byUrl = new Map<string, StashedPost>();
	for (const entry of entries) {
		const existing = byUrl.get(entry.url);
		if (!existing) {
			byUrl.set(entry.url, {
				url: entry.url,
				hasVideo: entry.hasVideo,
				media: [...entry.media],
				...(entry.comments?.length ? { comments: [...entry.comments] } : {}),
			});
			continue;
		}
		existing.hasVideo = existing.hasVideo || entry.hasVideo;
		if (existing.media.length === 0 && entry.media.length > 0) {
			existing.media = [...entry.media];
		}
		if (entry.comments?.length) {
			existing.comments = [...(existing.comments ?? []), ...entry.comments].slice(0, 20);
		}
	}
	return [...byUrl.values()];
}

export function mountStashController<T extends StashTarget>(
	ctx: ContentScriptContext,
	adapter: StashAdapter<T>,
) {
	const selected = new Map<string, StashedPost>();
	const buttons = new Map<
		HTMLElement,
		{ button: HTMLButtonElement; target: T }
	>();
	const dirtyElements = new Set<HTMLElement>();
	let pending: ShareRequest | undefined;
	let queue: QueueStatus = { active: 0, issue: null, lastSent: null };
	let queuePoll = 0;
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let scanTimer: ReturnType<typeof setTimeout> | undefined;
	let sending = false;
	let reloadingChats = false;
	let chatLoad = 0;
	let refreshPending = false;
	let suppressFocusRefresh = false;
	let chats: Chat[] = [];
	let renderedChats: Chat[] | undefined;
	let status = "";
	let action: { label: string; run: () => void } | undefined;
	let buttonAction: (() => void) | undefined;

	const screenTime = adapter.site
		? mountScreenTimeGuard(
				ctx,
				adapter.site,
				adapter.isScreenTimeActive ?? adapter.isActivePage,
			)
		: undefined;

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
	targets.addEventListener(
		"wheel",
		(event) => {
			if (targets.scrollWidth <= targets.clientWidth) return;
			if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
				event.preventDefault();
				targets.scrollLeft += event.deltaY;
			}
		},
		{ passive: false },
	);
	const reload = button("Reload Telegram chats", "reload");
	reload.innerHTML = reloadIcon;
	const notice = document.createElement("span");
	notice.className = "status";
	notice.setAttribute("role", "status");
	const actionButton = button("", "action");
	const clear = button("Clear Stash selection", "clear");
	clear.textContent = "×";
	pill.append(plane, count, targets, reload, notice, actionButton, clear);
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
		const issue = !selected.size && queue.issue;
		const showIssue = issue && !status;
		const queueText =
			queue.active === 1
				? "1 share in progress"
				: `${queue.active} shares in progress`;
		const shouldHide =
			!selected.size &&
			!status &&
			!queue.active &&
			!issue;
		host.hidden = shouldHide || (!adapter.isActivePage() && !selected.size && !status);
		plane.hidden = Boolean(selected.size);
		count.hidden = !selected.size;
		const next =
			showIssue && issue.state === "failed"
				? { label: "Restore selection", run: () => void dismiss(true) }
				: action;
		count.textContent = String(selected.size);
		count.title = `${selected.size} selected`;
		count.setAttribute("aria-label", `${selected.size} selected items`);
		notice.textContent =
			status ||
			(showIssue
				? issue.state === "failed"
					? "Couldn’t send the selection."
					: "Delivery unconfirmed. Check Telegram."
				: queue.active
					? queueText
					: "");
		buttonAction = next?.run;
		actionButton.hidden = !next;
		actionButton.textContent = next?.label ?? "";
		actionButton.title = next?.label ?? "";
		actionButton.setAttribute("aria-label", next?.label ?? "");
		clear.hidden = sending || (!selected.size && !status && !issue);
		clear.title =
			pending || issue || !selected.size
				? "Dismiss share status"
				: "Clear Stash selection";
		clear.setAttribute("aria-label", clear.title);
		const visibleChats = pending || !selected.size ? undefined : chats;
		reload.hidden = !visibleChats?.length;
		reload.disabled = reloadingChats;
		reload.toggleAttribute("data-loading", reloadingChats);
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
						id: crypto.randomUUID(),
						chatId: chat.id,
						posts: mergeSelectedPosts([...selected.values()]),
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

	async function loadChats(silent = false, refresh = false, rerank = false) {
		if (!selected.size || pending || (!refresh && reloadingChats)) return;
		const attempt = ++chatLoad;
		if (refresh) reloadingChats = true;
		if (!silent) error("");
		else if (refresh) paint();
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
		const response = await request("chats", { refresh, rerank });
		clearTimeout(loading);
		if (attempt !== chatLoad) return;
		reloadingChats = false;
		if (!selected.size || pending) {
			paint();
			return;
		}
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

	async function syncQueue() {
		if (!adapter.isActivePage() && !selected.size && !queue.active) return;
		const attempt = ++queuePoll;
		clearTimeout(pollTimer);
		const response = await request("queue", undefined);
		if (ctx.isInvalid || attempt !== queuePoll) return;
		if (response.ok) {
			const changed =
				response.data.lastSent !== queue.lastSent ||
				response.data.active < queue.active;
			queue = response.data;
			if (changed) {
				if (selected.size) void loadChats(true, false, true);
				else void request("chats", { rerank: true });
			}
			paint();
			if (!host.hidden) updateTheme();
		} else if (response.status === 401) {
			queue = { active: 0, issue: null, lastSent: null };
			paint();
			return;
		}
		if ((!response.ok || queue.active) && !document.hidden)
			pollTimer = setTimeout(syncQueue, response.ok ? 1500 : 5000);
	}

	async function dismiss(restore = false) {
		const issue = queue.issue;
		if (!issue || selected.size || sending) return;
		if (restore) {
			for (const post of issue.input.posts) {
				const id = parseRestoredId(post.url);
				if (id) selected.set(id, post);
			}
			void loadChats();
		}
		const result = await request("dismiss", { id: issue.input.id });
		if (!result.ok) error(result.message);
		void syncQueue();
	}

	async function send() {
		if (!pending || sending) return;
		sending = true;
		error("Queuing…");
		const share = pending;
		const response = await request("share", share);
		if (ctx.isInvalid) return;
		sending = false;
		if (response.ok) {
			chatLoad++;
			pending = undefined;
			selected.clear();
			chats = [];
			queue = { ...queue, active: queue.active + 1 };
			error("");
			void syncQueue();
			return;
		}
		const rejected = [400, 401, 403, 429].includes(response.status);
		if (rejected) pending = undefined;
		if (response.status === 401) {
			chats = [];
			error(response.message, { label: "Sign in", run: signIn });
		} else if (rejected) {
			error(response.message);
		} else {
			error("Couldn’t confirm the share was queued.", {
				label: "Retry",
				run: () => void send(),
			});
		}
	}

	function toggle(target: T) {
		if (pending) return;
		const first = !selected.size;
		if (selected.has(target.id)) selected.delete(target.id);
		else if (selected.size < MAX_SELECTION)
			selected.set(target.id, adapter.snapshot(target));
		else {
			error(`Choose up to ${MAX_SELECTION} items.`);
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
		scanTimer = undefined;
		if (ctx.isInvalid) return;
		const reuse = new Map<HTMLElement, T>();
		for (const [element, entry] of buttons) {
			if (
				!dirtyElements.has(element) &&
				element.isConnected &&
				entry.button.parentElement === (entry.target.toolbar ?? element)
			) {
				reuse.set(element, entry.target);
			}
		}
		dirtyElements.clear();
		const active = new Set<HTMLElement>();
		for (const target of adapter.findTargets(reuse)) {
			const { element, toolbar, before, quote, label, buttonStyle } = target;
			active.add(element);
			const existing = buttons.get(element);
			if (existing?.button.parentElement === (toolbar ?? element)) {
				existing.target = target;
				continue;
			}
			existing?.button.remove();
			const control = button(
				label ?? (quote ? "Stash quoted post" : "Stash post"),
				"ummr-stash-button",
			);
			control.setAttribute("data-navigation-stop", "");
			if (buttonStyle === "yt-short" && toolbar) {
				control.setAttribute("data-yt-short", "");
				control.innerHTML = `<span class="ummr-yt-circle">${stashIcon}</span><span class="ummr-yt-label">Stash</span>`;
			} else if (buttonStyle === "page-fab") {
				control.setAttribute("data-page-fab", "");
				control.innerHTML = `${stashIcon}<span>Stash</span>`;
			} else {
				if (buttonStyle === "comment") {
					control.setAttribute("data-comment", "");
				}
				control.innerHTML = stashIcon;
			}
			control.toggleAttribute("data-quote", quote);
			if (!toolbar && buttonStyle !== "page-fab") {
				control.setAttribute("data-corner", "");
				if (buttonStyle === "yt-short" || buttonStyle === "floating") {
					control.setAttribute("data-yt-corner", "");
				}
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
			const parent = toolbar ?? element;
			const anchor = before && before.parentElement === parent ? before : null;
			parent.insertBefore(control, anchor);
		}
		for (const [element, entry] of buttons) {
			if (active.has(element)) continue;
			entry.button.remove();
			buttons.delete(element);
		}
		syncButtons();
		paint();
	}

	function scheduleScan() {
		if (refreshPending) return;
		refreshPending = true;
		scanTimer = setTimeout(scan, 75);
	}

	clear.addEventListener("click", (event) => {
		if (!event.isTrusted || sending) return;
		if (!selected.size && queue.issue && !status) {
			void dismiss();
			return;
		}
		chatLoad++;
		reloadingChats = false;
		selected.clear();
		pending = undefined;
		chats = [];
		error("");
	});
	reload.addEventListener("click", (event) => {
		if (event.isTrusted && !pending && !reloadingChats && selected.size)
			void loadChats(false, true);
	});
	actionButton.addEventListener("click", (event) => {
		if (event.isTrusted) buttonAction?.();
	});

	const observer = new MutationObserver((records) => {
		if (!adapter.isActivePage() && !buttons.size) return;
		for (const record of records) {
			const node =
				record.target instanceof Element
					? record.target
					: record.target.parentElement;
			const card = node?.closest<HTMLElement>(adapter.dirtyCardSelector);
			if (card && buttons.has(card)) {
				dirtyElements.add(card);
			}
		}
		scheduleScan();
	});
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: adapter.observeAttributeFilter,
	});

	const stopRoute = adapter.onRouteChange?.(() => {
		dirtyElements.clear();
		for (const element of buttons.keys()) dirtyElements.add(element);
		screenTime?.notifyRouteChange();
		if (adapter.isActivePage()) {
			void syncQueue();
		}
		scheduleScan();
	});

	ctx.addEventListener(document, "visibilitychange", () => {
		if (document.hidden) {
			clearTimeout(pollTimer);
			return;
		}
		if (queue.active) void syncQueue();
	});
	ctx.addEventListener(window, "focus", () => {
		if (suppressFocusRefresh) return;
		suppressFocusRefresh = true;
		void syncQueue();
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
			attributeFilter: ["style", "class", "data-theme", "data-color-mode", "dark"],
		});
	}

	ctx.onInvalidated(() => {
		stopRoute?.();
		clearTimeout(pollTimer);
		clearTimeout(scanTimer);
		themeObserver.disconnect();
		observer.disconnect();
		host.remove();
		for (const { button } of buttons.values()) button.remove();
	});

	if (adapter.isActivePage()) {
		void syncQueue();
		void request("chats", undefined);
	}
	scan();
}
