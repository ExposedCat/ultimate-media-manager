const LEGACY_POST =
	'article[data-testid="tweet"], [data-testid="quoteTweet"], [role="link"]:not(a)';
const LEGACY_CARD = '[data-testid="User-Name"]';
const STATUS_FRAME = '[role="link"][data-href*="/status/"]';

export type XPost = { id: string; url: string };
export type XPostTarget = XPost & {
	element: HTMLElement;
	toolbar?: HTMLElement;
	before?: Element;
	quote: boolean;
};

export function xPost(href: string | null | undefined): XPost | undefined {
	if (!href) return;
	try {
		const url = new URL(href, "https://x.com");
		if (
			url.protocol !== "https:" ||
			!["x.com", "www.x.com", "twitter.com", "mobile.twitter.com"].includes(
				url.host,
			)
		)
			return;
		const match = url.pathname.match(
			/^\/(\w{1,15}|i\/web)\/status\/(\d{1,20})(?:\/(?:photo|video)\/\d+)?\/?$/,
		);
		if (match?.[1] && match[2])
			return {
				id: match[2],
				url: `https://x.com/${match[1]}/status/${match[2]}`,
			};
	} catch {
		return;
	}
}

function owned(element: HTMLElement, selector: string, boundary: string) {
	return [...element.querySelectorAll<HTMLElement>(selector)].find(
		(child) => child.closest(boundary) === element,
	);
}

function permalink(element: HTMLElement, selector: string, boundary: string) {
	for (const link of element.querySelectorAll<HTMLElement>(selector)) {
		if (link.closest(boundary) !== element) continue;
		const post = xPost(link.getAttribute("href"));
		if (post) return post;
	}
}

function authorOf(element: HTMLElement | null | undefined) {
	for (const link of element?.querySelectorAll('a[href^="/"]') ?? []) {
		const path = link.getAttribute("href")?.match(/^\/(\w{1,15})$/);
		if (path?.[1]) return path[1].toLowerCase();
	}
}

function focalPost(element: HTMLElement | null | undefined) {
	const post = xPost(location.href);
	const author = authorOf(element);
	if (post && author === post.url.split("/")[3]?.toLowerCase()) return post;
}

function legacyCard(heading: HTMLElement) {
	const card = heading.parentElement?.closest<HTMLElement>(LEGACY_POST);
	return card?.closest('article[data-testid="tweet"]') ? card : null;
}

function legacyPermalink(element: HTMLElement, heading: HTMLElement) {
	const self = element.matches("article");
	const ownAnchor = [...heading.querySelectorAll('a[href*="/status/"]')].find(
		(link) => link.querySelector("time"),
	);
	return (
		xPost(element.getAttribute("data-href") ?? element.getAttribute("href")) ??
		xPost(ownAnchor?.getAttribute("href")) ??
		permalink(
			element,
			'a[href*="/status/"]:has(time), a[href*="/status/"][href*="/photo/"], a[href*="/status/"][href*="/video/"]',
			LEGACY_POST,
		) ??
		xPost(element.getAttribute("data-ummr-quote-url")) ??
		(self ? focalPost(heading) : undefined)
	);
}

function legacyTargets() {
	const targets: XPostTarget[] = [];
	const parents = new Map<HTMLElement, XPost>();
	for (const heading of document.querySelectorAll<HTMLElement>(LEGACY_CARD)) {
		const element = legacyCard(heading);
		if (!element || parents.has(element)) continue;
		const quote =
			!element.matches("article") ||
			Boolean(element.parentElement?.closest("article"));
		let post = legacyPermalink(element, heading);
		if (!post && quote) {
			const ancestor = element.parentElement?.closest<HTMLElement>(LEGACY_POST);
			const parent = ancestor && parents.get(ancestor);
			if (parent) {
				element.setAttribute("data-ummr-parent-post", parent.id);
				element.dispatchEvent(
					new Event("ummr:resolve-quote", { bubbles: true }),
				);
				element.removeAttribute("data-ummr-parent-post");
				post = xPost(element.getAttribute("data-ummr-quote-url"));
			}
		}
		if (!post) continue;
		parents.set(element, post);
		const more = owned(element, '[data-testid="caret"]', LEGACY_POST);
		targets.push({
			...post,
			element,
			quote,
			toolbar: more?.parentElement ?? undefined,
			before: more,
		});
	}
	return targets;
}

export function xPostTargets(): XPostTarget[] {
	const targets = legacyTargets();
	const legacyElements = new Set(targets.map(({ element }) => element));
	for (const element of document.querySelectorAll<HTMLElement>("article")) {
		if (element.matches('[data-testid="tweet"]') || legacyElements.has(element))
			continue;
		const frame = element.parentElement?.closest(STATUS_FRAME);
		const quote =
			frame?.matches('[data-slot="embedded-tweet-frame"]') ||
			Boolean(element.parentElement?.closest("article"));
		const name = owned(element, ".x-middot-group", "article");
		const avatar = owned(element, "[data-post-avatar]", "article");
		const post =
			xPost(frame?.getAttribute("data-href")) ??
			(quote ? undefined : focalPost(avatar ?? name)) ??
			permalink(
				element,
				'a[aria-hidden="true"][href*="/status/"]',
				`article, ${STATUS_FRAME}`,
			);
		if (!post) continue;
		const more = owned(
			element,
			'button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]',
			"article",
		);
		targets.push({
			...post,
			element,
			quote,
			toolbar: (more ?? name)?.parentElement ?? undefined,
			before: more,
		});
	}
	return targets;
}
