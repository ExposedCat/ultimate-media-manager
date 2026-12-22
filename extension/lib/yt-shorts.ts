import {
	type CommentTarget,
	findYouTubeCommentTargets,
} from "./platform-comments";
import type { StashedComment, StashedPost } from "./protocol";

export type YtShort = { id: string; url: string; kind: "short" | "video" | "music" };
export type YtShortTarget = YtShort & {
	element: HTMLElement;
	toolbar?: HTMLElement;
	before?: Element;
	quote: boolean;
	label: string;
	buttonStyle: "yt-short" | "page-fab" | "comment";
	comment?: StashedComment;
};

const SHORTS_PATH = /^\/shorts\/([A-Za-z0-9_-]{11})(?:\/|$)/;
const YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);
const YT_MUSIC_HOST = "music.youtube.com";

export function ytShort(href: string | null | undefined): YtShort | undefined {
	if (!href) return;
	try {
		const url = new URL(href, "https://www.youtube.com");
		if (url.protocol !== "https:" || !YT_HOSTS.has(url.host)) return;
		const match = url.pathname.match(SHORTS_PATH);
		if (!match?.[1]) return;
		return {
			id: `yt:${match[1]}`,
			url: `https://www.youtube.com/shorts/${match[1]}`,
			kind: "short",
		};
	} catch {
		return;
	}
}

export function ytPost(href: string | null | undefined): YtShort | undefined {
	const short = ytShort(href);
	if (short) return short;
	if (!href) return;
	try {
		const url = new URL(href, "https://www.youtube.com");
		if (url.protocol !== "https:") return;
		const isMusic = url.host === YT_MUSIC_HOST;
		if (!isMusic && !YT_HOSTS.has(url.host)) return;
		if (url.pathname !== "/watch") return;
		const v = url.searchParams.get("v");
		if (!v || !YT_VIDEO_ID.test(v)) return;
		return {
			id: `${isMusic ? "ytm" : "ytv"}:${v}`,
			url: `https://${isMusic ? YT_MUSIC_HOST : "www.youtube.com"}/watch?v=${v}`,
			kind: isMusic ? "music" : "video",
		};
	} catch {
		return;
	}
}

export function isYtShortsPage(href = location.href): boolean {
	return Boolean(ytShort(href));
}

export function isYtStashPage(href = location.href): boolean {
	return Boolean(ytPost(href));
}

function shortIdFromElement(element: HTMLElement): YtShort | undefined {
	for (const link of element.querySelectorAll<HTMLAnchorElement>(
		'a[href*="/shorts/"]',
	)) {
		const parsed = ytShort(link.getAttribute("href"));
		if (parsed) return parsed;
	}
	for (const img of element.querySelectorAll<HTMLImageElement>(
		'img[src*="/vi/"]',
	)) {
		const match = img.src.match(/\/vi\/([A-Za-z0-9_-]{11})\//);
		if (match?.[1]) {
			return {
				id: `yt:${match[1]}`,
				url: `https://www.youtube.com/shorts/${match[1]}`,
				kind: "short",
			};
		}
	}
	return undefined;
}

function findActionBar(
	container: HTMLElement,
): { toolbar: HTMLElement; before?: Element } | undefined {
	const candidates = [
		container.querySelector<HTMLElement>("reel-action-bar-view-model"),
		container.querySelector<HTMLElement>(
			"#actions.ytd-reel-player-overlay-renderer",
		),
		container.querySelector<HTMLElement>("#actions"),
	];
	const bar =
		candidates.find((el) => el && el.childElementCount > 0) ??
		candidates.find(Boolean) ??
		undefined;
	if (!bar) return undefined;
	const share =
		bar.querySelector("#share-button") ??
		bar.querySelector(
			'button-view-model:has(button[aria-label*="Share" i]), yt-button-view-model:has(button[aria-label*="Share" i])',
		);
	let before: Element | undefined = share ?? undefined;
	while (before && before.parentElement !== bar) {
		before = before.parentElement ?? undefined;
	}
	return {
		toolbar: bar,
		before,
	};
}

export function ytShortTargets(
	reuse?: ReadonlyMap<HTMLElement, YtShortTarget>,
): YtShortTarget[] {
	const current = ytPost(location.href);
	if (!current) return [];
	if (current.kind !== "short") {
		const hostEl = document.body;
		const cached = reuse?.get(hostEl);
		const postTarget: YtShortTarget =
			cached && cached.id === current.id
				? cached
				: {
						...current,
						element: hostEl,
						quote: false,
						label: current.kind === "music" ? "Stash song" : "Stash video",
						buttonStyle: "page-fab",
					};
		const comments: YtShortTarget[] =
			current.kind === "video"
				? findYouTubeCommentTargets(
						current,
						reuse as ReadonlyMap<HTMLElement, CommentTarget> | undefined,
					).map((c) => ({ ...c, kind: "video" as const, buttonStyle: "comment" as const }))
				: [];
		return [postTarget, ...comments];
	}

	const targets: YtShortTarget[] = [];
	const seen = new Set<HTMLElement>();

	const renderers = document.querySelectorAll<HTMLElement>(
		"ytd-reel-video-renderer, reel-item-view-model",
	);
	for (const element of renderers) {
		if (seen.has(element)) continue;
		const isActive =
			element.hasAttribute("is-active") ||
			element.getAttribute("aria-hidden") === "false";
		const post = isActive ? current : shortIdFromElement(element);
		if (!post) continue;

		const cached = reuse?.get(element);
		if (cached && cached.id === post.id) {
			seen.add(element);
			targets.push(cached);
			continue;
		}

		const action = findActionBar(element);
		if (!action && !isActive) continue;

		seen.add(element);
		targets.push({
			...post,
			element,
			toolbar: action?.toolbar,
			before: action?.before,
			quote: false,
			label: "Stash Short",
			buttonStyle: "yt-short",
		});
	}

	if (targets.length === 0) {
		const fallback =
			document.querySelector<HTMLElement>(
				"#shorts-player, ytd-shorts, .reel-video-in-sequence",
			) ?? undefined;
		if (fallback) {
			const cached = reuse?.get(fallback);
			if (cached && cached.id === current.id) {
				targets.push(cached);
			} else {
				const action = findActionBar(fallback);
				targets.push({
					...current,
					element: fallback,
					toolbar: action?.toolbar,
					before: action?.before,
					quote: false,
					label: "Stash Short",
					buttonStyle: "yt-short",
				});
			}
		}
	}

	const shortComments: YtShortTarget[] = findYouTubeCommentTargets(
		current,
		reuse as ReadonlyMap<HTMLElement, CommentTarget> | undefined,
	).map((c) => ({ ...c, kind: "short" as const, buttonStyle: "comment" as const }));

	return [...targets, ...shortComments];
}

export function snapshotYtShort(target: YtShortTarget): StashedPost {
	return {
		url: target.url,
		hasVideo: target.kind === "short",
		media: [],
		...(target.comment ? { comments: [target.comment] } : {}),
	};
}
