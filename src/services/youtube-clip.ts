import type { MediaClip } from "@postfetch/core";

import type { YoutubeClipSettings, YoutubeClipUnit } from "../types/database.ts";

export const YOUTUBE_CLIP_OFFSETS = [1, 2, 5, 10, 30];
export const YOUTUBE_CLIP_UNITS: YoutubeClipUnit[] = ["s", "m"];

const UNIT_SECONDS: Record<YoutubeClipUnit, number> = { s: 1, m: 60 };
const TIMECODE_PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;
const LENGTH_PATTERN = /^[ \t]+\+?(\d+)([sm]?)(?=$|\s)/;

export function youtubeTimecode(url: string): number | null {
	const parsed = new URL(url);
	const value =
		parsed.searchParams.get("t") ??
		parsed.searchParams.get("start") ??
		new URLSearchParams(parsed.hash.slice(1)).get("t");
	const match = value ? value.match(TIMECODE_PATTERN) : null;
	if (!match) return null;
	const [, hours = "0", minutes = "0", seconds = "0"] = match;
	return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

function isUnit(value: string): value is YoutubeClipUnit {
	return value in UNIT_SECONDS;
}

/** Read `30`, `+30s` or `2m` after a link: how long the clip runs from the timecode. */
function lengthAfterLink(
	suffix: string,
	defaultUnit: YoutubeClipUnit,
): number | null {
	const match = suffix.match(LENGTH_PATTERN);
	if (!match) return null;
	const [, amount, unit] = match;
	return Number(amount) * UNIT_SECONDS[isUnit(unit) ? unit : defaultUnit];
}

export function youtubeClip(
	url: string,
	suffix: string | null,
	settings: YoutubeClipSettings,
): MediaClip | null {
	if (!settings.enabled) return null;
	const timecode = youtubeTimecode(url);
	if (timecode === null) return null;
	const duration =
		lengthAfterLink(suffix ?? "", settings.unit) ??
		settings.after * UNIT_SECONDS[settings.unit];
	return duration > 0 ? { start: timecode, duration } : null;
}
