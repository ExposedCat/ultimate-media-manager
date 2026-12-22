export type ScreenTimeSite = "x" | "shorts";

export type SiteLimitConfig = {
	enabled: boolean;
	dailyLimitMinutes: number;
};

export type ScreenTimeSettings = {
	x: SiteLimitConfig;
	shorts: SiteLimitConfig;
};

export type ScreenTimeUsage = {
	date: string;
	xMs: number;
	shortsMs: number;
	xExtraMs: number;
	shortsExtraMs: number;
};

export type ScreenTimeState = {
	settings: ScreenTimeSettings;
	usage: ScreenTimeUsage;
};

export type SiteSummary = {
	enabled: boolean;
	usedMs: number;
	baseLimitMs: number;
	extraMs: number;
	effectiveLimitMs: number;
	remainingMs: number;
	blocked: boolean;
	progress: number;
};

export const SCREENTIME_SETTINGS_KEY = "screenTimeSettings";
export const SCREENTIME_USAGE_KEY = "screenTimeUsage";
export const MIN_LIMIT_MINUTES = 1;
export const MAX_LIMIT_MINUTES = 720;
export const SNOOZE_MINUTES = 5;
export const SNOOZE_COOLDOWN_MS = 30_000;
export const MAX_TICK_DELTA_MS = 10_000;

export const SITE_LABELS: Record<ScreenTimeSite, string> = {
	x: "X",
	shorts: "YouTube Shorts",
};

export const DEFAULT_SCREENTIME_SETTINGS: ScreenTimeSettings = {
	x: { enabled: false, dailyLimitMinutes: 30 },
	shorts: { enabled: false, dailyLimitMinutes: 20 },
};

export function todayDateKey(now = new Date()): string {
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function clampMinutes(value: unknown, fallback: number): number {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(
		MAX_LIMIT_MINUTES,
		Math.max(MIN_LIMIT_MINUTES, Math.round(num)),
	);
}

function normalizeSiteConfig(
	raw: unknown,
	fallback: SiteLimitConfig,
): SiteLimitConfig {
	if (!raw || typeof raw !== "object") return { ...fallback };
	const obj = raw as Record<string, unknown>;
	return {
		enabled: typeof obj.enabled === "boolean" ? obj.enabled : fallback.enabled,
		dailyLimitMinutes: clampMinutes(
			obj.dailyLimitMinutes,
			fallback.dailyLimitMinutes,
		),
	};
}

export function normalizeScreenTimeSettings(raw: unknown): ScreenTimeSettings {
	const obj =
		raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return {
		x: normalizeSiteConfig(obj.x, DEFAULT_SCREENTIME_SETTINGS.x),
		shorts: normalizeSiteConfig(obj.shorts, DEFAULT_SCREENTIME_SETTINGS.shorts),
	};
}

function nonNegativeMs(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? Math.floor(value)
		: 0;
}

export function emptyUsage(date = todayDateKey()): ScreenTimeUsage {
	return {
		date,
		xMs: 0,
		shortsMs: 0,
		xExtraMs: 0,
		shortsExtraMs: 0,
	};
}

export function normalizeScreenTimeUsage(
	raw: unknown,
	today = todayDateKey(),
): ScreenTimeUsage {
	if (!raw || typeof raw !== "object") return emptyUsage(today);
	const obj = raw as Record<string, unknown>;
	if (obj.date !== today) return emptyUsage(today);
	return {
		date: today,
		xMs: nonNegativeMs(obj.xMs),
		shortsMs: nonNegativeMs(obj.shortsMs),
		xExtraMs: nonNegativeMs(obj.xExtraMs),
		shortsExtraMs: nonNegativeMs(obj.shortsExtraMs),
	};
}

export function applyUsageTick(
	usage: ScreenTimeUsage,
	site: ScreenTimeSite,
	deltaMs: number,
	today = todayDateKey(),
): ScreenTimeUsage {
	const base = usage.date === today ? { ...usage } : emptyUsage(today);
	const clamped = Math.min(
		MAX_TICK_DELTA_MS,
		Math.max(0, Math.floor(Number.isFinite(deltaMs) ? deltaMs : 0)),
	);
	if (clamped === 0) return base;
	if (site === "x") base.xMs += clamped;
	else base.shortsMs += clamped;
	return base;
}

export function applySnooze(
	usage: ScreenTimeUsage,
	site: ScreenTimeSite,
	minutes = SNOOZE_MINUTES,
	today = todayDateKey(),
): ScreenTimeUsage {
	const base = usage.date === today ? { ...usage } : emptyUsage(today);
	const addMs = clampMinutes(minutes, SNOOZE_MINUTES) * 60_000;
	if (site === "x") base.xExtraMs += addMs;
	else base.shortsExtraMs += addMs;
	return base;
}

export function siteSummary(
	state: ScreenTimeState,
	site: ScreenTimeSite,
): SiteSummary {
	const cfg = state.settings[site];
	const usedMs = site === "x" ? state.usage.xMs : state.usage.shortsMs;
	const extraMs =
		site === "x" ? state.usage.xExtraMs : state.usage.shortsExtraMs;
	const baseLimitMs = cfg.dailyLimitMinutes * 60_000;
	const effectiveLimitMs = baseLimitMs + extraMs;
	const remainingMs = Math.max(0, effectiveLimitMs - usedMs);
	const blocked = cfg.enabled && usedMs >= effectiveLimitMs;
	const progress =
		effectiveLimitMs > 0 ? Math.min(1, usedMs / effectiveLimitMs) : 0;
	return {
		enabled: cfg.enabled,
		usedMs,
		baseLimitMs,
		extraMs,
		effectiveLimitMs,
		remainingMs,
		blocked,
		progress,
	};
}

export function formatDuration(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	if (totalSec < 60) return `${totalSec}s`;
	const totalMin = Math.floor(totalSec / 60);
	const hours = Math.floor(totalMin / 60);
	const mins = totalMin % 60;
	if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
	return `${totalMin}m`;
}

export function formatRemaining(ms: number): string {
	const totalSec = Math.max(0, Math.ceil(ms / 1000));
	if (totalSec < 60) return `${totalSec}s`;
	if (totalSec < 5 * 60) {
		const mins = Math.floor(totalSec / 60);
		const secs = totalSec % 60;
		return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
	}
	const totalMin = Math.ceil(totalSec / 60);
	const hours = Math.floor(totalMin / 60);
	const mins = totalMin % 60;
	if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
	return `${totalMin}m`;
}
