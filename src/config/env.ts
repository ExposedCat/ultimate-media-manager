function requireEnv(name: string): string {
	const value = Bun.env[name]?.trim();
	if (!value) {
		throw new Error(`ERROR: Required variable "${name}" is not specified`);
	}
	return value;
}

function optionalEnv(name: string): string | undefined {
	const value = Bun.env[name]?.trim();
	return value ? value : undefined;
}

function requireIntEnv(name: string): number {
	const raw = requireEnv(name);
	const value = Number(raw);
	if (!Number.isSafeInteger(value)) {
		throw new Error(`ERROR: Variable "${name}" must be an integer`);
	}
	return value;
}

function optionalIntEnv(name: string): number | undefined {
	const raw = optionalEnv(name);
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isSafeInteger(value)) {
		throw new Error(`ERROR: Variable "${name}" must be an integer`);
	}
	return value;
}

export const APP_ENV = {
	get TOKEN() {
		return requireEnv("TOKEN");
	},
	get SQLITE_PATH() {
		return optionalEnv("SQLITE_PATH") ?? "data/ummr.sqlite";
	},
	get CACHE_CHAT_ID() {
		return requireIntEnv("CACHE_CHAT_ID");
	},
	get ADMIN_ID() {
		return optionalIntEnv("ADMIN_ID");
	},
	get WARP_PROXY() {
		return optionalEnv("WARP_PROXY");
	},
	get FFMPEG_PATH() {
		return optionalEnv("FFMPEG_PATH") ?? "ffmpeg";
	},
	get STASH_ORIGIN() {
		return optionalEnv("STASH_ORIGIN");
	},
	get STASH_TELEGRAM_CLIENT_ID() {
		return optionalEnv("STASH_TELEGRAM_CLIENT_ID");
	},
	get STASH_TELEGRAM_CLIENT_SECRET() {
		return optionalEnv("STASH_TELEGRAM_CLIENT_SECRET");
	},
};

export function validateEnv() {
	void APP_ENV.TOKEN;
	void APP_ENV.CACHE_CHAT_ID;
	void APP_ENV.ADMIN_ID;
}
