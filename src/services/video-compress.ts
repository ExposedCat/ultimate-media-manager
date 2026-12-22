import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

import { APP_ENV } from "../config/env.ts";

export const TARGET_SIZE_RATIO = 0.96;
const MUX_OVERHEAD_FACTOR = 0.975;
export const MIN_VIDEO_BITRATE_BPS = 80_000;
const MAX_CONCURRENT_COMPRESSIONS = 2;
const FFMPEG_THREADS = Math.max(
	1,
	Math.floor(availableParallelism() / MAX_CONCURRENT_COMPRESSIONS),
);
const FFMPEG_PASS_TIMEOUT_MS = 180_000;
const NULL_SINK = process.platform === "win32" ? "NUL" : "/dev/null";

export type VideoPreset = "medium" | "fast" | "veryfast" | "superfast";

export type VideoStreamInfo = {
	duration: number;
	width: number;
	height: number;
	fps?: number;
	hasAudio: boolean;
	audioCodec?: string;
	audioBitrate?: number;
};

export type CompressionPlan = {
	videoBitrate: number;
	maxrate: number;
	bufsize: number;
	audioCopy: boolean;
	audioBitrate: number;
	hasAudio: boolean;
	width: number;
	height: number;
	scaled: boolean;
	fpsCap?: number;
	preset: VideoPreset;
};

export type CompressedVideo = {
	data: Uint8Array;
	width: number;
	height: number;
	duration: number;
};

export type CompressVideoOptions = {
	maxBytes: number;
	duration?: number;
	width?: number;
	height?: number;
	ffmpegPath?: string;
	timeoutMs?: number;
};

class ConcurrencyLimiter {
	private active = 0;
	private readonly waiters: Array<() => void> = [];

	constructor(private readonly maxConcurrent: number) {}

	async run<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= this.maxConcurrent) {
			await new Promise<void>((resolve) => {
				this.waiters.push(resolve);
			});
		}
		this.active++;
		try {
			return await task();
		} finally {
			this.active--;
			this.waiters.shift()?.();
		}
	}
}

const compressionLimiter = new ConcurrencyLimiter(MAX_CONCURRENT_COMPRESSIONS);

function roundEven(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

function selectTargetAudioBitrate(totalBps: number): number {
	if (totalBps >= 1_500_000) return 128_000;
	if (totalBps >= 700_000) return 96_000;
	if (totalBps >= 350_000) return 64_000;
	return 48_000;
}

function selectMaxShortEdge(videoBitrate: number): number {
	if (videoBitrate >= 2_500_000) return 1080;
	if (videoBitrate >= 1_000_000) return 720;
	if (videoBitrate >= 450_000) return 480;
	return 360;
}

function selectPreset(duration: number): VideoPreset {
	if (duration <= 180) return "medium";
	if (duration <= 600) return "fast";
	if (duration <= 1800) return "veryfast";
	return "superfast";
}

export function planVideoCompression(
	info: VideoStreamInfo,
	maxBytes: number,
): CompressionPlan | null {
	if (!Number.isFinite(info.duration) || info.duration <= 0 || maxBytes <= 0) {
		return null;
	}
	if (info.width <= 0 || info.height <= 0) {
		return null;
	}

	const targetBytes = Math.floor(maxBytes * TARGET_SIZE_RATIO);
	const totalBps = Math.floor(
		(targetBytes * 8 * MUX_OVERHEAD_FACTOR) / info.duration,
	);

	let audioCopy = false;
	let audioBitrate = 0;
	if (info.hasAudio) {
		const targetAudio = selectTargetAudioBitrate(totalBps);
		if (
			info.audioCodec === "aac" &&
			info.audioBitrate !== undefined &&
			info.audioBitrate > 0 &&
			info.audioBitrate <= targetAudio
		) {
			audioCopy = true;
			audioBitrate = info.audioBitrate;
		} else {
			audioBitrate = targetAudio;
		}
	}

	const videoBitrate = totalBps - audioBitrate;
	if (videoBitrate < MIN_VIDEO_BITRATE_BPS) {
		return null;
	}

	const maxShortEdge = selectMaxShortEdge(videoBitrate);
	const shortEdge = Math.min(info.width, info.height);
	let width: number;
	let height: number;
	if (shortEdge > maxShortEdge) {
		const scale = maxShortEdge / shortEdge;
		width = roundEven(info.width * scale);
		height = roundEven(info.height * scale);
	} else {
		width = roundEven(info.width);
		height = roundEven(info.height);
	}

	const scaled = width !== info.width || height !== info.height;
	const fpsCap =
		info.fps !== undefined && info.fps > 32 && videoBitrate < 3_500_000
			? 30
			: undefined;

	return {
		videoBitrate,
		maxrate: Math.floor(videoBitrate * 1.5),
		bufsize: Math.floor(videoBitrate * 2),
		audioCopy,
		audioBitrate,
		hasAudio: info.hasAudio,
		width,
		height,
		scaled,
		...(fpsCap !== undefined && { fpsCap }),
		preset: selectPreset(info.duration),
	};
}

export function parseFfmpegProbe(
	stderr: string,
	fallback: { duration?: number; width?: number; height?: number } = {},
): VideoStreamInfo | null {
	const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
	const probedDuration = durationMatch
		? Number(durationMatch[1]) * 3600 +
			Number(durationMatch[2]) * 60 +
			Number(durationMatch[3])
		: undefined;
	const duration =
		probedDuration && probedDuration > 0 ? probedDuration : fallback.duration;
	if (!duration || duration <= 0) {
		return null;
	}

	const videoLine = stderr
		.split("\n")
		.find(
			(line) =>
				/Stream\s+#\d+:\d+.*:\s*Video:/.test(line) &&
				!/\(attached pic\)/i.test(line),
		);
	if (!videoLine && (!fallback.width || !fallback.height)) {
		return null;
	}

	const dimsMatch = videoLine?.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/);
	let width = dimsMatch ? Number(dimsMatch[1]) : fallback.width;
	let height = dimsMatch ? Number(dimsMatch[2]) : fallback.height;
	if (!width || !height) {
		return null;
	}

	const rotationMatch = stderr.match(
		/(?:displaymatrix:\s*rotation\s+of|rotate\s*:)\s*(-?\d+(?:\.\d+)?)/i,
	);
	if (rotationMatch) {
		const angle = Math.abs(Math.round(Number(rotationMatch[1]))) % 180;
		if (angle === 90) {
			[width, height] = [height, width];
		}
	}

	const fpsMatch = videoLine?.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)\b/);
	const fps = fpsMatch ? Number(fpsMatch[1]) : undefined;

	const audioLine = stderr
		.split("\n")
		.find((line) => /Stream\s+#\d+:\d+.*:\s*Audio:/.test(line));
	const hasAudio = audioLine !== undefined;
	const audioCodec = audioLine
		?.match(/Audio:\s*([a-z0-9_]+)/i)?.[1]
		?.toLowerCase();
	const audioBitrateMatch = audioLine?.match(/(\d+)\s*kb\/s/i);
	const audioBitrate = audioBitrateMatch
		? Number(audioBitrateMatch[1]) * 1000
		: undefined;

	return {
		duration,
		width,
		height,
		...(fps !== undefined && Number.isFinite(fps) && { fps }),
		hasAudio,
		...(audioCodec && { audioCodec }),
		...(audioBitrate !== undefined && { audioBitrate }),
	};
}

async function runFfmpeg(
	ffmpegPath: string,
	args: string[],
	timeoutMs: number,
): Promise<{ exitCode: number; stderr: string }> {
	try {
		const proc = Bun.spawn([ffmpegPath, ...args], {
			stdout: "ignore",
			stderr: "pipe",
		});
		const timer = setTimeout(() => {
			proc.kill();
		}, timeoutMs);
		try {
			const [stderr, exitCode] = await Promise.all([
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			return { exitCode, stderr };
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		return {
			exitCode: -1,
			stderr: error instanceof Error ? error.message : String(error),
		};
	}
}

function buildVideoFilter(
	plan: CompressionPlan,
	scaleFlags: "lanczos" | "fast_bilinear",
): string | null {
	const filters: string[] = [];
	if (plan.scaled) {
		filters.push(`scale=${plan.width}:${plan.height}:flags=${scaleFlags}`);
	}
	if (plan.fpsCap !== undefined) {
		filters.push(`fps=${plan.fpsCap}`);
	}
	return filters.length > 0 ? filters.join(",") : null;
}

function buildCommonVideoArgs(
	plan: CompressionPlan,
	scaleFlags: "lanczos" | "fast_bilinear",
): string[] {
	const videoFilter = buildVideoFilter(plan, scaleFlags);
	return [
		"-threads",
		String(FFMPEG_THREADS),
		"-map",
		"0:v:0",
		...(videoFilter ? ["-vf", videoFilter] : []),
		"-c:v",
		"libx264",
		"-preset",
		plan.preset,
		"-profile:v",
		"high",
		"-level:v",
		"4.1",
		"-pix_fmt",
		"yuv420p",
		"-x264-params",
		"aq-mode=2",
		"-b:v",
		String(plan.videoBitrate),
		"-maxrate",
		String(plan.maxrate),
		"-bufsize",
		String(plan.bufsize),
	];
}

async function runPass1(
	ffmpegPath: string,
	inputPath: string,
	passlogPath: string,
	plan: CompressionPlan,
	timeoutMs: number,
): Promise<boolean> {
	const pass1 = await runFfmpeg(
		ffmpegPath,
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-i",
			inputPath,
			...buildCommonVideoArgs(plan, "fast_bilinear"),
			"-pass",
			"1",
			"-passlogfile",
			passlogPath,
			"-an",
			"-sn",
			"-dn",
			"-f",
			"null",
			NULL_SINK,
		],
		timeoutMs,
	);
	return pass1.exitCode === 0;
}

async function runPass2(
	ffmpegPath: string,
	inputPath: string,
	outputPath: string,
	passlogPath: string,
	plan: CompressionPlan,
	timeoutMs: number,
): Promise<Uint8Array | null> {
	const audioArgs = !plan.hasAudio
		? ["-an"]
		: plan.audioCopy
			? ["-map", "0:a:0?", "-c:a", "copy"]
			: [
					"-map",
					"0:a:0?",
					"-c:a",
					"aac",
					"-b:a",
					String(plan.audioBitrate),
					"-ac",
					"2",
				];

	const pass2 = await runFfmpeg(
		ffmpegPath,
		[
			"-y",
			"-hide_banner",
			"-loglevel",
			"error",
			"-i",
			inputPath,
			...buildCommonVideoArgs(plan, "lanczos"),
			"-pass",
			"2",
			"-passlogfile",
			passlogPath,
			...audioArgs,
			"-sn",
			"-dn",
			"-movflags",
			"+faststart",
			outputPath,
		],
		timeoutMs,
	);
	if (pass2.exitCode !== 0) {
		return null;
	}

	const outputFile = Bun.file(outputPath);
	if (!(await outputFile.exists())) {
		return null;
	}
	return new Uint8Array(await outputFile.arrayBuffer());
}

export type PreparedMp4 = {
	data: Uint8Array;
	thumbnail: Uint8Array;
	width: number;
	height: number;
	duration: number;
};

function validJpegThumbnail(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 4 &&
		bytes.length < 200_000 &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[bytes.length - 2] === 0xff &&
		bytes[bytes.length - 1] === 0xd9
	);
}

function parseEncodedTimeSeconds(stderr: string): number | undefined {
	let last: number | undefined;
	for (const match of stderr.matchAll(
		/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g,
	)) {
		const seconds =
			Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
		if (Number.isFinite(seconds) && seconds > 0) last = seconds;
	}
	return last;
}

export async function prepareDownloadedMp4(
	bytes: Uint8Array,
	options: {
		ffmpegPath?: string;
		skipRemuxAboveBytes?: number;
		timeoutMs?: number;
	} = {},
): Promise<PreparedMp4 | null> {
	if (bytes.byteLength === 0) return null;
	const ffmpegPath = options.ffmpegPath ?? APP_ENV.FFMPEG_PATH;
	const timeoutMs = options.timeoutMs ?? 60_000;
	const skipRemux =
		options.skipRemuxAboveBytes !== undefined &&
		bytes.byteLength > options.skipRemuxAboveBytes;

	const workDir = await mkdtemp(join(tmpdir(), "umm-mp4-"));
	const inputPath = join(workDir, "input.mp4");
	const outputPath = join(workDir, "output.mp4");
	const thumbnailPath = join(workDir, "thumbnail.jpg");

	try {
		await Bun.write(inputPath, bytes);
		const args = skipRemux
			? [
					"-nostdin",
					"-hide_banner",
					"-y",
					"-i",
					inputPath,
					"-map",
					"0:v:0",
					"-frames:v",
					"1",
					"-vf",
					"scale=320:320:force_original_aspect_ratio=decrease",
					"-c:v",
					"mjpeg",
					"-q:v",
					"5",
					thumbnailPath,
				]
			: [
					"-nostdin",
					"-hide_banner",
					"-y",
					"-i",
					inputPath,
					"-map",
					"0:v:0",
					"-map",
					"0:a:0?",
					"-c",
					"copy",
					"-movflags",
					"+faststart",
					"-avoid_negative_ts",
					"make_zero",
					"-use_editlist",
					"0",
					outputPath,
					"-map",
					"0:v:0",
					"-frames:v",
					"1",
					"-vf",
					"scale=320:320:force_original_aspect_ratio=decrease",
					"-c:v",
					"mjpeg",
					"-q:v",
					"5",
					thumbnailPath,
				];
		const run = await runFfmpeg(ffmpegPath, args, timeoutMs);
		if (run.exitCode !== 0) return null;

		const encodedTime = parseEncodedTimeSeconds(run.stderr);
		let info = parseFfmpegProbe(run.stderr, { duration: encodedTime });
		if (!info && !skipRemux) {
			const fallbackProbe = await runFfmpeg(
				ffmpegPath,
				["-nostdin", "-hide_banner", "-i", outputPath],
				Math.min(timeoutMs, 15_000),
			);
			info = parseFfmpegProbe(fallbackProbe.stderr, { duration: encodedTime });
		}
		if (!info) return null;

		const [data, thumbnail] = await Promise.all([
			skipRemux
				? Promise.resolve(bytes)
				: Bun.file(outputPath)
						.arrayBuffer()
						.then((buf) => new Uint8Array(buf)),
			Bun.file(thumbnailPath)
				.arrayBuffer()
				.then((buf) => new Uint8Array(buf)),
		]);
		if (data.byteLength === 0 || !validJpegThumbnail(thumbnail)) {
			return null;
		}
		return {
			data,
			thumbnail,
			width: info.width,
			height: info.height,
			duration: Math.ceil(info.duration),
		};
	} finally {
		await rm(workDir, { recursive: true, force: true });
	}
}

export async function compressVideoToFit(
	bytes: Uint8Array,
	options: CompressVideoOptions,
): Promise<CompressedVideo | null> {
	if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
		return null;
	}

	const ffmpegPath = options.ffmpegPath ?? APP_ENV.FFMPEG_PATH;
	const timeoutMs = options.timeoutMs ?? FFMPEG_PASS_TIMEOUT_MS;

	return compressionLimiter.run(async () => {
		const startedAt = Date.now();
		const workDir = await mkdtemp(join(tmpdir(), "umm-compress-"));
		const inputPath = join(workDir, "input.mp4");
		const outputPath = join(workDir, "output.mp4");
		const passlogPath = join(workDir, "passlog");

		try {
			await Bun.write(inputPath, bytes);
			const probe = await runFfmpeg(
				ffmpegPath,
				["-hide_banner", "-i", inputPath],
				Math.min(timeoutMs, 15_000),
			);
			const info = parseFfmpegProbe(probe.stderr, {
				duration: options.duration,
				width: options.width,
				height: options.height,
			});
			if (!info) {
				return null;
			}

			let plan = planVideoCompression(info, options.maxBytes);
			if (!plan) {
				return null;
			}

			if (
				!(await runPass1(ffmpegPath, inputPath, passlogPath, plan, timeoutMs))
			) {
				return null;
			}
			let output = await runPass2(
				ffmpegPath,
				inputPath,
				outputPath,
				passlogPath,
				plan,
				timeoutMs,
			);
			if (!output) {
				return null;
			}

			if (output.byteLength > options.maxBytes) {
				const targetBytes = Math.floor(options.maxBytes * TARGET_SIZE_RATIO);
				const tighterBitrate = Math.floor(
					plan.videoBitrate * (targetBytes / output.byteLength) * 0.9,
				);
				if (tighterBitrate < MIN_VIDEO_BITRATE_BPS) {
					return null;
				}
				plan = {
					...plan,
					videoBitrate: tighterBitrate,
					maxrate: Math.floor(tighterBitrate * 1.5),
					bufsize: Math.floor(tighterBitrate * 2),
				};
				output = await runPass2(
					ffmpegPath,
					inputPath,
					outputPath,
					passlogPath,
					plan,
					timeoutMs,
				);
				if (!output || output.byteLength > options.maxBytes) {
					return null;
				}
			}

			console.info("[VideoCompress] Compressed oversized video", {
				inputBytes: bytes.byteLength,
				outputBytes: output.byteLength,
				inputDimensions: `${info.width}x${info.height}`,
				outputDimensions: `${plan.width}x${plan.height}`,
				videoBitrate: plan.videoBitrate,
				preset: plan.preset,
				elapsedMs: Date.now() - startedAt,
			});

			return {
				data: output,
				width: plan.width,
				height: plan.height,
				duration: Math.round(info.duration),
			};
		} finally {
			await rm(workDir, { recursive: true, force: true });
		}
	});
}
