export type SourceType =
	| "tiktok"
	| "instagram"
	| "linkedin"
	| "facebook"
	| "youtube"
	| "twitter"
	| "pinterest"
	| "soundcloud"
	| "spotify"
	| "threads"
	| "reddit"
	| "youtubeMusic"
	| "youtubeVideo";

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
