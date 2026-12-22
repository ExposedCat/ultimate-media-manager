import { expect, test } from "bun:test";
import {
	DEFAULT_SCREENTIME_SETTINGS,
	MAX_TICK_DELTA_MS,
	applySnooze,
	applyUsageTick,
	emptyUsage,
	formatDuration,
	formatRemaining,
	normalizeScreenTimeSettings,
	normalizeScreenTimeUsage,
	siteSummary,
} from "../extension/lib/screentime.ts";

test("screen time settings normalize invalid values and clamp minute bounds", () => {
	expect(normalizeScreenTimeSettings(undefined)).toEqual(
		DEFAULT_SCREENTIME_SETTINGS,
	);
	expect(
		normalizeScreenTimeSettings({
			x: { enabled: true, dailyLimitMinutes: 0 },
			shorts: { enabled: true, dailyLimitMinutes: 9999 },
		}),
	).toEqual({
		x: { enabled: true, dailyLimitMinutes: 1 },
		shorts: { enabled: true, dailyLimitMinutes: 720 },
	});
});

test("screen time usage resets at midnight, clamps ticks, and supports snooze independently per site", () => {
	const day1 = "2026-12-22";
	const day2 = "2026-12-23";
	let usage = emptyUsage(day1);
	usage = applyUsageTick(usage, "x", 60_000, day1);
	expect(usage.xMs).toEqual(MAX_TICK_DELTA_MS);
	expect(usage.shortsMs).toEqual(0);

	const settings = {
		x: { enabled: true, dailyLimitMinutes: 1 },
		shorts: { enabled: true, dailyLimitMinutes: 2 },
	};
	for (let i = 0; i < 6; i++) {
		usage = applyUsageTick(usage, "x", 10_000, day1);
	}
	expect(siteSummary({ settings, usage }, "x").blocked).toEqual(true);
	expect(siteSummary({ settings, usage }, "shorts").blocked).toEqual(false);

	usage = applySnooze(usage, "x", 5, day1);
	const afterSnooze = siteSummary({ settings, usage }, "x");
	expect(afterSnooze.blocked).toEqual(false);
	expect(afterSnooze.effectiveLimitMs).toEqual(6 * 60_000);

	const rolled = normalizeScreenTimeUsage(usage, day2);
	expect(rolled).toEqual(emptyUsage(day2));
});

test("screen time formatting renders readable durations and remaining countdowns", () => {
	expect(formatDuration(0)).toEqual("0s");
	expect(formatDuration(45_000)).toEqual("45s");
	expect(formatDuration(12 * 60_000)).toEqual("12m");
	expect(formatDuration(75 * 60_000)).toEqual("1h 15m");
	expect(formatRemaining(35_000)).toEqual("35s");
	expect(formatRemaining(95_000)).toEqual("1m 35s");
	expect(formatRemaining(14 * 60_000)).toEqual("14m");
});
