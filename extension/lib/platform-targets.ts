import { type CommentTarget, findPlatformCommentTargets } from "./platform-comments";
import { type PlatformPost, platformPost } from "./platform-urls";
import type { StashedComment, StashedPost } from "./protocol";
import type { StashTarget } from "./stash-controller";

export type PlatformTarget = StashTarget & {
	hasVideo: boolean;
	comment?: StashedComment;
};

function firstPostIn(
	container: ParentNode,
	linkSelector: string,
): PlatformPost | undefined {
	for (const link of container.querySelectorAll<HTMLAnchorElement>(linkSelector)) {
		const parsed = platformPost(link.getAttribute("href"), location.origin);
		if (parsed) return parsed;
	}
	return undefined;
}

function findFeedTargets(
	cardSelector: string,
	extract: (el: HTMLElement) => PlatformPost | undefined,
	findToolbar?: (el: HTMLElement) => { toolbar: HTMLElement; before?: Element } | undefined,
	reuse?: ReadonlyMap<HTMLElement, PlatformTarget>,
): PlatformTarget[] {
	const targets: PlatformTarget[] = [];
	const seenIds = new Set<string>();
	for (const element of document.querySelectorAll<HTMLElement>(cardSelector)) {
		if (element.offsetWidth < 120 || element.offsetHeight < 80) continue;
		const post = extract(element);
		if (!post || seenIds.has(post.id)) continue;
		seenIds.add(post.id);

		const cached = reuse?.get(element);
		if (cached && cached.id === post.id) {
			targets.push(cached);
			continue;
		}
		const bar = findToolbar?.(element);
		targets.push({
			id: post.id,
			url: post.url,
			hasVideo: post.hasVideo,
			element,
			toolbar: bar?.toolbar,
			before: bar?.before,
			quote: false,
			label: post.label,
			buttonStyle: bar ? "x" : "floating",
		});
	}
	const commentTargets = findPlatformCommentTargets(
		reuse as ReadonlyMap<HTMLElement, CommentTarget> | undefined,
	);
	return [...targets, ...commentTargets];
}

export function findPlatformTargets(
	reuse?: ReadonlyMap<HTMLElement, PlatformTarget>,
): PlatformTarget[] {
	const host = location.hostname.toLowerCase();
	let targets: PlatformTarget[] = [];

	if (host === "bsky.app") {
		targets = findFeedTargets(
			'[data-testid^="feedItem"], [data-testid^="postThreadItem"]',
			(el) => firstPostIn(el, 'a[href*="/post/"]'),
			(el) => {
				const bookmark = el.querySelector<HTMLElement>(
					'button[data-testid="postBookmarkBtn"], button[aria-label*="bookmark" i]',
				);
				const toolbar = bookmark?.parentElement?.parentElement ?? bookmark?.parentElement ?? undefined;
				if (!toolbar) return undefined;
				let before: Element | undefined = bookmark ?? undefined;
				while (before && before.parentElement !== toolbar) {
					before = before.parentElement ?? undefined;
				}
				return { toolbar, before };
			},
			reuse,
		);
	} else if (host === "instagram.com" || host === "www.instagram.com") {
		targets = findFeedTargets(
			"article",
			(el) => firstPostIn(el, 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]') ?? platformPost(location.href, location.origin),
			undefined,
			reuse,
		);
	} else if (host === "reddit.com" || host === "www.reddit.com" || host === "old.reddit.com" || host === "sh.reddit.com") {
		targets = findFeedTargets(
			"shreddit-post, .thing.link[data-permalink]",
			(el) => {
				const attr = el.getAttribute("permalink") ?? el.getAttribute("data-permalink");
				if (attr) return platformPost(attr, "https://www.reddit.com");
				return firstPostIn(el, 'a[href*="/comments/"]');
			},
			undefined,
			reuse,
		);
	} else if (host === "threads.com" || host === "www.threads.com" || host === "threads.net" || host === "www.threads.net") {
		targets = findFeedTargets(
			'[data-pressable-container="true"], article',
			(el) => firstPostIn(el, 'a[href*="/post/"]'),
			undefined,
			reuse,
		);
	} else if (host === "tiktok.com" || host === "www.tiktok.com" || host === "m.tiktok.com") {
		targets = findFeedTargets(
			'[data-e2e="recommend-list-item-container"], article',
			(el) => firstPostIn(el, 'a[href*="/video/"], a[href*="/photo/"]'),
			undefined,
			reuse,
		);
	} else if (host === "linkedin.com" || host === "www.linkedin.com") {
		targets = findFeedTargets(
			'.feed-shared-update-v2[data-urn], [data-urn^="urn:li:activity:"]',
			(el) => {
				const urn = el.getAttribute("data-urn");
				if (urn?.startsWith("urn:li:")) {
					return platformPost(`https://www.linkedin.com/feed/update/${urn}`);
				}
				return firstPostIn(el, 'a[href*="/posts/"], a[href*="/feed/update/"]');
			},
			undefined,
			reuse,
		);
	} else if (host === "pinterest.com" || host === "www.pinterest.com") {
		targets = findFeedTargets(
			'[data-test-id="pin"]',
			(el) => firstPostIn(el, 'a[href*="/pin/"]'),
			undefined,
			reuse,
		);
	} else if (host === "soundcloud.com" || host === "m.soundcloud.com") {
		targets = findFeedTargets(
			".soundList__item, .sound",
			(el) => firstPostIn(el, "a.soundTitle__title, a[href]"),
			undefined,
			reuse,
		);
	} else if (host === "coub.com" || host === "www.coub.com") {
		targets = findFeedTargets(
			".coub, [data-permalink]",
			(el) => {
				const perm = el.getAttribute("data-permalink");
				if (perm) return platformPost(`https://coub.com/view/${perm}`);
				return firstPostIn(el, 'a[href*="/view/"]');
			},
			undefined,
			reuse,
		);
	} else if (host === "redgifs.com" || host === "www.redgifs.com") {
		targets = findFeedTargets(
			".GifPreview, article, [data-feed-item-id]",
			(el) => firstPostIn(el, 'a[href*="/watch/"]'),
			undefined,
			reuse,
		);
	}

	const current = platformPost(location.href, location.origin);
	if (current && !targets.some((t) => t.id === current.id)) {
		const hostEl = document.body;
		const cached = reuse?.get(hostEl);
		if (cached && cached.id === current.id) {
			targets.push(cached);
		} else {
			targets.push({
				id: current.id,
				url: current.url,
				hasVideo: current.hasVideo,
				element: hostEl,
				quote: false,
				label: current.label,
				buttonStyle: "page-fab",
			});
		}
	}

	const commentTargets = findPlatformCommentTargets(
		reuse as ReadonlyMap<HTMLElement, CommentTarget> | undefined,
	);
	return [...targets, ...commentTargets];
}

export function isPlatformPageActive(): boolean {
	if (platformPost(location.href, location.origin)) return true;
	const host = location.hostname.toLowerCase();
	return (
		host === "bsky.app" ||
		host === "instagram.com" ||
		host === "www.instagram.com" ||
		host === "reddit.com" ||
		host === "www.reddit.com" ||
		host === "old.reddit.com" ||
		host === "sh.reddit.com" ||
		host === "threads.com" ||
		host === "www.threads.com" ||
		host === "threads.net" ||
		host === "www.threads.net" ||
		host === "tiktok.com" ||
		host === "www.tiktok.com" ||
		host === "m.tiktok.com" ||
		host === "linkedin.com" ||
		host === "www.linkedin.com" ||
		host === "pinterest.com" ||
		host === "www.pinterest.com" ||
		host === "soundcloud.com" ||
		host === "m.soundcloud.com" ||
		host === "coub.com" ||
		host === "www.coub.com" ||
		host === "redgifs.com" ||
		host === "www.redgifs.com"
	);
}

export function snapshotPlatformPost(target: PlatformTarget): StashedPost {
	return {
		url: target.url,
		hasVideo: target.hasVideo,
		media: [],
		...(target.comment ? { comments: [target.comment] } : {}),
	};
}
