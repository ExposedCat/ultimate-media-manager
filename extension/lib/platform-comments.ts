import type { PlatformPost } from "./platform-urls";
import { platformPost } from "./platform-urls";
import type { StashedComment } from "./protocol";
import type { StashTarget } from "./stash-controller";

export type CommentTarget = StashTarget & {
	hasVideo: boolean;
	label: string;
	comment: StashedComment;
};

export function parseCompactCount(raw: string | null | undefined): number | undefined {
	if (!raw) return undefined;
	const text = raw.replace(/\u00a0/g, " ").trim();
	const m = text.match(/(\d+(?:[.,]\d+)?)\s*([KMBkmb]|тыс|млн)?/);
	if (!m?.[1]) return undefined;
	const suffix = m[2]?.toLowerCase();
	const numStr = suffix ? m[1].replace(",", ".") : m[1].replace(/[.,]/g, "");
	const base = Number.parseFloat(numStr);
	if (!Number.isFinite(base) || base < 0) return undefined;
	const mult =
		suffix === "k" || suffix === "тыс"
			? 1_000
			: suffix === "m" || suffix === "млн"
				? 1_000_000
				: suffix === "b"
					? 1_000_000_000
					: 1;
	const value = Math.round(base * mult);
	return Number.isSafeInteger(value) ? value : undefined;
}

function httpsAvatar(img: HTMLImageElement | null | undefined): string | undefined {
	const src = img?.currentSrc || img?.src || img?.getAttribute("src") || "";
	return src.startsWith("https://") ? src : undefined;
}

function stableHash(value: string): string {
	let h = 2166136261;
	for (let i = 0; i < value.length; i++) {
		h ^= value.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(36);
}

function makeCommentTarget(
	parent: Pick<PlatformPost, "id" | "url">,
	element: HTMLElement,
	comment: StashedComment,
	toolbar: HTMLElement | undefined,
	before: Element | undefined,
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget | undefined {
	const cleanText = comment.text.replace(/\s+\n/g, "\n").trim();
	if (!cleanText) return undefined;
	const key = `${parent.id}#c:${stableHash(`${comment.authorHandle ?? comment.authorName ?? ""}|${cleanText.slice(0, 120)}`)}`;
	const cached = reuse?.get(element);
	if (cached && cached.id === key) return cached;
	return {
		id: key,
		url: parent.url,
		hasVideo: false,
		element,
		toolbar,
		before,
		quote: false,
		label: "Stash comment",
		buttonStyle: "comment",
		comment: {
			...comment,
			text: cleanText.slice(0, 4000),
		},
	};
}

export function findYouTubeCommentTargets(
	parent: Pick<PlatformPost, "id" | "url">,
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	const nodes = document.querySelectorAll<HTMLElement>(
		"ytd-comment-view-model, ytd-comment-renderer",
	);
	for (const el of nodes) {
		if (el.offsetWidth === 0 && el.offsetHeight === 0) continue;
		const textEl = el.querySelector<HTMLElement>("#content-text");
		const text = textEl?.innerText?.trim() ?? textEl?.textContent?.trim() ?? "";
		if (!text) continue;
		const authorLink = el.querySelector<HTMLAnchorElement>("#author-text");
		const rawAuthor = authorLink?.textContent?.trim() ?? "";
		const href = authorLink?.getAttribute("href") ?? "";
		const handleMatch = href.match(/\/@([^/?#]+)/);
		const authorHandle = handleMatch?.[1]
			? decodeURIComponent(handleMatch[1])
			: rawAuthor.startsWith("@")
				? rawAuthor.slice(1)
				: undefined;
		const authorName = rawAuthor.replace(/^@/, "") || authorHandle;
		const authorAvatar = httpsAvatar(
			el.querySelector<HTMLImageElement>("#author-thumbnail img, yt-img-shadow img"),
		);
		const likeCount = parseCompactCount(
			el.querySelector<HTMLElement>("#vote-count-middle")?.textContent,
		);
		const toolbar =
			el.querySelector<HTMLElement>(
				"ytd-comment-engagement-bar #toolbar, #action-buttons #toolbar, #toolbar",
			) ?? undefined;
		const replyBtn = toolbar?.querySelector("#reply-button-end") ?? undefined;
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorName, authorHandle, authorAvatar, likeCount },
			toolbar,
			replyBtn,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

const IG_NON_PROFILE = new Set([
	"p",
	"reel",
	"reels",
	"explore",
	"direct",
	"accounts",
	"stories",
	"tv",
	"legal",
	"about",
]);

function instagramParentFor(el: HTMLElement): PlatformPost | undefined {
	const container = el.closest("article, [role='dialog']");
	if (container) {
		for (const a of container.querySelectorAll<HTMLAnchorElement>(
			'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]',
		)) {
			const parsed = platformPost(a.getAttribute("href"), location.origin);
			if (parsed) return parsed;
		}
	}
	return platformPost(location.href, location.origin);
}

function findInstagramComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	// Instagram comment items render a "Reply" / "Ответить" button inside each comment's action row.
	const replyButtons = document.querySelectorAll<HTMLElement>(
		'button, div[role="button"], span[role="button"]',
	);
	const seenRows = new Set<HTMLElement>();
	for (const btn of replyButtons) {
		const label = btn.textContent?.trim().toLowerCase() ?? "";
		if (label !== "reply" && label !== "ответить") continue;
		const actionRow = btn.parentElement;
		if (!actionRow) continue;
		// Walk up 2..6 levels to find the enclosing comment block that contains a profile link and text.
		let row: HTMLElement | null = actionRow;
		let profileLink: HTMLAnchorElement | null = null;
		for (let depth = 0; depth < 7 && row; depth++) {
			const parentEl: HTMLElement | null = row.parentElement;
			if (!parentEl || parentEl.tagName === "BODY" || parentEl.tagName === "MAIN") break;
			row = parentEl;
			const links = row.querySelectorAll<HTMLAnchorElement>('a[href^="/"]');
			for (const link of links) {
				const m = link.getAttribute("href")?.match(/^\/([A-Za-z0-9._]{1,30})\/?$/);
				if (m?.[1] && !IG_NON_PROFILE.has(m[1].toLowerCase())) {
					profileLink = link;
					break;
				}
			}
			// Stop once we have both the profile link and a sibling/descendant text span (without climbing into the whole list)
			if (profileLink && row.querySelectorAll("button, [role='button']").length <= 10) {
				break;
			}
			if (row.querySelectorAll("button, [role='button']").length > 12) {
				row = null;
				break;
			}
		}
		if (!row || !profileLink || seenRows.has(row)) continue;
		seenRows.add(row);
		const parent = instagramParentFor(row);
		if (!parent) continue;

		const handleMatch = profileLink.getAttribute("href")?.match(/^\/([A-Za-z0-9._]{1,30})\/?$/);
		const authorHandle = handleMatch?.[1];
		if (!authorHandle) continue;

		// Find comment body text: longest span[dir="auto"] inside row that isn't just the username or timestamp/action label.
		let bestText = "";
		for (const span of row.querySelectorAll<HTMLElement>('span[dir="auto"]')) {
			if (span.closest("a") === profileLink) continue;
			if (span.closest("button, [role='button']") === btn) continue;
			if (span.contains(btn)) continue;
			const t = span.innerText?.trim() ?? span.textContent?.trim() ?? "";
			if (
				!t ||
				t === authorHandle ||
				/^(\d+[smhdw]|reply|ответить|see translation|показать перевод|view replies|посмотреть ответы)/i.test(t) ||
				/^\d[\d.,\s]*\s*(likes?|отмет)/i.test(t)
			) {
				continue;
			}
			if (t.length > bestText.length) bestText = t;
		}
		if (!bestText) continue;

		let likeCount: number | undefined;
		for (const b of row.querySelectorAll<HTMLElement>("button, [role='button'], span")) {
			const txt = b.textContent?.trim() ?? "";
			if (/^\d[\d.,KMBkmb\s]*(?:likes?|отмет)/i.test(txt)) {
				likeCount = parseCompactCount(txt);
				break;
			}
		}
		const authorAvatar = httpsAvatar(row.querySelector<HTMLImageElement>("img"));
		const target = makeCommentTarget(
			parent,
			row,
			{
				text: bestText,
				authorHandle,
				authorName: authorHandle,
				authorAvatar,
				likeCount,
			},
			actionRow,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

function findTikTokComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const parent = platformPost(location.href, location.origin);
	if (!parent) return [];
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	const items = document.querySelectorAll<HTMLElement>(
		'[data-e2e="comment-item"], [class*="DivCommentItemContainer"], [class*="DivCommentContentContainer"]',
	);
	for (const el of items) {
		const textEl = el.querySelector<HTMLElement>(
			'[data-e2e="comment-level-1"], [data-e2e="comment-level-2"]',
		);
		const text = textEl?.innerText?.trim() ?? textEl?.textContent?.trim() ?? "";
		if (!text) continue;
		const userLink = el.querySelector<HTMLAnchorElement>(
			'[data-e2e="comment-username-1"] a, [data-e2e="comment-username-2"] a, a[href^="/@"]',
		);
		const handleMatch = userLink?.getAttribute("href")?.match(/^\/@([^/?#]+)/);
		const authorHandle = handleMatch?.[1];
		const authorName =
			el.querySelector<HTMLElement>(
				'[data-e2e="comment-username-1"], [data-e2e="comment-username-2"]',
			)?.textContent?.trim() || authorHandle;
		const authorAvatar = httpsAvatar(el.querySelector<HTMLImageElement>("img"));
		const likeEl = el.querySelector<HTMLElement>('[data-e2e="comment-like-count"]');
		const likeCount = parseCompactCount(likeEl?.textContent);
		const toolbar = likeEl?.parentElement?.parentElement ?? likeEl?.parentElement ?? undefined;
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorName, authorHandle, authorAvatar, likeCount },
			toolbar,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

function findRedditComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const parent = platformPost(location.href, location.origin);
	if (!parent) return [];
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();

	for (const el of document.querySelectorAll<HTMLElement>("shreddit-comment[author]")) {
		const authorHandle = el.getAttribute("author")?.trim();
		if (!authorHandle || authorHandle === "[deleted]") continue;
		const bodyEl = el.querySelector<HTMLElement>('[slot="comment"]');
		if (!bodyEl || bodyEl.closest("shreddit-comment") !== el) continue;
		const text = bodyEl.innerText?.trim() ?? bodyEl.textContent?.trim() ?? "";
		if (!text) continue;
		const scoreAttr = el.getAttribute("score");
		const scoreNum = scoreAttr ? Number(scoreAttr) : Number.NaN;
		const likeCount = Number.isSafeInteger(scoreNum) && scoreNum >= 0 ? scoreNum : undefined;
		const authorAvatar = httpsAvatar(
			el.querySelector<HTMLImageElement>('[slot="commentAvatar"] img, faceplate-img img'),
		);
		const actionRow = el.querySelector<HTMLElement>('shreddit-comment-action-row');
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorHandle, authorAvatar, likeCount },
			actionRow ?? undefined,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}

	// Old Reddit fallback
	if (targets.length === 0) {
		for (const el of document.querySelectorAll<HTMLElement>(".thing.comment")) {
			const entry = el.querySelector<HTMLElement>(":scope > .entry");
			if (!entry) continue;
			const authorHandle = entry.querySelector<HTMLElement>(".author")?.textContent?.trim();
			const text = entry.querySelector<HTMLElement>(".usertext-body .md")?.innerText?.trim() ?? "";
			if (!text || !authorHandle) continue;
			const likeCount = parseCompactCount(
				entry.querySelector<HTMLElement>(".score.unvoted")?.textContent,
			);
			const toolbar = entry.querySelector<HTMLElement>("ul.flat-list.buttons") ?? undefined;
			const target = makeCommentTarget(
				parent,
				entry,
				{ text, authorHandle, likeCount },
				toolbar,
				undefined,
				reuse,
			);
			if (target && !seen.has(target.id)) {
				seen.add(target.id);
				targets.push(target);
			}
		}
	}

	return targets;
}

function findSoundCloudComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const parent = platformPost(location.href, location.origin);
	if (!parent) return [];
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	for (const el of document.querySelectorAll<HTMLElement>(".commentItem")) {
		const text = el.querySelector<HTMLElement>(".commentItem__body")?.innerText?.trim() ?? "";
		if (!text) continue;
		const userLink = el.querySelector<HTMLAnchorElement>(".commentItem__usernameLink");
		const authorName = userLink?.textContent?.trim();
		const authorHandle = userLink?.getAttribute("href")?.replace(/^\/|\/$/g, "") || undefined;
		const toolbar = el.querySelector<HTMLElement>(".commentItem__controls") ?? undefined;
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorName, authorHandle },
			toolbar,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

function findLinkedInComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	for (const el of document.querySelectorAll<HTMLElement>(
		".comments-comment-item, .comments-comment-entity",
	)) {
		const postEl = el.closest<HTMLElement>('.feed-shared-update-v2[data-urn], [data-urn^="urn:li:activity:"]');
		const urn = postEl?.getAttribute("data-urn");
		const parent = urn?.startsWith("urn:li:")
			? platformPost(`https://www.linkedin.com/feed/update/${urn}`)
			: platformPost(location.href, location.origin);
		if (!parent) continue;
		const text =
			el.querySelector<HTMLElement>(
				".comments-comment-item__main-content, .comments-comment-entity__content, .update-components-text",
			)?.innerText?.trim() ?? "";
		if (!text) continue;
		const authorName =
			el.querySelector<HTMLElement>(
				".comments-post-meta__name-text, .comments-comment-meta__description-title",
			)?.textContent?.trim() || undefined;
		const authorAvatar = httpsAvatar(el.querySelector<HTMLImageElement>("img"));
		const toolbar =
			el.querySelector<HTMLElement>(".comments-comment-social-bar__action-group") ??
			undefined;
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorName, authorAvatar },
			toolbar,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

function findFacebookComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const parent = platformPost(location.href, location.origin);
	if (!parent) return [];
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	for (const el of document.querySelectorAll<HTMLElement>('div[role="article"][aria-label]')) {
		const aria = el.getAttribute("aria-label") ?? "";
		if (!/(?:comment|комментари)/i.test(aria)) continue;
		const textEl = el.querySelector<HTMLElement>('div[dir="auto"]');
		const text = textEl?.innerText?.trim() ?? "";
		if (!text) continue;
		const authorLink = el.querySelector<HTMLAnchorElement>('a[role="link"] span');
		const authorName = authorLink?.textContent?.trim() || undefined;
		const authorAvatar = httpsAvatar(el.querySelector<HTMLImageElement>("img"));
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorName, authorAvatar },
			undefined,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

function findImgurComments(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const parent = platformPost(location.href, location.origin);
	if (!parent) return [];
	const targets: CommentTarget[] = [];
	const seen = new Set<string>();
	for (const el of document.querySelectorAll<HTMLElement>('.Comment, [class*="Comment-"]')) {
		const text =
			el.querySelector<HTMLElement>('.Comment-text, [class*="CommentText"]')?.innerText?.trim() ??
			"";
		if (!text) continue;
		const authorHandle =
			el.querySelector<HTMLElement>('a[href*="/user/"]')?.textContent?.trim() || undefined;
		const likeCount = parseCompactCount(
			el.querySelector<HTMLElement>('[class*="points"], [class*="Points"]')?.textContent,
		);
		const target = makeCommentTarget(
			parent,
			el,
			{ text, authorHandle, likeCount },
			undefined,
			undefined,
			reuse,
		);
		if (target && !seen.has(target.id)) {
			seen.add(target.id);
			targets.push(target);
		}
	}
	return targets;
}

export function findPlatformCommentTargets(
	reuse?: ReadonlyMap<HTMLElement, CommentTarget>,
): CommentTarget[] {
	const host = location.hostname.toLowerCase();
	if (host === "instagram.com" || host === "www.instagram.com") {
		return findInstagramComments(reuse);
	}
	if (host === "tiktok.com" || host === "www.tiktok.com" || host === "m.tiktok.com") {
		return findTikTokComments(reuse);
	}
	if (
		host === "reddit.com" ||
		host === "www.reddit.com" ||
		host === "old.reddit.com" ||
		host === "sh.reddit.com"
	) {
		return findRedditComments(reuse);
	}
	if (host === "soundcloud.com" || host === "m.soundcloud.com") {
		return findSoundCloudComments(reuse);
	}
	if (host === "linkedin.com" || host === "www.linkedin.com") {
		return findLinkedInComments(reuse);
	}
	if (host === "facebook.com" || host === "www.facebook.com" || host === "m.facebook.com") {
		return findFacebookComments(reuse);
	}
	if (host === "imgur.com" || host === "www.imgur.com") {
		return findImgurComments(reuse);
	}
	return [];
}
