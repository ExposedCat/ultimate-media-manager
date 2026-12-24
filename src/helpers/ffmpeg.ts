export async function runFfmpeg(
	ffmpegPath: string,
	args: string[],
	timeoutMs = 120_000,
): Promise<{ exitCode: number; stderr: string; timedOut: boolean }> {
	try {
		const proc = Bun.spawn([ffmpegPath, ...args], {
			stdout: "ignore",
			stderr: "pipe",
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			proc.kill();
		}, timeoutMs);
		try {
			const [stderr, exitCode] = await Promise.all([
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			return { exitCode, stderr, timedOut };
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		return {
			exitCode: -1,
			stderr: error instanceof Error ? error.message : String(error),
			timedOut: false,
		};
	}
}

export function isValidJpegThumbnail(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 4 &&
		bytes.length < 200_000 &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[bytes.length - 2] === 0xff &&
		bytes[bytes.length - 1] === 0xd9
	);
}
