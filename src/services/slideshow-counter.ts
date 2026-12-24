import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type MediaItem, download } from "@postfetch/core";

import { APP_ENV } from "../config/env.ts";
import { isValidJpegThumbnail, runFfmpeg } from "../helpers/ffmpeg.ts";

const FONTS_DIR = fileURLToPath(new URL("../assets/fonts", import.meta.url));
const COUNTER_FONT_NAME = "Inter SemiBold";
const REFERENCE_SHORT_SIDE = 720;
const MAX_TRANSITION_SECONDS = 0.3;
const BEZIER_CIRCLE_KAPPA = 0.5522847498;
const SLIDESHOW_FPS = 30;
const DEFAULT_SLIDESHOW_WIDTH = 720;
const DEFAULT_SLIDESHOW_HEIGHT = 1280;
const CYCLE_ROUNDING_EPSILON = 0.0001;

type SlideshowCounterLayout = {
	x: number;
	y: number;
	width: number;
	height: number;
	radius: number;
	fontSize: number;
};

type SlideshowCounterSegment = {
	current: number;
	total: number;
	start: number;
	end: number;
};

function estimateDigitWidth(digit: string, fontSize: number): number {
	return digit === "1" ? fontSize * 0.33 : fontSize * 0.5;
}

function estimateCounterTextWidth(
	current: number,
	total: number,
	fontSize: number,
): number {
	let width = fontSize * 0.41;
	for (const ch of String(current)) width += estimateDigitWidth(ch, fontSize);
	for (const ch of String(total)) width += estimateDigitWidth(ch, fontSize);
	return width;
}

function computeCounterLayout(
	videoWidth: number,
	videoHeight: number,
	slideCount: number,
): SlideshowCounterLayout {
	const scale = Math.min(videoWidth, videoHeight) / REFERENCE_SHORT_SIDE;
	const fontSize = Math.round(40 * scale);
	const paddingY = Math.round(10 * scale);
	const paddingX = Math.round(16 * scale);
	const margin = Math.round(20 * scale);
	const glyphHeight = fontSize * 0.74;
	let maxTextWidth = 0;
	for (let index = 1; index <= slideCount; index += 1) {
		const candidate = estimateCounterTextWidth(index, slideCount, fontSize);
		if (candidate > maxTextWidth) maxTextWidth = candidate;
	}
	const width = Math.round(maxTextWidth + paddingX * 2);
	const height = Math.round(glyphHeight + paddingY * 2);
	const radius = height / 2;

	return {
		x: videoWidth - width - margin,
		y: margin,
		width,
		height,
		radius,
		fontSize,
	};
}

function computeCounterSegments(
	duration: number,
	slideCount: number,
	delaySeconds?: number,
): SlideshowCounterSegment[] {
	const endPadding = duration + 1;
	if (slideCount === 1) {
		return [{ current: 1, total: 1, start: 0, end: endPadding }];
	}

	const slotSeconds =
		delaySeconds !== undefined && delaySeconds > 0
			? Math.max(2, Math.ceil(delaySeconds * 30)) / 30
			: duration / slideCount;
	const cycles =
		delaySeconds !== undefined && delaySeconds > 0
			? Math.max(1, Math.round(duration / (slotSeconds * slideCount)))
			: 1;
	const totalSlots = cycles * slideCount;
	const transitionSeconds = Math.min(MAX_TRANSITION_SECONDS, slotSeconds / 2);
	const switchLead = transitionSeconds / 2;

	return Array.from({ length: totalSlots }, (_, index) => {
		const start =
			index === 0 ? 0 : Math.max(0, index * slotSeconds - switchLead);
		const end =
			index === totalSlots - 1
				? endPadding
				: Math.max(start, (index + 1) * slotSeconds - switchLead);
		return {
			current: (index % slideCount) + 1,
			total: slideCount,
			start,
			end,
		};
	});
}

function formatAssTimestamp(seconds: number): string {
	const totalCentiseconds = Math.max(0, Math.round(seconds * 100));
	const centiseconds = totalCentiseconds % 100;
	const totalSeconds = Math.floor(totalCentiseconds / 100);
	const secs = totalSeconds % 60;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const mins = totalMinutes % 60;
	const hours = Math.floor(totalMinutes / 60);
	return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function buildCapsulePath(
	x: number,
	y: number,
	width: number,
	height: number,
): string {
	const radius = height / 2;
	const kappa = radius * BEZIER_CIRCLE_KAPPA;
	const x0 = x;
	const x1 = x + radius;
	const x2 = x + width - radius;
	const x3 = x + width;
	const y0 = y;
	const y1 = y + radius;
	const y2 = y + height;
	const fmt = (value: number) => value.toFixed(2);
	return [
		`m ${fmt(x1)} ${fmt(y0)}`,
		`l ${fmt(x2)} ${fmt(y0)}`,
		`b ${fmt(x2 + kappa)} ${fmt(y0)} ${fmt(x3)} ${fmt(y1 - kappa)} ${fmt(x3)} ${fmt(y1)}`,
		`b ${fmt(x3)} ${fmt(y1 + kappa)} ${fmt(x2 + kappa)} ${fmt(y2)} ${fmt(x2)} ${fmt(y2)}`,
		`l ${fmt(x1)} ${fmt(y2)}`,
		`b ${fmt(x1 - kappa)} ${fmt(y2)} ${fmt(x0)} ${fmt(y1 + kappa)} ${fmt(x0)} ${fmt(y1)}`,
		`b ${fmt(x0)} ${fmt(y1 - kappa)} ${fmt(x1 - kappa)} ${fmt(y0)} ${fmt(x1)} ${fmt(y0)}`,
	].join(" ");
}

function formatCounterText(current: number, total: number): string {
	const currentText = String(current);
	const head = currentText.slice(0, -1);
	const tail = currentText.slice(-1);
	const headRun = head ? `{\\1c&HFFFFFF&\\1a&H00&\\fsp0.5}${head}` : "";
	return `${headRun}{\\1c&HFFFFFF&\\1a&H00&\\fsp2.0}${tail}{\\1a&H7A&\\fsp2.0}/{\\1a&H28&\\fsp0.5}${total}`;
}

function buildSlideshowCounterAss(options: {
	width: number;
	height: number;
	duration: number;
	slideCount: number;
	delaySeconds?: number;
	wrapToFirst?: boolean;
}): string {
	const { width, height, duration, slideCount, delaySeconds, wrapToFirst } =
		options;
	const layout = computeCounterLayout(width, height, slideCount);
	const scale = Math.min(width, height) / REFERENCE_SHORT_SIDE;
	const centerX = (layout.x + layout.width / 2 + 0.5 * scale).toFixed(1);
	const centerY = (layout.y + layout.height / 2 - 0.5 * scale).toFixed(1);
	const endTime = formatAssTimestamp(duration + 1);
	const badgeShape = buildCapsulePath(
		layout.x,
		layout.y,
		layout.width,
		layout.height,
	);

	let segments = computeCounterSegments(duration, slideCount, delaySeconds);
	if (wrapToFirst && slideCount > 1) {
		const slotSeconds =
			delaySeconds !== undefined && delaySeconds > 0
				? Math.max(2, Math.ceil(delaySeconds * SLIDESHOW_FPS)) / SLIDESHOW_FPS
				: duration / slideCount;
		const switchLead = Math.min(MAX_TRANSITION_SECONDS, slotSeconds / 2) / 2;
		const wrapStart = Math.max(0, slideCount * slotSeconds - switchLead);
		segments = [
			...segments.slice(0, -1),
			{
				...segments[segments.length - 1],
				end: wrapStart,
			},
			{
				current: 1,
				total: slideCount,
				start: wrapStart,
				end: duration + 1,
			},
		];
	}

	const textEvents = segments.map(
		(segment) =>
			`Dialogue: 1,${formatAssTimestamp(segment.start)},${formatAssTimestamp(segment.end)},Text,,0,0,0,,{\\an5\\pos(${centerX},${centerY})}${formatCounterText(segment.current, segment.total)}`,
	);

	return [
		"[Script Info]",
		"ScriptType: v4.00+",
		`PlayResX: ${width}`,
		`PlayResY: ${height}`,
		"ScaledBorderAndShadow: yes",
		"",
		"[V4+ Styles]",
		"Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
		`Style: Badge,${COUNTER_FONT_NAME},${layout.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
		`Style: Text,${COUNTER_FONT_NAME},${layout.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0.5,0,1,0,0,5,0,0,0,1`,
		"",
		"[Events]",
		"Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
		`Dialogue: 0,0:00:00.00,${endTime},Badge,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H161212&\\1a&H70&\\blur0.3\\p1}${badgeShape}{\\p0}`,
		...textEvents,
		"",
	].join("\n");
}

function escapeFilterPath(path: string): string {
	return path
		.replace(/\\/g, "\\\\")
		.replace(/:/g, "\\:")
		.replace(/'/g, "\\'")
		.replace(/\[/g, "\\[")
		.replace(/\]/g, "\\]");
}

type SlideshowCounterVideo = {
	data: Uint8Array;
	thumbnail: Uint8Array;
	width: number;
	height: number;
	duration: number;
};

async function probeAudioDuration(
	ffmpegPath: string,
	audioPath: string,
): Promise<number> {
	const probe = await runFfmpeg(ffmpegPath, [
		"-nostdin",
		"-hide_banner",
		"-i",
		audioPath,
	]);
	const match = probe.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
	if (match) {
		const seconds =
			Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
		if (Number.isFinite(seconds) && seconds > 0) return seconds;
	}
	throw new Error(`Audio slider duration probe failed: ${probe.stderr}`);
}

function buildVisualInputArgs(visuals: readonly MediaItem[], paths: string[]) {
	const args = [
		"-nostdin",
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-filter_complex_threads",
		"1",
	];
	for (const [index, item] of visuals.entries()) {
		args.push(
			...(item.kind === "image"
				? ["-loop", "1", "-framerate", String(SLIDESHOW_FPS)]
				: ["-stream_loop", "-1"]),
		);
		args.push("-i", paths[index]);
	}
	return args;
}

function buildCycleFilters(
	visualCount: number,
	width: number,
	height: number,
	slotSeconds: number,
	transition: number,
	wrapToFirst: boolean,
	assPath: string,
) {
	const filters: string[] = [];
	for (let index = 0; index < visualCount; index += 1) {
		const normalize =
			`[${index}:v:0]setpts=PTS-STARTPTS,` +
			`scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
			`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${SLIDESHOW_FPS},format=yuv444p`;
		if (index === 0 && wrapToFirst) {
			filters.push(
				`${normalize},split=2[v0_a][v0_b]`,
				`[v0_a]trim=duration=${slotSeconds},setpts=PTS-STARTPTS,fps=${SLIDESHOW_FPS},settb=AVTB[v0]`,
				`[v0_b]trim=duration=${transition},setpts=PTS-STARTPTS,fps=${SLIDESHOW_FPS},settb=AVTB[v0_wrap]`,
			);
		} else {
			const clipDuration = slotSeconds + (index > 0 ? transition : 0);
			filters.push(
				`${normalize},trim=duration=${clipDuration},setpts=PTS-STARTPTS,fps=${SLIDESHOW_FPS},settb=AVTB[v${index}]`,
			);
		}
	}
	let current = "v0";
	for (let index = 1; index < visualCount; index += 1) {
		const next = `slide${index}`;
		filters.push(
			`[${current}][v${index}]xfade=transition=slideleft:duration=${transition}:offset=${index * slotSeconds - transition},fps=${SLIDESHOW_FPS},settb=AVTB[${next}]`,
		);
		current = next;
	}
	if (wrapToFirst) {
		filters.push(
			`[${current}][v0_wrap]xfade=transition=slideleft:duration=${transition}:offset=${visualCount * slotSeconds - transition},fps=${SLIDESHOW_FPS},settb=AVTB[wrap]`,
		);
		current = "wrap";
	}
	const assFilter = `ass=filename='${escapeFilterPath(assPath)}':fontsdir='${escapeFilterPath(FONTS_DIR)}'`;
	filters.push(`[${current}]${assFilter},format=yuv420p[outv]`);
	return filters;
}

export async function buildSlideshowWithCounter(
	items: readonly MediaItem[],
	options: {
		delaySeconds: number;
		fetch?: typeof fetch;
		ffmpegPath?: string;
		width?: number;
		height?: number;
	},
): Promise<SlideshowCounterVideo> {
	const visuals = items.slice(0, -1);
	const audioItem = items.at(-1);
	if (visuals.length === 0 || audioItem?.kind !== "audio") {
		throw new Error(
			"Expected one or more image/video items followed by an audio item",
		);
	}
	const width = options.width ?? DEFAULT_SLIDESHOW_WIDTH;
	const height = options.height ?? DEFAULT_SLIDESHOW_HEIGHT;
	const ffmpegPath = options.ffmpegPath ?? APP_ENV.FFMPEG_PATH;
	const slotFrames = Math.max(
		2,
		Math.ceil(options.delaySeconds * SLIDESHOW_FPS),
	);
	const clip = (audioItem as MediaItem & {
		clip?: { start: number; duration?: number };
	}).clip;

	const directory = await mkdtemp(join(tmpdir(), "umm-slideshow-"));
	try {
		const paths = items.map((_, index) => join(directory, `input-${index}`));
		const fetchOptions = options.fetch ? { fetch: options.fetch } : {};
		await Promise.all(
			items.map(async (item, index) => {
				const response = await download(item, fetchOptions);
				await Bun.write(paths[index], await response.arrayBuffer());
			}),
		);

		let audioPath = paths[visuals.length];
		if (clip) {
			const trimmedPath = join(directory, "soundtrack.wav");
			const trimmed = await runFfmpeg(ffmpegPath, [
				"-nostdin",
				"-hide_banner",
				"-loglevel",
				"error",
				"-y",
				"-ss",
				String(clip.start),
				"-i",
				audioPath,
				...(clip.duration === undefined ? [] : ["-t", String(clip.duration)]),
				"-map",
				"0:a:0",
				"-c:a",
				"pcm_s16le",
				trimmedPath,
			]);
			if (trimmed.exitCode !== 0) {
				throw new Error(
					`Audio slider soundtrack trimming failed: ${trimmed.stderr}`,
				);
			}
			audioPath = trimmedPath;
		}

		const audioDuration = await probeAudioDuration(ffmpegPath, audioPath);
		const singleVisual = visuals.length === 1;
		const cycleFrames = singleVisual
			? Math.max(slotFrames, Math.ceil(audioDuration * SLIDESHOW_FPS))
			: slotFrames * visuals.length;
		const cycleSeconds = cycleFrames / SLIDESHOW_FPS;
		const cycles = singleVisual
			? 1
			: Math.max(
					1,
					Math.ceil((audioDuration - CYCLE_ROUNDING_EPSILON) / cycleSeconds),
				);
		const totalFrames = cycleFrames * cycles;
		const slotSeconds = singleVisual
			? cycleSeconds
			: slotFrames / SLIDESHOW_FPS;
		const transition = Math.min(MAX_TRANSITION_SECONDS, slotSeconds / 2);
		const duration = totalFrames / SLIDESHOW_FPS;
		const loopAudio = audioDuration < duration - 1 / SLIDESHOW_FPS;

		const outputPath = join(directory, "slideshow.mp4");
		const thumbnailPath = join(directory, "thumbnail.jpg");

		if (cycles === 1) {
			const assPath = join(directory, "counter.ass");
			await Bun.write(
				assPath,
				buildSlideshowCounterAss({
					width,
					height,
					duration,
					slideCount: visuals.length,
					delaySeconds: options.delaySeconds,
				}),
			);
			const args = buildVisualInputArgs(visuals, paths);
			if (loopAudio) {
				args.push("-stream_loop", "-1");
			}
			args.push("-i", audioPath);
			const filters = buildCycleFilters(
				visuals.length,
				width,
				height,
				slotSeconds,
				transition,
				false,
				assPath,
			);
			filters.push(
				"[outv]split=2[vmain][vthumb]",
				"[vthumb]scale=320:320:force_original_aspect_ratio=decrease[thumb]",
				`[${visuals.length}:a:0]asetpts=PTS-STARTPTS,apad,atrim=duration=${duration}[outa]`,
			);
			args.push(
				"-filter_complex",
				filters.join(";"),
				"-map",
				"[vmain]",
				"-map",
				"[outa]",
				"-t",
				String(duration),
				"-c:v",
				"libx264",
				"-preset",
				"veryfast",
				"-crf",
				"21",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"aac",
				"-b:a",
				"192k",
				"-movflags",
				"+faststart",
				"-avoid_negative_ts",
				"make_zero",
				"-use_editlist",
				"0",
				outputPath,
				"-map",
				"[thumb]",
				"-frames:v",
				"1",
				"-c:v",
				"mjpeg",
				"-q:v",
				"5",
				thumbnailPath,
			);
			const encoded = await runFfmpeg(ffmpegPath, args);
			if (encoded.exitCode !== 0) {
				throw new Error(
					`Audio slider video encoding failed: ${encoded.stderr}`,
				);
			}
		} else {
			const loopAssPath = join(directory, "loop.ass");
			const finalAssPath = join(directory, "final.ass");
			const loopCyclePath = join(directory, "loop.mp4");
			const finalCyclePath = join(directory, "final.mp4");
			await Promise.all([
				Bun.write(
					loopAssPath,
					buildSlideshowCounterAss({
						width,
						height,
						duration: cycleSeconds,
						slideCount: visuals.length,
						delaySeconds: options.delaySeconds,
						wrapToFirst: true,
					}),
				),
				Bun.write(
					finalAssPath,
					buildSlideshowCounterAss({
						width,
						height,
						duration: cycleSeconds,
						slideCount: visuals.length,
						delaySeconds: options.delaySeconds,
						wrapToFirst: false,
					}),
				),
			]);

			const encodeCycle = async (
				cyclePath: string,
				assPath: string,
				wrapToFirst: boolean,
				withThumb: boolean,
			) => {
				const args = buildVisualInputArgs(visuals, paths);
				const filters = buildCycleFilters(
					visuals.length,
					width,
					height,
					slotSeconds,
					transition,
					wrapToFirst,
					assPath,
				);
				if (withThumb) {
					filters.push(
						"[outv]split=2[vmain][vthumb]",
						"[vthumb]scale=320:320:force_original_aspect_ratio=decrease[thumb]",
					);
				}
				args.push(
					"-filter_complex",
					filters.join(";"),
					"-map",
					withThumb ? "[vmain]" : "[outv]",
					"-frames:v",
					String(cycleFrames),
					"-an",
					"-c:v",
					"libx264",
					"-preset",
					"veryfast",
					"-crf",
					"21",
					"-pix_fmt",
					"yuv420p",
					"-bf",
					"0",
					"-g",
					String(cycleFrames),
					"-keyint_min",
					String(cycleFrames),
					"-sc_threshold",
					"0",
					"-video_track_timescale",
					"90000",
					cyclePath,
				);
				if (withThumb) {
					args.push(
						"-map",
						"[thumb]",
						"-frames:v",
						"1",
						"-c:v",
						"mjpeg",
						"-q:v",
						"5",
						thumbnailPath,
					);
				}
				const encoded = await runFfmpeg(ffmpegPath, args);
				if (encoded.exitCode !== 0) {
					throw new Error(
						`Audio slider video encoding failed: ${encoded.stderr}`,
					);
				}
			};

			await Promise.all([
				encodeCycle(loopCyclePath, loopAssPath, true, true),
				encodeCycle(finalCyclePath, finalAssPath, false, false),
			]);

			const concatListPath = join(directory, "concat.txt");
			const concatEntries = [
				...Array.from({ length: cycles - 1 }, () => "file 'loop.mp4'"),
				"file 'final.mp4'",
			].join("\n");
			await Bun.write(concatListPath, `${concatEntries}\n`);

			const muxed = await runFfmpeg(ffmpegPath, [
				"-nostdin",
				"-hide_banner",
				"-loglevel",
				"error",
				"-y",
				"-f",
				"concat",
				"-safe",
				"0",
				"-i",
				concatListPath,
				...(loopAudio ? ["-stream_loop", "-1"] : []),
				"-i",
				audioPath,
				"-map",
				"0:v:0",
				"-map",
				"1:a:0",
				"-c:v",
				"copy",
				"-af",
				`asetpts=PTS-STARTPTS,apad,atrim=duration=${duration}`,
				"-c:a",
				"aac",
				"-b:a",
				"192k",
				"-t",
				String(duration),
				"-movflags",
				"+faststart",
				"-avoid_negative_ts",
				"make_zero",
				"-use_editlist",
				"0",
				outputPath,
			]);
			if (muxed.exitCode !== 0) {
				throw new Error(
					`Audio slider video encoding failed: ${muxed.stderr}`,
				);
			}
		}

		const [data, thumbnail] = await Promise.all([
			Bun.file(outputPath)
				.arrayBuffer()
				.then((buf) => new Uint8Array(buf)),
			Bun.file(thumbnailPath)
				.arrayBuffer()
				.then((buf) => new Uint8Array(buf)),
		]);
		if (data.length === 0) {
			throw new Error("Audio slider video encoding produced an empty file");
		}
		if (!isValidJpegThumbnail(thumbnail)) {
			throw new Error("Slideshow counter thumbnail extraction failed");
		}
		return {
			data,
			thumbnail,
			width,
			height,
			duration: Math.ceil(duration),
		};
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
