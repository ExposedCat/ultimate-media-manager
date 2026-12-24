export const DEFAULT_ORIGIN = "https://ummr.mercat-pumpkinseed.ts.net";
export const X_PAGES = ["https://x.com/*", "https://www.x.com/*"];
export const YT_PAGES = [
	"https://www.youtube.com/*",
	"https://m.youtube.com/*",
	"https://music.youtube.com/*",
];
export const MEDIA_PAGES = [
	"https://www.instagram.com/*",
	"https://instagram.com/*",
	"https://www.tiktok.com/*",
	"https://m.tiktok.com/*",
	"https://tiktok.com/*",
	"https://www.reddit.com/*",
	"https://old.reddit.com/*",
	"https://sh.reddit.com/*",
	"https://reddit.com/*",
	"https://www.threads.com/*",
	"https://threads.com/*",
	"https://www.threads.net/*",
	"https://threads.net/*",
	"https://bsky.app/*",
	"https://www.facebook.com/*",
	"https://m.facebook.com/*",
	"https://facebook.com/*",
	"https://www.linkedin.com/*",
	"https://linkedin.com/*",
	"https://www.pinterest.com/*",
	"https://pinterest.com/*",
	"https://soundcloud.com/*",
	"https://m.soundcloud.com/*",
	"https://open.spotify.com/*",
	"https://clips.twitch.tv/*",
	"https://www.twitch.tv/*",
	"https://m.twitch.tv/*",
	"https://twitch.tv/*",
	"https://vimeo.com/*",
	"https://www.vimeo.com/*",
	"https://coub.com/*",
	"https://www.coub.com/*",
	"https://streamable.com/*",
	"https://www.streamable.com/*",
	"https://www.redgifs.com/*",
	"https://redgifs.com/*",
	"https://imgur.com/*",
	"https://www.imgur.com/*",
	"https://i.imgur.com/*",
];
const ALL_PAGE_HOSTS = [...X_PAGES, ...YT_PAGES, ...MEDIA_PAGES].map((p) =>
	p.slice("https://".length, -"/*".length).replaceAll(".", "\\."),
);
export const ALLOWED_PAGE_SENDER = new RegExp(
	`^https://(?:${ALL_PAGE_HOSTS.join("|")})/`,
	"i",
);
export const MAX_SELECTION = 20;
