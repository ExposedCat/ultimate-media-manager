function requireEnv(name: string) {
	const value = Bun.env[name];
	if (value === undefined) {
		throw new Error(`ERROR: Required variable "${name}" is  not specified`);
	}
	return value;
}

function optionalEnv(name: string) {
	const value = Bun.env[name];
	return value?.trim() ? value : undefined;
}

export const APP_ENV = {
	TOKEN: requireEnv("TOKEN"),
	SQLITE_PATH: optionalEnv("SQLITE_PATH") ?? "data/ummr.sqlite",
	CACHE_CHAT_ID: requireEnv("CACHE_CHAT_ID"),
	ADMIN_ID: optionalEnv("ADMIN_ID"),
	WARP_PROXY: optionalEnv("WARP_PROXY"),
	FFMPEG_PATH: Bun.env.FFMPEG_PATH ?? "ffmpeg",
};
