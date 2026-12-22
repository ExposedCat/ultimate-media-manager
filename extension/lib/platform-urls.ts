export type PlatformPost = {
	id: string;
	url: string;
	hasVideo: boolean;
	label: string;
};

const SOUNDCLOUD_RESERVED = new Set([
	"charts",
	"discover",
	"feed",
	"imprint",
	"jobs",
	"likes",
	"messages",
	"notifications",
	"pages",
	"people",
	"popular",
	"pro",
	"search",
	"settings",
	"signin",
	"signup",
	"stations",
	"stream",
	"terms-of-use",
	"upload",
	"you",
]);

const IMGUR_RESERVED = new Set([
	"about",
	"account",
	"blog",
	"download",
	"explore",
	"gallery",
	"help",
	"jobs",
	"login",
	"logout",
	"privacy",
	"register",
	"removalrequest",
	"rules",
	"search",
	"settings",
	"signin",
	"signup",
	"t",
	"tos",
	"upload",
	"user",
]);

export function platformPost(
	href: string | null | undefined,
	baseHref = "https://example.com",
): PlatformPost | undefined {
	if (!href) return undefined;
	let url: URL;
	try {
		url = new URL(href, baseHref);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:") return undefined;
	const host = url.hostname.toLowerCase();
	const path = url.pathname;

	if (host === "instagram.com" || host === "www.instagram.com") {
		const m = path.match(
			/^\/(?:[^/?#]+\/)?(p|reel|reels)\/([A-Za-z0-9_-]+)\/?$/,
		);
		if (m) {
			const kind = m[1] === "p" ? "p" : "reel";
			return {
				id: `ig:${m[2]}`,
				url: `https://www.instagram.com/${kind}/${m[2]}/`,
				hasVideo: false,
				label: kind === "reel" ? "Stash Reel" : "Stash post",
			};
		}
		return undefined;
	}

	if (host === "tiktok.com" || host === "www.tiktok.com" || host === "m.tiktok.com") {
		const m = path.match(/^\/(@[^/?#]+)\/(video|photo)\/(\d+)\/?$/);
		if (m) {
			return {
				id: `tt:${m[3]}`,
				url: `https://www.tiktok.com/${m[1]}/${m[2]}/${m[3]}`,
				hasVideo: false,
				label: "Stash TikTok",
			};
		}
		return undefined;
	}

	if (
		host === "reddit.com" ||
		host === "www.reddit.com" ||
		host === "old.reddit.com" ||
		host === "sh.reddit.com"
	) {
		const m = path.match(/^\/r\/([^/?#]+)\/comments\/([a-z0-9]+)(?:\/[^/?#]+)?\/?$/i);
		if (m) {
			return {
				id: `rd:${m[2]}`,
				url: `https://www.reddit.com/r/${m[1]}/comments/${m[2]}/`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		return undefined;
	}

	if (
		host === "threads.com" ||
		host === "www.threads.com" ||
		host === "threads.net" ||
		host === "www.threads.net"
	) {
		const m = path.match(/^\/(@?[^/?#]+)\/post\/([A-Za-z0-9_-]+)\/?$/);
		const [, rawHandle, postId] = m ?? [];
		if (rawHandle && postId) {
			const handle = rawHandle.startsWith("@") ? rawHandle : `@${rawHandle}`;
			return {
				id: `th:${postId}`,
				url: `https://www.threads.com/${handle}/post/${postId}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		return undefined;
	}

	if (host === "bsky.app") {
		const m = path.match(/^\/profile\/([^/?#]+)\/post\/([A-Za-z0-9]+)\/?$/);
		if (m) {
			return {
				id: `bsky:${m[1]}:${m[2]}`,
				url: `https://bsky.app/profile/${m[1]}/post/${m[2]}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		return undefined;
	}

	if (host === "facebook.com" || host === "www.facebook.com" || host === "m.facebook.com") {
		const reel = path.match(/^\/reel\/(\d+)\/?$/);
		if (reel) {
			return {
				id: `fb:reel:${reel[1]}`,
				url: `https://www.facebook.com/reel/${reel[1]}`,
				hasVideo: false,
				label: "Stash Reel",
			};
		}
		const post = path.match(/^\/([^/?#]+)\/posts\/([^/?#]+)\/?$/);
		if (post) {
			return {
				id: `fb:post:${post[2]}`,
				url: `https://www.facebook.com/${post[1]}/posts/${post[2]}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		const share = path.match(/^\/share\/(?:[a-z]+\/)?([^/?#]+)\/?$/i);
		if (share) {
			return {
				id: `fb:share:${share[1]}`,
				url: `https://www.facebook.com${path}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		if (
			(path === "/permalink.php" || path === "/story.php") &&
			url.searchParams.get("story_fbid")
		) {
			const fbid = url.searchParams.get("story_fbid")!;
			const id = url.searchParams.get("id");
			return {
				id: `fb:story:${fbid}`,
				url: `https://www.facebook.com${path}?story_fbid=${encodeURIComponent(fbid)}${id ? `&id=${encodeURIComponent(id)}` : ""}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		return undefined;
	}

	if (host === "linkedin.com" || host === "www.linkedin.com") {
		const m = path.match(/^\/(?:posts\/([^/?#]+)|feed\/update\/([^/?#]+))\/?$/);
		if (m) {
			const key = m[1] ?? m[2];
			return {
				id: `li:${key}`,
				url: `https://www.linkedin.com${path.replace(/\/$/, "")}`,
				hasVideo: false,
				label: "Stash post",
			};
		}
		return undefined;
	}

	if (host === "pinterest.com" || host === "www.pinterest.com") {
		const m = path.match(/^\/pin\/(\d+)(?:\/.*)?$/);
		if (m) {
			return {
				id: `pin:${m[1]}`,
				url: `https://www.pinterest.com/pin/${m[1]}/`,
				hasVideo: false,
				label: "Stash pin",
			};
		}
		return undefined;
	}

	if (host === "soundcloud.com" || host === "m.soundcloud.com") {
		const m = path.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/?$/);
		const [, user, track] = m ?? [];
		if (
			user &&
			track &&
			!SOUNDCLOUD_RESERVED.has(user.toLowerCase()) &&
			!["sets", "tracks", "albums", "reposts", "likes", "following", "followers"].includes(
				track.toLowerCase(),
			)
		) {
			return {
				id: `sc:${user}/${track}`,
				url: `https://soundcloud.com/${user}/${track}`,
				hasVideo: false,
				label: "Stash track",
			};
		}
		return undefined;
	}

	if (host === "open.spotify.com") {
		const m = path.match(/^\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})\/?$/i);
		if (m) {
			return {
				id: `sp:${m[1]}`,
				url: `https://open.spotify.com/track/${m[1]}`,
				hasVideo: false,
				label: "Stash song",
			};
		}
		return undefined;
	}

	if (host === "clips.twitch.tv") {
		const m = path.match(/^\/([A-Za-z0-9_-]+)\/?$/);
		if (m && m[1] !== "embed") {
			return {
				id: `tw:${m[1]}`,
				url: `https://clips.twitch.tv/${m[1]}`,
				hasVideo: true,
				label: "Stash clip",
			};
		}
		return undefined;
	}
	if (host === "twitch.tv" || host === "www.twitch.tv" || host === "m.twitch.tv") {
		const m = path.match(/^\/([^/?#]+)\/clip\/([A-Za-z0-9_-]+)\/?$/);
		if (m) {
			return {
				id: `tw:${m[2]}`,
				url: `https://www.twitch.tv/${m[1]}/clip/${m[2]}`,
				hasVideo: true,
				label: "Stash clip",
			};
		}
		return undefined;
	}

	if (host === "vimeo.com" || host === "www.vimeo.com") {
		const m = path.match(
			/^\/(?:video\/|channels\/[^/?#]+\/|groups\/[^/?#]+\/videos\/|album\/\d+\/video\/|showcase\/\d+\/video\/|manage\/videos\/)?(\d+)(?:\/([a-f0-9]+))?\/?$/i,
		);
		if (m) {
			const h = m[2] ?? url.searchParams.get("h");
			return {
				id: `vm:${m[1]}`,
				url: `https://vimeo.com/${m[1]}${h ? `/${h}` : ""}`,
				hasVideo: true,
				label: "Stash video",
			};
		}
		return undefined;
	}

	if (host === "coub.com" || host === "www.coub.com") {
		const m = path.match(/^\/(?:view|embed)\/([A-Za-z0-9]+)\/?$/);
		if (m) {
			return {
				id: `cb:${m[1]}`,
				url: `https://coub.com/view/${m[1]}`,
				hasVideo: true,
				label: "Stash Coub",
			};
		}
		return undefined;
	}

	if (host === "streamable.com" || host === "www.streamable.com") {
		const m = path.match(/^\/(?:(?:e|o|s|t)\/)?([A-Za-z0-9]+)\/?$/);
		const id = m?.[1];
		if (
			id &&
			!["videos", "login", "signup", "pricing", "about", "privacy", "terms"].includes(
				id.toLowerCase(),
			)
		) {
			return {
				id: `st:${id}`,
				url: `https://streamable.com/${id}`,
				hasVideo: true,
				label: "Stash video",
			};
		}
		return undefined;
	}

	if (host === "redgifs.com" || host === "www.redgifs.com") {
		const m = path.match(/^\/(?:watch|ifr|i)\/([A-Za-z0-9_-]+)\/?$/);
		if (m) {
			return {
				id: `rg:${m[1]}`,
				url: `https://www.redgifs.com/watch/${m[1]}`,
				hasVideo: true,
				label: "Stash video",
			};
		}
		return undefined;
	}

	if (host === "i.imgur.com") {
		const m = path.match(/^\/([A-Za-z0-9]+)\.(gifv|mp4|webm|gif|png|jpe?g|webp)$/i);
		const [, id, ext] = m ?? [];
		if (id && ext) {
			return {
				id: `im:${id}`,
				url: `https://i.imgur.com/${id}.${ext.toLowerCase()}`,
				hasVideo: false,
				label: "Stash Imgur",
			};
		}
		return undefined;
	}
	if (host === "imgur.com" || host === "www.imgur.com") {
		const album = path.match(/^\/(a|album|gallery)\/([A-Za-z0-9-]+)\/?$/);
		if (album) {
			return {
				id: `im:${album[2]}`,
				url: `https://imgur.com/${album[1]}/${album[2]}`,
				hasVideo: false,
				label: "Stash Imgur",
			};
		}
		const tagged = path.match(/^\/t\/[^/?#]+\/([A-Za-z0-9-]+)\/?$/);
		if (tagged) {
			return {
				id: `im:${tagged[1]}`,
				url: `https://imgur.com/gallery/${tagged[1]}`,
				hasVideo: false,
				label: "Stash Imgur",
			};
		}
		const single = path.match(/^\/([A-Za-z0-9]{5,})\/?$/);
		const singleId = single?.[1];
		if (singleId && !IMGUR_RESERVED.has(singleId.toLowerCase())) {
			return {
				id: `im:${singleId}`,
				url: `https://imgur.com/${singleId}`,
				hasVideo: false,
				label: "Stash Imgur",
			};
		}
		return undefined;
	}

	return undefined;
}
