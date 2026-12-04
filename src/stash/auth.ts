import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Collection, Db } from "mongodb";

export type StashAccount = {
	id: number;
	name: string;
	picture?: string;
};

type Session = {
	_id: string;
	account: StashAccount;
	expiresAt: Date;
};

type Login = {
	_id: string;
	verifier: string;
	browserKey: string;
	expiresAt: Date;
};

const TELEGRAM = "https://oauth.telegram.org";
const LOGIN_SECONDS = 600;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const encoder = new TextEncoder();
const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", TELEGRAM));

function base64Url(bytes: Uint8Array) {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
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

function expiresIn(seconds: number) {
	return new Date(Date.now() + seconds * 1000);
}

export class StashAuth {
	private readonly sessions: Collection<Session>;
	private readonly logins: Collection<Login>;
	private readonly secure: boolean;
	private readonly sessionName: string;
	private readonly loginName: string;
	private readonly callback: string;

	constructor(
		db: Db,
		readonly origin: string,
		private readonly clientId: string,
		private readonly secret: string | undefined,
	) {
		this.sessions = db.collection("stashSessions");
		this.logins = db.collection("stashLogins");
		this.secure = origin.startsWith("https:");
		this.sessionName = this.secure ? "__Host-ummr_session" : "ummr_session";
		this.loginName = this.secure ? "__Host-ummr_login" : "ummr_login";
		this.callback = `${origin}/auth/telegram/callback`;
	}

	get configured() {
		return Boolean(this.secret);
	}

	async init() {
		await Promise.all([
			this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
			this.logins.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
		]);
	}

	private cookie(name: string, value: string, seconds: number) {
		return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${this.secure ? "; Secure" : ""}`;
	}

	private sessionToken(request: Request, extension: boolean) {
		return extension
			? request.headers.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1]
			: readCookie(request, this.sessionName);
	}

	async account(request: Request, extension = false) {
		const token = this.sessionToken(request, extension);
		if (!validToken(token)) return null;
		const session = await this.sessions.findOne({
			_id: await hash(token),
			expiresAt: { $gt: new Date() },
		});
		return session?.account ?? null;
	}

	async logout(request: Request) {
		const token = this.sessionToken(request, false);
		if (validToken(token))
			await this.sessions.deleteOne({ _id: await hash(token) });
		return this.cookie(this.sessionName, "", 0);
	}

	async begin() {
		const state = randomToken();
		const verifier = randomToken();
		const browserKey = randomToken();

		await this.logins.insertOne({
			_id: await hash(state),
			browserKey: await hash(browserKey),
			verifier,
			expiresAt: expiresIn(LOGIN_SECONDS),
		});
		const url = new URL("/auth", TELEGRAM);
		url.search = new URLSearchParams({
			client_id: this.clientId,
			redirect_uri: this.callback,
			response_type: "code",
			scope: "openid profile",
			state,
			code_challenge: await hash(verifier),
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
		const { value: login } = await this.logins.findOneAndDelete({
			_id: await hash(state),
			browserKey: await hash(browserKey),
			expiresAt: { $gt: new Date() },
		});
		if (!login || !code) return null;

		const response = await fetch(new URL("/token", TELEGRAM), {
			method: "POST",
			headers: {
				Authorization: `Basic ${btoa(`${this.clientId}:${this.secret}`)}`,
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
		await this.sessions.insertOne({
			_id: await hash(token),
			account,
			expiresAt: expiresIn(SESSION_SECONDS),
		});
		return [
			this.cookie(this.sessionName, token, SESSION_SECONDS),
			this.cookie(this.loginName, "", 0),
		];
	}
}
