import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Database } from "../types/database.ts";

export type StashAccount = {
	id: number;
	name: string;
	picture?: string;
};

type SessionRow = {
	account: string;
	expires_at: number;
};

type LoginRow = {
	verifier: string;
};

type CachedSession = {
	account: StashAccount;
	expiresAt: number;
	cachedUntil: number;
};

const TELEGRAM = "https://oauth.telegram.org";
const LOGIN_SECONDS = 600;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const SESSION_CACHE_TTL_MS = 60_000;
const MAX_SESSION_CACHE_ENTRIES = 1_024;
const encoder = new TextEncoder();
const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", TELEGRAM));

function base64Url(bytes: Uint8Array) {
	return Buffer.from(bytes).toString("base64url");
}

function randomToken() {
	return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function hash(value: string) {
	return base64Url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", encoder.encode(value)),
		),
	);
}

export function validToken(value: string | null | undefined): value is string {
	return typeof value === "string" && /^[\w-]{43}$/.test(value);
}

function readCookie(request: Request, name: string) {
	for (const cookie of request.headers.get("cookie")?.split(";") ?? []) {
		const entry = cookie.trim();
		if (entry.startsWith(`${name}=`)) return entry.slice(name.length + 1);
	}
}

function expiresInMs(seconds: number) {
	return Date.now() + seconds * 1000;
}

export class StashAuth {
	private readonly secure: boolean;
	private readonly sessionName: string;
	private readonly loginName: string;
	private readonly callback: string;
	private readonly sessionCache = new Map<string, CachedSession>();

	constructor(
		private readonly db: Database,
		readonly origin: string,
		private readonly clientId: string,
		private readonly secret: string | undefined,
	) {
		this.secure = origin.startsWith("https:");
		this.sessionName = this.secure ? "__Host-ummr_session" : "ummr_session";
		this.loginName = this.secure ? "__Host-ummr_login" : "ummr_login";
		this.callback = `${origin}/auth/telegram/callback`;
	}

	get configured() {
		return Boolean(this.secret);
	}

	async init() {}

	private cookie(name: string, value: string, seconds: number) {
		return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${this.secure ? "; Secure" : ""}`;
	}

	private sessionToken(request: Request, extension: boolean) {
		return extension
			? request.headers.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1]
			: readCookie(request, this.sessionName);
	}

	private cacheSession(tokenHash: string, account: StashAccount, expiresAt: number) {
		this.sessionCache.delete(tokenHash);
		if (this.sessionCache.size >= MAX_SESSION_CACHE_ENTRIES) {
			const oldest = this.sessionCache.keys().next().value;
			if (oldest) this.sessionCache.delete(oldest);
		}
		this.sessionCache.set(tokenHash, {
			account,
			expiresAt,
			cachedUntil: Math.min(expiresAt, Date.now() + SESSION_CACHE_TTL_MS),
		});
	}

	async account(request: Request, extension = false) {
		const token = this.sessionToken(request, extension);
		if (!validToken(token)) return null;
		const tokenHash = await hash(token);
		const now = Date.now();
		const cached = this.sessionCache.get(tokenHash);
		if (cached) {
			if (now < cached.cachedUntil && now < cached.expiresAt) {
				this.sessionCache.delete(tokenHash);
				this.sessionCache.set(tokenHash, cached);
				return cached.account;
			}
			this.sessionCache.delete(tokenHash);
		}
		const row = this.db.sqlite
			.query<SessionRow, [string, number]>(
				"SELECT account, expires_at FROM stash_sessions WHERE id = ? AND expires_at > ?",
			)
			.get(tokenHash, now);
		if (!row) return null;
		const account = JSON.parse(row.account) as StashAccount;
		this.cacheSession(tokenHash, account, row.expires_at);
		return account;
	}

	async logout(request: Request) {
		const token = this.sessionToken(request, false);
		if (validToken(token)) {
			const tokenHash = await hash(token);
			this.sessionCache.delete(tokenHash);
			this.db.sqlite
				.query("DELETE FROM stash_sessions WHERE id = ?")
				.run(tokenHash);
		}
		return this.cookie(this.sessionName, "", 0);
	}

	async begin() {
		const state = randomToken();
		const verifier = randomToken();
		const browserKey = randomToken();

		const [stateHash, browserKeyHash, challenge] = await Promise.all([
			hash(state),
			hash(browserKey),
			hash(verifier),
		]);
		this.db.sqlite
			.query(
				"INSERT INTO stash_logins (id, verifier, browser_key, expires_at) VALUES (?, ?, ?, ?)",
			)
			.run(stateHash, verifier, browserKeyHash, expiresInMs(LOGIN_SECONDS));
		const url = new URL("/auth", TELEGRAM);
		url.search = new URLSearchParams({
			client_id: this.clientId,
			redirect_uri: this.callback,
			response_type: "code",
			scope: "openid profile",
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
		}).toString();
		return {
			url: url.href,
			cookie: this.cookie(this.loginName, browserKey, LOGIN_SECONDS),
		};
	}

	async complete(request: Request) {
		const params = new URL(request.url).searchParams;
		const state = params.get("state");
		const code = params.get("code");
		const browserKey = readCookie(request, this.loginName);
		if (!this.secret || !validToken(state) || !validToken(browserKey))
			return null;
		const [stateHash, browserKeyHash] = await Promise.all([
			hash(state),
			hash(browserKey),
		]);
		const login = this.db.sqlite
			.query<LoginRow, [string, string, number]>(
				`DELETE FROM stash_logins
				 WHERE id = ? AND browser_key = ? AND expires_at > ?
				 RETURNING verifier`,
			)
			.get(stateHash, browserKeyHash, Date.now());
		if (!login || !code) return null;

		const response = await fetch(new URL("/token", TELEGRAM), {
			method: "POST",
			headers: {
				Authorization: `Basic ${Buffer.from(`${this.clientId}:${this.secret}`).toString("base64")}`,
			},
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				client_id: this.clientId,
				redirect_uri: this.callback,
				code_verifier: login.verifier,
			}),
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok)
			throw new Error(`Telegram token endpoint returned ${response.status}`);
		const { id_token } = (await response.json()) as { id_token?: unknown };
		if (typeof id_token !== "string")
			throw new Error("Telegram did not return an ID token");
		const { payload } = await jwtVerify(id_token, keys, {
			issuer: TELEGRAM,
			audience: this.clientId,
			algorithms: ["RS256", "ES256"],
			requiredClaims: ["sub", "iat", "exp", "id"],
		});
		const id = Number(payload.id);
		if (
			!/^\d+$/.test(String(payload.id)) ||
			!Number.isSafeInteger(id) ||
			id <= 0
		) {
			throw new Error("Telegram ID token did not contain a valid user ID");
		}
		const account: StashAccount = {
			id,
			name:
				[payload.name, payload.preferred_username]
					.find(
						(value): value is string =>
							typeof value === "string" && Boolean(value.trim()),
					)
					?.trim()
					.slice(0, 200) ?? "Telegram account",
			picture:
				typeof payload.picture === "string" &&
				/^https:\/\//.test(payload.picture)
					? payload.picture
					: undefined,
		};
		const token = randomToken();
		const tokenHash = await hash(token);
		const expiresAt = expiresInMs(SESSION_SECONDS);
		this.db.sqlite
			.query(
				"INSERT INTO stash_sessions (id, account, expires_at) VALUES (?, ?, ?)",
			)
			.run(tokenHash, JSON.stringify(account), expiresAt);
		this.cacheSession(tokenHash, account, expiresAt);
		return [
			this.cookie(this.sessionName, token, SESSION_SECONDS),
			this.cookie(this.loginName, "", 0),
		];
	}
}
