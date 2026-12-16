import type { MediaClip } from "@postfetch/core";

export const DEFAULT_YOUTUBE_CLIP_SECONDS = 30;

const TIMECODE_PATTERN = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/;
const COLON_LENGTH_PATTERN = /^[ \t]+\+?(\d+):(\d{2})(?::(\d{2}))?(?=$|\s)/;
const UNIT_LENGTH_PATTERN =
	/^[ \t]+\+?(?:(\d+)h(?:[ \t]+(?=\d+[ms]))?)?(?:(\d+)m(?:[ \t]+(?=\d+s))?)?(?:(\d+)s)?(?=$|\s)/i;
const BARE_LENGTH_PATTERN = /^[ \t]+\+?(\d+)(?=$|\s)/;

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

/** Read a forward duration after a link (`30`, `2`, `1m 35s`, `1:35`): bare numbers under 10 mean minutes, 10+ mean seconds. */
function lengthAfterLink(suffix: string): number | null {
	const colon = suffix.match(COLON_LENGTH_PATTERN);
	if (colon) {
		const [, first, second, third] = colon;
		return third !== undefined
			? Number(first) * 3600 + Number(second) * 60 + Number(third)
			: Number(first) * 60 + Number(second);
	}

	const unit = suffix.match(UNIT_LENGTH_PATTERN);
	if (
		unit &&
		(unit[1] !== undefined || unit[2] !== undefined || unit[3] !== undefined)
	) {
		const [, hours = "0", minutes = "0", seconds = "0"] = unit;
		return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
	}

	const bare = suffix.match(BARE_LENGTH_PATTERN);
	if (!bare) return null;
	const amount = Number(bare[1]);
	return amount < 10 ? amount * 60 : amount;
}

export function youtubeClip(
	url: string,
	suffix: string | null,
	enabled: boolean,
): MediaClip | null {
	if (!enabled) return null;
	const timecode = youtubeTimecode(url);
	if (timecode === null) return null;
	const duration =
		lengthAfterLink(suffix ?? "") ?? DEFAULT_YOUTUBE_CLIP_SECONDS;
	return duration > 0 ? { start: timecode, duration } : null;
}
