import { browser } from "wxt/browser";
import type {
	ExtensionRequest,
	ExtensionResponse,
	RequestPayloads,
	ResponsePayloads,
} from "../../lib/protocol";
import {
	MAX_LIMIT_MINUTES,
	MIN_LIMIT_MINUTES,
	SCREENTIME_SETTINGS_KEY,
	SCREENTIME_USAGE_KEY,
	SITE_LABELS,
	type ScreenTimeSettings,
	type ScreenTimeSite,
	type ScreenTimeState,
	clampMinutes,
	emptyUsage,
	formatDuration,
	normalizeScreenTimeSettings,
	normalizeScreenTimeUsage,
	siteSummary,
} from "../../lib/screentime";

const PRESETS = [15, 30, 45, 60];
const SITES: ScreenTimeSite[] = ["x", "shorts"];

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
					message: "Unavailable",
				}) as const,
		);
}

type CardRefs = {
	usage: HTMLSpanElement;
	toggle: HTMLInputElement;
	bar: HTMLDivElement;
	barFill: HTMLDivElement;
	controls: HTMLDivElement;
	presets: Map<number, HTMLButtonElement>;
	input: HTMLInputElement;
};

let state: ScreenTimeState = {
	settings: normalizeScreenTimeSettings(undefined),
	usage: emptyUsage(),
};

const cardsRoot = document.getElementById("cards") as HTMLElement;
const accountBtn = document.getElementById("account-btn") as HTMLButtonElement;
const cards = new Map<ScreenTimeSite, CardRefs>();

accountBtn.addEventListener("click", () => {
	void send("account", undefined).then(() => window.close());
});

async function saveSettings(next: ScreenTimeSettings) {
	state = { ...state, settings: next };
	render();
	const response = await send("screentime:set", next);
	if (response.ok) {
		state = response.data;
		render();
	}
}

for (const site of SITES) {
	const card = document.createElement("section");
	card.className = "card";

	const head = document.createElement("div");
	head.className = "card-head";

	const meta = document.createElement("div");
	meta.className = "site-meta";
	const name = document.createElement("span");
	name.className = "site-name";
	name.textContent = SITE_LABELS[site];
	const usage = document.createElement("span");
	usage.className = "site-usage";
	meta.append(name, usage);

	const switchWrap = document.createElement("label");
	switchWrap.className = "switch";
	const toggle = document.createElement("input");
	toggle.type = "checkbox";
	toggle.setAttribute("aria-label", `Enable ${SITE_LABELS[site]} limit`);
	const slider = document.createElement("span");
	slider.className = "slider";
	switchWrap.append(toggle, slider);

	head.append(meta, switchWrap);

	const bar = document.createElement("div");
	bar.className = "bar";
	const barFill = document.createElement("div");
	barFill.className = "bar-fill";
	bar.append(barFill);

	const controls = document.createElement("div");
	controls.className = "controls";

	const presetsWrap = document.createElement("div");
	presetsWrap.className = "presets";
	const presets = new Map<number, HTMLButtonElement>();
	for (const minutes of PRESETS) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "preset";
		btn.textContent = `${minutes}m`;
		btn.addEventListener("click", () => {
			void saveSettings({
				...state.settings,
				[site]: { ...state.settings[site], dailyLimitMinutes: minutes },
			});
		});
		presets.set(minutes, btn);
		presetsWrap.append(btn);
	}

	const custom = document.createElement("label");
	custom.className = "custom";
	const input = document.createElement("input");
	input.type = "number";
	input.min = String(MIN_LIMIT_MINUTES);
	input.max = String(MAX_LIMIT_MINUTES);
	input.step = "1";
	input.setAttribute("aria-label", `${SITE_LABELS[site]} daily limit in minutes`);
	const unit = document.createElement("span");
	unit.textContent = "min";
	custom.append(input, unit);

	const commitInput = () => {
		const minutes = clampMinutes(
			input.value,
			state.settings[site].dailyLimitMinutes,
		);
		input.value = String(minutes);
		if (minutes !== state.settings[site].dailyLimitMinutes) {
			void saveSettings({
				...state.settings,
				[site]: { ...state.settings[site], dailyLimitMinutes: minutes },
			});
		}
	};
	input.addEventListener("change", commitInput);
	input.addEventListener("blur", commitInput);

	toggle.addEventListener("change", () => {
		void saveSettings({
			...state.settings,
			[site]: { ...state.settings[site], enabled: toggle.checked },
		});
	});

	controls.append(presetsWrap, custom);
	card.append(head, bar, controls);
	cardsRoot.append(card);
	cards.set(site, {
		usage,
		toggle,
		bar,
		barFill,
		controls,
		presets,
		input,
	});
}

function render() {
	for (const site of SITES) {
		const refs = cards.get(site);
		if (!refs) continue;
		const cfg = state.settings[site];
		const summary = siteSummary(state, site);
		refs.toggle.checked = cfg.enabled;
		refs.controls.hidden = !cfg.enabled;
		refs.bar.hidden = !cfg.enabled;
		if (cfg.enabled) {
			const extraNote =
				summary.extraMs > 0 ? ` (+${Math.round(summary.extraMs / 60_000)}m)` : "";
			refs.usage.textContent = summary.blocked
				? `${formatDuration(summary.usedMs)} / ${formatDuration(summary.effectiveLimitMs)} · Limit reached`
				: `${formatDuration(summary.usedMs)} / ${formatDuration(summary.effectiveLimitMs)}${extraNote} today`;
			refs.usage.toggleAttribute("data-blocked", summary.blocked);
			refs.barFill.style.width = `${Math.round(summary.progress * 100)}%`;
			refs.barFill.dataset.level = summary.blocked
				? "blocked"
				: summary.progress >= 0.8
					? "warn"
					: "ok";
		} else {
			refs.usage.textContent = `${formatDuration(summary.usedMs)} today · No limit`;
			refs.usage.removeAttribute("data-blocked");
		}
		if (document.activeElement !== refs.input) {
			refs.input.value = String(cfg.dailyLimitMinutes);
		}
		for (const [minutes, btn] of refs.presets) {
			btn.setAttribute(
				"aria-pressed",
				String(cfg.dailyLimitMinutes === minutes),
			);
		}
	}
}

browser.storage.onChanged.addListener((changes, area) => {
	if (area !== "local") return;
	if (SCREENTIME_SETTINGS_KEY in changes) {
		state = {
			...state,
			settings: normalizeScreenTimeSettings(
				changes[SCREENTIME_SETTINGS_KEY].newValue,
			),
		};
	}
	if (SCREENTIME_USAGE_KEY in changes) {
		state = {
			...state,
			usage: normalizeScreenTimeUsage(changes[SCREENTIME_USAGE_KEY].newValue),
		};
	}
	render();
});

void send("screentime:get", undefined).then((response) => {
	if (response.ok) {
		state = response.data;
		render();
	}
});
render();
