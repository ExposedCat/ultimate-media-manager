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
			onRouteChange(callback) {
				let lastHref = location.href;
				const check = () => {
					if (location.href === lastHref) return;
					lastHref = location.href;
					callback();
				};
				window.addEventListener("yt-navigate-finish", check);
				window.addEventListener("yt-navigate-start", check);
				window.addEventListener("popstate", check);
				const poll = setInterval(check, 400);
				return () => {
					window.removeEventListener("yt-navigate-finish", check);
					window.removeEventListener("yt-navigate-start", check);
					window.removeEventListener("popstate", check);
					clearInterval(poll);
				};
			},
		});
	},
});
