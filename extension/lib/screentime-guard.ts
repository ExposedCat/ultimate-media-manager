import type { ContentScriptContext } from "wxt/utils/content-script-context";
import { browser } from "wxt/browser";
import screentimeCss from "../entrypoints/screentime.css?inline";
import type {
	ExtensionRequest,
	ExtensionResponse,
	RequestPayloads,
	ResponsePayloads,
} from "./protocol";
import {
	MAX_TICK_DELTA_MS,
	SCREENTIME_SETTINGS_KEY,
	SCREENTIME_USAGE_KEY,
	SITE_LABELS,
	SNOOZE_COOLDOWN_MS,
	SNOOZE_MINUTES,
	type ScreenTimeSite,
	type ScreenTimeState,
	emptyUsage,
	formatDuration,
	formatRemaining,
	normalizeScreenTimeSettings,
	normalizeScreenTimeUsage,
	siteSummary,
	todayDateKey,
} from "./screentime";

const HEARTBEAT_MS = 5_000;
const CLOCK_ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

function send<K extends keyof RequestPayloads>(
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
					message: "Screen time unavailable.",
				}) as const,
		);
}

export function mountScreenTimeGuard(
	ctx: ContentScriptContext,
	site: ScreenTimeSite,
	isActivePage: () => boolean,
) {
	let state: ScreenTimeState = {
		settings: normalizeScreenTimeSettings(undefined),
		usage: emptyUsage(),
	};
	let activeSince: number | null = null;
	let locked = false;
	let snoozing = false;
	let snoozeCooldownMs = 0;
	let cooldownTickAt: number | null = null;

	const host = document.createElement("ummr-screentime");
	const shadow = host.attachShadow({ mode: "closed" });
	const css = new CSSStyleSheet();
	css.replaceSync(screentimeCss);
	shadow.adoptedStyleSheets = [css];

	const chip = document.createElement("div");
	chip.className = "chip";
	chip.hidden = true;
	const chipIcon = document.createElement("span");
	chipIcon.innerHTML = CLOCK_ICON;
	const chipText = document.createElement("span");
	chip.append(chipIcon, chipText);

	const overlay = document.createElement("div");
	overlay.className = "overlay";
	overlay.hidden = true;
	overlay.setAttribute("role", "dialog");
	overlay.setAttribute("aria-modal", "true");
	overlay.setAttribute("aria-label", `${SITE_LABELS[site]} screen time limit`);

	const panel = document.createElement("div");
	panel.className = "panel";
	const siteLabel = document.createElement("p");
	siteLabel.className = "site";
	siteLabel.textContent = SITE_LABELS[site];
	const metric = document.createElement("h1");
	metric.className = "metric";
	const note = document.createElement("p");
	note.className = "note";
	note.textContent = "Daily limit reached · resets at midnight";

	const actions = document.createElement("div");
	actions.className = "actions";
	const leaveButton = document.createElement("button");
	leaveButton.type = "button";
	leaveButton.className = "primary";
	leaveButton.textContent = site === "shorts" ? "Back to YouTube" : "Close tab";
	leaveButton.addEventListener("click", (event) => {
		if (!event.isTrusted) return;
		if (site === "shorts") {
			location.assign("https://www.youtube.com/");
		} else {
			void send("tab:close", undefined);
		}
	});

	const snoozeButton = document.createElement("button");
	snoozeButton.type = "button";
	snoozeButton.className = "secondary";
	snoozeButton.textContent = `+${SNOOZE_MINUTES} min`;
	snoozeButton.addEventListener("click", (event) => {
		if (!event.isTrusted || snoozing || snoozeCooldownMs > 0) return;
		snoozing = true;
		snoozeButton.disabled = true;
		void send("screentime:snooze", { site, minutes: SNOOZE_MINUTES }).then(
			(response) => {
				snoozing = false;
				if (response.ok) {
					state = response.data;
					activeSince = shouldCount() ? Date.now() : null;
				}
				render();
			},
		);
	});

	actions.append(leaveButton, snoozeButton);
	panel.append(siteLabel, metric, note, actions);
	overlay.append(panel);
	shadow.append(chip, overlay);
	document.body.append(host);

	function pauseVideos() {
		for (const video of document.querySelectorAll("video")) {
			if (!video.paused) video.pause();
		}
	}

	const onVideoPlay = (event: Event) => {
		if (!locked) return;
		if (event.target instanceof HTMLVideoElement) {
			event.target.pause();
		}
	};

	const onBlockedWheel = (event: WheelEvent) => {
		if (!locked) return;
		event.preventDefault();
	};

	const onBlockedKeydown = (event: KeyboardEvent) => {
		if (!locked) return;
		if (
			[
				"ArrowDown",
				"ArrowUp",
				"PageDown",
				"PageUp",
				"Space",
				" ",
				"j",
				"k",
			].includes(event.key)
		) {
			event.preventDefault();
			event.stopPropagation();
		}
	};

	document.addEventListener("play", onVideoPlay, true);
	window.addEventListener("wheel", onBlockedWheel, {
		passive: false,
		capture: true,
	});
	window.addEventListener("keydown", onBlockedKeydown, true);

	function currentStateWithPending(): ScreenTimeState {
		const today = todayDateKey();
		const usage =
			state.usage.date === today ? { ...state.usage } : emptyUsage(today);
		if (activeSince !== null && !locked) {
			const pending = Math.min(
				MAX_TICK_DELTA_MS,
				Math.max(0, Date.now() - activeSince),
			);
			if (site === "x") usage.xMs += pending;
			else usage.shortsMs += pending;
		}
		return { settings: state.settings, usage };
	}

	function shouldCount(): boolean {
		return (
			!ctx.isInvalid &&
			isActivePage() &&
			document.visibilityState === "visible" &&
			document.hasFocus()
		);
	}

	function updateSnoozeCooldown() {
		if (!locked) {
			snoozeCooldownMs = 0;
			cooldownTickAt = null;
			return;
		}
		if (document.visibilityState === "visible") {
			const now = Date.now();
			if (cooldownTickAt !== null && snoozeCooldownMs > 0) {
				snoozeCooldownMs = Math.max(0, snoozeCooldownMs - (now - cooldownTickAt));
			}
			cooldownTickAt = now;
		} else {
			cooldownTickAt = null;
		}
	}

	function render() {
		const activePage = isActivePage();
		if (!activePage) {
			locked = false;
			snoozeCooldownMs = 0;
			cooldownTickAt = null;
			chip.hidden = true;
			overlay.hidden = true;
			return;
		}
		const live = currentStateWithPending();
		const summary = siteSummary(live, site);
		const wasLocked = locked;
		locked = summary.blocked;
		if (locked && !wasLocked) {
			snoozeCooldownMs = SNOOZE_COOLDOWN_MS;
			cooldownTickAt =
				document.visibilityState === "visible" ? Date.now() : null;
		} else {
			updateSnoozeCooldown();
		}
		overlay.hidden = !locked;
		if (locked) {
			chip.hidden = true;
			activeSince = null;
			metric.textContent = `${formatDuration(summary.usedMs)} / ${formatDuration(summary.effectiveLimitMs)}`;
			const waitSec = Math.ceil(snoozeCooldownMs / 1000);
			snoozeButton.disabled = snoozing || waitSec > 0;
			snoozeButton.textContent =
				waitSec > 0
					? `+${SNOOZE_MINUTES} min (${waitSec}s)`
					: `+${SNOOZE_MINUTES} min`;
			pauseVideos();
		} else if (summary.enabled) {
			chip.hidden = false;
			chipText.textContent = `${formatRemaining(summary.remainingMs)} left`;
			chip.toggleAttribute("data-warn", summary.remainingMs <= 2 * 60_000);
			chip.title = `${SITE_LABELS[site]} screen time: ${formatDuration(summary.usedMs)} / ${formatDuration(summary.effectiveLimitMs)}`;
		} else {
			chip.hidden = true;
		}
	}

	function flushTick() {
		if (activeSince === null) return;
		const now = Date.now();
		const deltaMs = Math.min(MAX_TICK_DELTA_MS, Math.max(0, now - activeSince));
		activeSince = shouldCount() && !locked ? now : null;
		if (deltaMs < 250) return;
		void send("screentime:tick", { site, deltaMs }).then((response) => {
			if (ctx.isInvalid) return;
			if (response.ok) {
				state = response.data;
				render();
			}
		});
	}

	function syncActivity() {
		const shouldLock =
			isActivePage() && siteSummary(currentStateWithPending(), site).blocked;
		if (shouldCount() && !shouldLock) {
			if (activeSince === null) activeSince = Date.now();
		} else {
			flushTick();
			activeSince = null;
		}
		render();
	}

	const onStorageChanged = (
		changes: Record<string, { newValue?: unknown }>,
		area: string,
	) => {
		if (area !== "local" || ctx.isInvalid) return;
		let updated = false;
		if (SCREENTIME_SETTINGS_KEY in changes) {
			state = {
				...state,
				settings: normalizeScreenTimeSettings(
					changes[SCREENTIME_SETTINGS_KEY].newValue,
				),
			};
			updated = true;
		}
		if (SCREENTIME_USAGE_KEY in changes) {
			state = {
				...state,
				usage: normalizeScreenTimeUsage(changes[SCREENTIME_USAGE_KEY].newValue),
			};
			if (activeSince !== null) activeSince = Date.now();
			updated = true;
		}
		if (updated) syncActivity();
	};
	browser.storage.onChanged.addListener(onStorageChanged);

	const heartbeat = setInterval(() => {
		if (ctx.isInvalid) return;
		if (shouldCount() && !locked) {
			if (activeSince === null) activeSince = Date.now();
			else flushTick();
		} else {
			activeSince = null;
		}
		render();
	}, HEARTBEAT_MS);

	const uiTicker = setInterval(() => {
		if (ctx.isInvalid) return;
		if (isActivePage()) {
			if (shouldCount() && !locked && activeSince === null) {
				activeSince = Date.now();
			}
			render();
			if (locked) pauseVideos();
		}
	}, 1_000);

	ctx.addEventListener(document, "visibilitychange", syncActivity);
	ctx.addEventListener(window, "focus", syncActivity);
	ctx.addEventListener(window, "blur", syncActivity);
	ctx.addEventListener(window, "pagehide", flushTick);

	void send("screentime:get", undefined).then((response) => {
		if (ctx.isInvalid) return;
		if (response.ok) {
			state = response.data;
			syncActivity();
		}
	});

	ctx.onInvalidated(() => {
		flushTick();
		clearInterval(heartbeat);
		clearInterval(uiTicker);
		browser.storage.onChanged.removeListener(onStorageChanged);
		document.removeEventListener("play", onVideoPlay, true);
		window.removeEventListener("wheel", onBlockedWheel, true);
		window.removeEventListener("keydown", onBlockedKeydown, true);
		host.remove();
	});

	return {
		notifyRouteChange: syncActivity,
	};
}
