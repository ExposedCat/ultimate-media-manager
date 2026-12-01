import { escapeHtml } from "../helpers/html.ts";
import type { StashAccount } from "./auth.ts";

const paperPlane = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22 3.4 18.8 21c-.2.9-.8 1.1-1.6.7l-5.3-3.9-2.6 2.5c-.3.3-.5.5-1.1.5l.4-5.4 9.8-8.8c.4-.4-.1-.6-.6-.3L5.7 14 0.6 12.4c-1.1-.3-1.1-1.1.2-1.6l20-7.7c.9-.4 1.5.2 1.2.3Z"/></svg>`;

function initials(name: string) {
	return name
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => Array.from(part)[0])
		.join("")
		.toUpperCase();
}

function extensionBrowser(headers: Headers) {
	const agent = headers.get("User-Agent") ?? "";
	if (
		/\b(?:Android|Mobile|Tablet|iPhone|iPad|iPod)\b/i.test(agent) ||
		headers.get("Sec-CH-UA-Mobile") === "?1" ||
		headers.get("Sec-CH-UA-Platform") === '"Android"'
	)
		return;

	const firefox = /\bFirefox\/(\d+)/.exec(agent);
	if (firefox && /\bGecko\/\d+/.test(agent)) {
		return Number(firefox[1]) >= 140 ? "firefox" : undefined;
	}
	if (
		/\b(?:Chrome|Chromium)\/\d+/.test(agent) ||
		/"Chromium";v="/.test(headers.get("Sec-CH-UA") ?? "")
	)
		return "chromium";
}

function extensionActions(headers: Headers) {
	const browser = extensionBrowser(headers);
	const alternatives = !browser;
	const firefox = `<a class="extension-button" href="/downloads/stash-firefox.xpi">${alternatives ? "Install for Firefox / Zen" : "Install extension"}</a>
		<details><summary>Firefox / Zen install help</summary>
			<p>The XPI requires support for unsigned add-ons. To load it temporarily in desktop Firefox, <a href="/downloads/stash-firefox.zip">download the ZIP</a> and choose <strong>Load Temporary Add-on</strong> under <strong>This Firefox</strong> in <code>about:debugging</code>.</p>
		</details>`;
	const chromium = `<a class="extension-button" href="/downloads/stash-chromium.zip">${alternatives ? "Download for Chromium" : "Download extension"}</a>
		<details><summary>Chrome, Edge and Brave install help</summary>
			<p>Unzip the download. On your browser’s extensions page, turn on <strong>Developer mode</strong>, choose <strong>Load unpacked</strong> and select the extracted folder.</p>
		</details>`;
	return `<section class="extensions" aria-label="Browser extension">${browser === "firefox" ? firefox : browser === "chromium" ? chromium : firefox + chromium}</section>`;
}

export function accountPage(
	account: StashAccount | null,
	configured: boolean,
	loginError: boolean,
	headers: Headers,
) {
	const extension = extensionActions(headers);
	const content = account
		? `<div class="avatar" aria-hidden="true">${escapeHtml(initials(account.name))}${account.picture ? `<img src="${escapeHtml(account.picture)}" alt="">` : ""}</div>
			<h1>${escapeHtml(account.name)}</h1>
			${extension}
			<form action="/auth/logout" method="post"><button class="logout" type="submit">Log out</button></form>`
		: `<form action="/auth/telegram" method="post"><button class="sign-in" type="submit"${configured ? "" : " disabled"}>${paperPlane} Sign in with Telegram</button></form>
			${!configured ? '<p role="status">Telegram sign-in is awaiting setup.</p>' : loginError ? '<p role="status">Telegram sign-in didn’t complete. Please try again.</p>' : ""}
			${extension}`;

	return new Response(
		`<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="theme-color" content="#07070e">
	<title>Stash</title>
	<link rel="stylesheet" href="/stash.css?v=2">
</head>
<body><main aria-label="Stash account">${content}</main></body>
</html>`,
		{
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy":
					"default-src 'none'; style-src 'self'; img-src https:; form-action 'self' https://oauth.telegram.org; base-uri 'none'; frame-ancestors 'none'",
				"Referrer-Policy": "same-origin",
				"X-Content-Type-Options": "nosniff",
			},
		},
	);
}

const stylesheet = `:root {
	color-scheme: dark;
	font-family: system-ui, sans-serif;
	background: #07070e;
	color: #f9f8ff;
}
* { box-sizing: border-box; }
body {
	margin: 0;
	min-height: 100vh;
	min-height: 100svh;
	display: grid;
	place-items: center;
	background:
		radial-gradient(ellipse at 63% 10%, #54288b88, transparent 53%),
		radial-gradient(ellipse at 98% 75%, #a4326e60, transparent 58%),
		radial-gradient(ellipse at 12% 39%, #15568380, transparent 49%),
		radial-gradient(ellipse at 37% 105%, #39237165, transparent 57%),
		#07070e;
}
main {
	position: relative;
	width: min(100% - 3rem, 27rem);
	display: grid;
	justify-items: center;
	gap: 1rem;
	padding: 2rem 0;
	text-align: center;
}
button, .extension-button {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: .65rem;
	min-height: 3rem;
	border-radius: 100vw;
	padding: .7rem 1.35rem;
	font: 650 1rem/1.2 system-ui, sans-serif;
	cursor: pointer;
	transition: background-color .18s ease, box-shadow .18s ease;
}
button:focus-visible, .extensions :focus-visible { outline: 2px solid #fff; outline-offset: 4px; }
.sign-in, .extension-button {
	color: #071024;
	background: #d7edff;
	border: 1px solid #eef7ff;
	box-shadow: 0 12px 55px #4e70ce54, 0 2px 6px #0005;
}
.sign-in:hover:not(:disabled), .extension-button:hover { background: white; box-shadow: 0 12px 65px #6c8efa8a; }
.sign-in:disabled { opacity: .63; cursor: default; }
.extension-button { text-decoration: none; }
.extensions { display: grid; justify-items: center; gap: .6rem; }
.extensions details { color: #d2c8e3; font-size: .85rem; max-width: 22rem; }
.extensions summary { cursor: pointer; }
.extensions details p { margin: .55rem 0 .25rem; font-size: inherit; line-height: 1.5; }
.extensions details a { color: #d7edff; }
.extensions details + .extension-button { margin-top: .45rem; }
.logout { color: #f9f8ff; background: #e4d7ff13; border: 1px solid #e4d7ff4b; }
.logout:hover { background: #e4d7ff25; }
h1 { margin: 0; font-size: clamp(1.4rem, 5vw, 2.1rem); overflow-wrap: anywhere; }
p { margin: 0; color: #d2c8e3; font-size: .92rem; }
.avatar {
	width: 5rem;
	aspect-ratio: 1;
	position: relative;
	display: grid;
	place-items: center;
	overflow: hidden;
	background: linear-gradient(140deg, #667bd2, #7548ac 58%, #b34e7d);
	border: 1px solid #ffffff65;
	border-radius: 50%;
	box-shadow: 0 10px 40px #7f63ce55;
	font-size: 1.45rem;
	font-weight: 650;
}
.avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
@media (prefers-reduced-motion: reduce) { button, .extension-button { transition: none; } }
`;

export function accountStyles() {
	return new Response(stylesheet, {
		headers: {
			"Content-Type": "text/css; charset=utf-8",
			"Cache-Control": "public, max-age=300",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
