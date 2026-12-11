import type { MediaClip } from "@postfetch/core";

import type { YoutubeClipSettings, YoutubeClipUnit } from "../types/database.ts";

export const YOUTUBE_CLIP_OFFSETS = [0, 1, 2, 5, 10, 30];
export const YOUTUBE_CLIP_UNITS: YoutubeClipUnit[] = ["s", "m"];

const UNIT_SECONDS: Record<YoutubeClipUnit, number> = { s: 1, m: 60 };
const TIMECODE_PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;
const OFFSETS_PATTERN =
	/^[ \t]+([+-]?)(\d+)([sm]?)(?:[ \t]+([+-]?)(\d+)([sm]?))?(?=$|\s)/;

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

/** Read `-1 2`, `2 -1m` or `-30s` after a link: negative is before the timecode, positive after. */
function offsetsAfterLink(
	suffix: string,
	defaultUnit: YoutubeClipUnit,
): { before?: number; after?: number } {
	const match = suffix.match(OFFSETS_PATTERN);
	const offsets: { before?: number; after?: number } = {};
	if (!match) return offsets;
	for (const [sign, amount, unit] of [match.slice(1, 4), match.slice(4, 7)]) {
		if (amount === undefined) continue;
		const seconds =
			Number(amount) * UNIT_SECONDS[isUnit(unit) ? unit : defaultUnit];
		if (sign === "-") offsets.before ??= seconds;
		else offsets.after ??= seconds;
	}
	return offsets;
}

export function youtubeClip(
	url: string,
	suffix: string | null,
	settings: YoutubeClipSettings,
): MediaClip | null {
	if (!settings.enabled) return null;
	const timecode = youtubeTimecode(url);
	if (timecode === null) return null;
	const offsets = offsetsAfterLink(suffix ?? "", settings.unit);
	const unitSeconds = UNIT_SECONDS[settings.unit];
	const start = Math.max(
		0,
		timecode - (offsets.before ?? settings.before * unitSeconds),
	);
	const end = timecode + (offsets.after ?? settings.after * unitSeconds);
	return end > start ? { start, duration: end - start } : null;
}
