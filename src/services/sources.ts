export type SourceType =
	| "bluesky"
	| "coub"
	| "facebook"
	| "imgur"
	| "instagram"
	| "linkedin"
	| "pinterest"
	| "reddit"
	| "redgifs"
	| "soundcloud"
	| "spotify"
	| "streamable"
	| "threads"
	| "tiktok"
	| "twitch"
	| "twitter"
	| "vimeo"
	| "youtube"
	| "youtubeMusic"
	| "youtubeVideo";

export type MicroblogSourceType = "twitter" | "threads" | "bluesky";

const COMMENT_SOURCES = new Set<SourceType>([
	"twitter",
	"threads",
	"reddit",
	"bluesky",
	"youtube",
	"youtubeVideo",
	"soundcloud",
	"instagram",
	"tiktok",
	"linkedin",
]);

export function supportsComments(type: SourceType | null | undefined): boolean {
	return Boolean(type && COMMENT_SOURCES.has(type));
}

export function isMicroblogSource(
	type: SourceType | null | undefined,
): type is MicroblogSourceType {
	return type === "twitter" || type === "threads" || type === "bluesky";
}

type MediaSource = {
	type: SourceType;
	match: string | RegExp;
};

const SOURCES: MediaSource[] = [
	{ type: "tiktok", match: /tiktok\.com\/(?!@[^/?#]+\/?(?:[?#]|$))/ },

	{ type: "instagram", match: /instagram\.com\/[^/?#]+\/reel\/[^/?#]+/ },
	{ type: "instagram", match: "instagram.com/reels/" },
	{ type: "instagram", match: "instagram.com/reel/" },
	{ type: "instagram", match: "instagram.com/p/" },
	{ type: "instagram", match: /instagram\.com\/[^/?#]+\/p\/[^/?#]+/ },
	{
		type: "instagram",
		match:
			/(?:^|\/\/)(?:[^/?#]+\.)?instagram\.com\/share\/(?:(?:p|reel|reels|tv)\/[^/?#]+|(?:(?!(?:p|reel|reels|tv)(?:\/|[?#]|$))[^/?#]+))/i,
	},

	{ type: "facebook", match: "fb.watch/" },
	{ type: "facebook", match: /facebook.com\/share\// },
	{
		type: "facebook",
		match: /^https?:\/\/(?:[a-z\d-]+\.)?facebook\.com\/reel\/\d+\/?(?:[?#]|$)/i,
	},
	{
		type: "facebook",
		match: /facebook\.com\/(?:[^/?#]+\/posts\/|permalink\.php|story\.php)/,
	},
	{
		type: "linkedin",
		match: /linkedin\.com\/(?:posts\/|(?:embed\/)?feed\/update\/)/,
	},
	{ type: "linkedin", match: /^https?:\/\/lnkd\.in\/[^?#]+/i },

	{ type: "youtube", match: "youtube.com/shorts/" },
	{ type: "youtubeMusic", match: "music.youtube.com/watch" },
	{
		type: "twitter",
		match:
			/(?:^|\/\/)(?:www\.|mobile\.)?(?:x|twitter)\.com\/.+?\/status(?:es)?\//,
	},
	{
		type: "threads",
		match:
			/(?:^|\/\/)(?:[^/?#]+\.)?threads\.(?:com|net)\/@?[^/?#]+\/post\/[^/?#]+/i,
	},
	{
		type: "threads",
		match: /(?:^|\/\/)(?:[^/?#]+\.)?threads\.(?:com|net)\/t\/[^/?#]+/i,
	},
	{
		type: "threads",
		match:
			/(?:^|\/\/)(?:[^/?#]+\.)?threads\.(?:com|net)\/share\/(?:p\/[^/?#]+|(?:(?!p(?:\/|[?#]|$))[^/?#]+))/i,
	},

	{ type: "pinterest", match: "pinterest.com/pin/" },

	{ type: "reddit", match: /reddit.com\/r\/.+?\// },

	{ type: "soundcloud", match: /soundcloud\.com\/.+?/ },
	{
		type: "spotify",
		match:
			/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/[A-Za-z0-9]{22}\/?(?:[?#]|$)/i,
	},
	{
		type: "bluesky",
		match:
			/^https?:\/\/(?:[a-z\d-]+\.)?bsky\.app\/profile\/[^/?#]+\/post\/[A-Za-z0-9]+\/?(?:[?#]|$)/i,
	},
	{
		type: "twitch",
		match: /^https?:\/\/clips\.twitch\.tv\/[A-Za-z0-9_-]+\/?(?:[?#]|$)/i,
	},
	{
		type: "twitch",
		match:
			/^https?:\/\/(?:(?:www|m)\.)?twitch\.tv\/[^/?#]+\/clip\/[A-Za-z0-9_-]+\/?(?:[?#]|$)/i,
	},
	{
		type: "coub",
		match:
			/^https?:\/\/(?:(?:www|m)\.)?coub\.com\/(?:view|embed)\/[A-Za-z0-9]+\/?(?:[?#]|$)/i,
	},
	{
		type: "vimeo",
		match:
			/^https?:\/\/(?:(?:www|m|player)\.)?vimeo\.com\/(?:video\/|channels\/[^/?#]+\/|groups\/[^/?#]+\/videos\/|album\/\d+\/video\/|showcase\/\d+\/video\/|manage\/videos\/)?\d+(?:\/[a-f0-9]+)?\/?(?:[?#]|$)/i,
	},
	{
		type: "streamable",
		match:
			/^https?:\/\/(?:(?:www|m)\.)?streamable\.com\/(?:(?:e|o|s|t)\/)?[A-Za-z0-9]+\/?(?:[?#]|$)/i,
	},
	{
		type: "redgifs",
		match:
			/^https?:\/\/(?:(?:www|m|v3)\.)?redgifs\.com\/(?:watch|ifr|i)\/[A-Za-z0-9_-]+\/?(?:[?#]|$)/i,
	},
	{
		type: "imgur",
		match:
			/^https?:\/\/(?:(?:www|m)\.)?imgur\.com\/(?:(?:a|album|gallery)\/[A-Za-z0-9-]+|t\/[^/?#]+\/[A-Za-z0-9-]+|(?!about|account|blog|download|explore|gallery|help|jobs|login|logout|privacy|register|removalrequest|rules|search|settings|signin|signup|t|tos|upload|user)[A-Za-z0-9]{5,})\/?(?:[?#]|$)/i,
	},
	{
		type: "imgur",
		match:
			/^https?:\/\/i\.imgur\.com\/[A-Za-z0-9]+\.(?:gifv|mp4|webm|gif|png|jpe?g|webp)(?:[?#]|$)/i,
	},
];

const DOWNLOAD_COMMAND_SOURCES: MediaSource[] = [
	...SOURCES,
	{ type: "youtubeVideo", match: "youtu.be/" },
	{ type: "youtubeVideo", match: "youtube.com/watch" },
	{ type: "youtubeVideo", match: "youtube.com/live/" },
	{ type: "youtubeVideo", match: "youtube.com/v/" },
	{ type: "youtubeVideo", match: "youtube.com/embed/" },
];

const PROXIES: Record<string, [string, string]> = {
	instagram: ["instagram.com", "ssinstagram.com"],
	twitter: ["x.com", "fixupx.com"],
};

function matchesSource(input: string, match: string | RegExp) {
	return typeof match === "string" ? input.includes(match) : match.test(input);
}

export type MatchInputResult =
	| {
			type: MediaSource["type"];
			fallbackUrl?: string;
			match: string | RegExp;
	  }
	| {
			type: null;
			fallbackUrl: null;
			match: null;
	  };

export function normalizeInputUrl(input: string) {
	const url = input.trim();
	if (/^[a-z][a-z\d+.-]*:/i.test(url)) return url;
	return url.startsWith("//") ? `https:${url}` : `https://${url}`;
}

function matchWithSources(
	input: string,
	sources: MediaSource[],
): MatchInputResult {
	const url = normalizeInputUrl(input);
	for (const { type, match } of sources) {
		if (matchesSource(url, match)) {
			const fallbackUrl = PROXIES[type] ? url.replace(...PROXIES[type]) : url;

			return { type, fallbackUrl, match };
		}
	}
	return { type: null, fallbackUrl: null, match: null };
}

export type InputMatcher = (input: string) => MatchInputResult;

export function matchInput(input: string) {
	return matchWithSources(input, SOURCES);
}

export function matchDownloadCommandInput(input: string) {
	return matchWithSources(input, DOWNLOAD_COMMAND_SOURCES);
}
