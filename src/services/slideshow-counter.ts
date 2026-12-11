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

export function computeCounterLayout(
	videoWidth: number,
	videoHeight: number,
	slideCount: number,
): SlideshowCounterLayout {
	const scale = Math.min(videoWidth, videoHeight) / REFERENCE_SHORT_SIDE;
	const fontSize = Math.round(30 * scale);
	const height = Math.round(38 * scale);
	const radius = Math.round(14 * scale);
	const digits = String(slideCount).length * 2;
	const digitWidth = fontSize * 0.44;
	const slashWidth = fontSize * 0.4;
	const paddingLeft = Math.round(13 * scale);
	const paddingRight = Math.round(15 * scale);
	const width = Math.round(
		digits * digitWidth + slashWidth + paddingLeft + paddingRight,
	);

	return {
		x: 0,
		y: 0,
		width,
		height,
		radius,
		fontSize,
	};
}

export function computeCounterSegments(
	duration: number,
	slideCount: number,
): SlideshowCounterSegment[] {
	const endPadding = duration + 1;
	if (slideCount === 1) {
		return [{ current: 1, total: 1, start: 0, end: endPadding }];
	}

	const slotSeconds = duration / slideCount;
	const transitionSeconds = Math.min(MAX_TRANSITION_SECONDS, slotSeconds / 2);
	const switchLead = transitionSeconds / 2;

	return Array.from({ length: slideCount }, (_, index) => {
		const start = index === 0 ? 0 : Math.max(0, index * slotSeconds - switchLead);
		const end =
			index === slideCount - 1
				? endPadding
				: Math.max(start, (index + 1) * slotSeconds - switchLead);
		return {
			current: index + 1,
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

function buildCornerTabPath(
	width: number,
	height: number,
	radius: number,
): string {
	const r = Math.min(radius, width, height);
	const kappa = r * BEZIER_CIRCLE_KAPPA;
	const fmt = (value: number) => value.toFixed(2);
	return [
		"m 0.00 0.00",
		`l ${fmt(width)} 0.00`,
		`l ${fmt(width)} ${fmt(height - r)}`,
		`b ${fmt(width)} ${fmt(height - r + kappa)} ${fmt(width - r + kappa)} ${fmt(height)} ${fmt(width - r)} ${fmt(height)}`,
		`l 0.00 ${fmt(height)}`,
		"l 0.00 0.00",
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
}): string {
	const { width, height, duration, slideCount } = options;
	const layout = computeCounterLayout(width, height, slideCount);
	const scale = Math.min(width, height) / REFERENCE_SHORT_SIDE;
	const centerX = (layout.width / 2 - 1 * scale).toFixed(1);
	const centerY = (layout.height / 2 + layout.fontSize * 0.05).toFixed(1);
	const endTime = formatAssTimestamp(duration + 1);
	const tabShape = buildCornerTabPath(
		layout.width,
		layout.height,
		layout.radius,
	);

	const textEvents = computeCounterSegments(duration, slideCount).map(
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
		`Style: Tab,${COUNTER_FONT_NAME},${layout.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
		`Style: Text,${COUNTER_FONT_NAME},${layout.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0.5,0,1,0,0,5,0,0,0,1`,
		"",
		"[Events]",
		"Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
		`Dialogue: 0,0:00:00.00,${endTime},Tab,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H141111&\\1a&H5C&\\blur0.3\\p1}${tabShape}{\\p0}`,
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

export async function addSlideshowCounter(
	video: Blob,
	options: {
		slideCount: number;
		ffmpegPath?: string;
	},
): Promise<Blob> {
	if (!Number.isInteger(options.slideCount) || options.slideCount < 1) {
		throw new Error("slideCount must be a positive integer");
	}
	const ffmpegPath = options.ffmpegPath ?? APP_ENV.FFMPEG_PATH;
	const directory = await mkdtemp(join(tmpdir(), "umm-slideshow-counter-"));
	try {
		const inputPath = join(directory, "input.mp4");
		const assPath = join(directory, "counter.ass");
		const outputPath = join(directory, "output.mp4");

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
		});
		await Bun.write(assPath, ass);

		const filter = `ass=filename='${escapeFilterPath(assPath)}':fontsdir='${escapeFilterPath(FONTS_DIR)}'`;
		const encoded = await runFfmpeg(ffmpegPath, [
			"-nostdin",
			"-hide_banner",
			"-loglevel",
			"error",
			"-y",
			"-i",
			inputPath,
			"-vf",
			filter,
			"-map",
			"0:v:0",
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
			outputPath,
		]);
		if (encoded.exitCode !== 0) {
			throw new Error(`Slideshow counter overlay failed: ${encoded.stderr}`);
		}

		const bytes = new Uint8Array(await Bun.file(outputPath).arrayBuffer());
		if (bytes.length === 0) {
			throw new Error("Slideshow counter overlay produced an empty file");
		}
		return new Blob([bytes], { type: "video/mp4" });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
