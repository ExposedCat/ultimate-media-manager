import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { APP_ENV } from "../config/env.ts";
import { parseFfmpegProbe } from "./video-compress.ts";

const FONTS_DIR = fileURLToPath(new URL("../assets/fonts", import.meta.url));
const COUNTER_FONT_NAME = "Inter SemiBold";
const REFERENCE_SHORT_SIDE = 720;
const MAX_TRANSITION_SECONDS = 0.3;
const BEZIER_CIRCLE_KAPPA = 0.5522847498;

export type SlideshowCounterLayout = {
	x: number;
	y: number;
	width: number;
	height: number;
	radius: number;
	fontSize: number;
};

export type SlideshowCounterSegment = {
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

export function computeCounterLayout(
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

export function computeCounterSegments(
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

export function buildSlideshowCounterAss(options: {
	width: number;
	height: number;
	duration: number;
	slideCount: number;
	delaySeconds?: number;
}): string {
	const { width, height, duration, slideCount, delaySeconds } = options;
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

	const textEvents = computeCounterSegments(
		duration,
		slideCount,
		delaySeconds,
	).map(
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

async function runFfmpeg(
	ffmpegPath: string,
	args: string[],
): Promise<{ exitCode: number; stderr: string }> {
	const proc = Bun.spawn([ffmpegPath, ...args], {
		stdout: "ignore",
		stderr: "pipe",
	});
	const [stderr, exitCode] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { exitCode, stderr };
}

export type SlideshowCounterVideo = {
	data: Uint8Array;
	thumbnail: Uint8Array;
	width: number;
	height: number;
	duration: number;
};

function validThumbnail(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 4 &&
		bytes.length < 200_000 &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[bytes.length - 2] === 0xff &&
		bytes[bytes.length - 1] === 0xd9
	);
}

export async function addSlideshowCounterVideo(
	video: Blob,
	options: {
		slideCount: number;
		delaySeconds?: number;
		ffmpegPath?: string;
	},
): Promise<SlideshowCounterVideo> {
	if (!Number.isInteger(options.slideCount) || options.slideCount < 1) {
		throw new Error("slideCount must be a positive integer");
	}
	const ffmpegPath = options.ffmpegPath ?? APP_ENV.FFMPEG_PATH;
	const directory = await mkdtemp(join(tmpdir(), "umm-slideshow-counter-"));
	try {
		const inputPath = join(directory, "input.mp4");
		const assPath = join(directory, "counter.ass");
		const outputPath = join(directory, "output.mp4");
		const thumbnailPath = join(directory, "thumbnail.jpg");

		await Bun.write(inputPath, await video.arrayBuffer());

		const probe = await runFfmpeg(ffmpegPath, [
			"-nostdin",
			"-hide_banner",
			"-i",
			inputPath,
		]);
		const info = parseFfmpegProbe(probe.stderr);
		if (!info) {
			throw new Error(`Slideshow counter probe failed: ${probe.stderr}`);
		}

		const ass = buildSlideshowCounterAss({
			width: info.width,
			height: info.height,
			duration: info.duration,
			slideCount: options.slideCount,
			delaySeconds: options.delaySeconds,
		});
		await Bun.write(assPath, ass);

		const assFilter = `ass=filename='${escapeFilterPath(assPath)}':fontsdir='${escapeFilterPath(FONTS_DIR)}'`;
		const filterComplex = `[0:v:0]${assFilter},split=2[vmain][vthumb];[vthumb]scale=320:320:force_original_aspect_ratio=decrease[thumb]`;
		const encoded = await runFfmpeg(ffmpegPath, [
			"-nostdin",
			"-hide_banner",
			"-loglevel",
			"error",
			"-y",
			"-i",
			inputPath,
			"-filter_complex",
			filterComplex,
			"-map",
			"[vmain]",
			"-map",
			"0:a?",
			"-c:v",
			"libx264",
			"-preset",
			"veryfast",
			"-crf",
			"20",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"copy",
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
		]);
		if (encoded.exitCode !== 0) {
			throw new Error(`Slideshow counter overlay failed: ${encoded.stderr}`);
		}

		const [bytes, thumbnail] = await Promise.all([
			Bun.file(outputPath)
				.arrayBuffer()
				.then((buf) => new Uint8Array(buf)),
			Bun.file(thumbnailPath)
				.arrayBuffer()
				.then((buf) => new Uint8Array(buf)),
		]);
		if (bytes.length === 0) {
			throw new Error("Slideshow counter overlay produced an empty file");
		}
		if (!validThumbnail(thumbnail)) {
			throw new Error("Slideshow counter thumbnail extraction failed");
		}
		return {
			data: bytes,
			thumbnail,
			width: info.width,
			height: info.height,
			duration: Math.ceil(info.duration),
		};
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

export async function addSlideshowCounter(
	video: Blob,
	options: {
		slideCount: number;
		delaySeconds?: number;
		ffmpegPath?: string;
	},
): Promise<Blob> {
	const result = await addSlideshowCounterVideo(video, options);
	return new Blob([result.data.slice().buffer], { type: "video/mp4" });
}
