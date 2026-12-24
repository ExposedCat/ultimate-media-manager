import { watchRouteChange } from "../lib/runtime";
import { YT_PAGES } from "../lib/settings";
import { mountStashController } from "../lib/stash-controller";
import {
	isYtShortsPage,
	isYtStashPage,
	snapshotYtShort,
	ytShortTargets,
} from "../lib/yt-shorts";
import "./stash.css";

export default defineContentScript({
	matches: YT_PAGES,
	runAt: "document_idle",
	main(ctx) {
		mountStashController(ctx, {
			site: "shorts",
			isActivePage: () => isYtStashPage(),
			isScreenTimeActive: () => isYtShortsPage(),
			findTargets: ytShortTargets,
			snapshot: snapshotYtShort,
			dirtyCardSelector:
				"ytd-reel-video-renderer, reel-item-view-model, ytd-comment-view-model, ytd-comment-renderer",
			observeAttributeFilter: ["is-active", "aria-hidden", "href"],
			onRouteChange: (callback) =>
				watchRouteChange(callback, ["yt-navigate-finish", "yt-navigate-start"]),
		});
	},
});
