import {
	findPlatformTargets,
	isPlatformPageActive,
	snapshotPlatformPost,
} from "../lib/platform-targets";
import { MEDIA_PAGES } from "../lib/settings";
import { mountStashController } from "../lib/stash-controller";
import "./stash.css";

export default defineContentScript({
	matches: MEDIA_PAGES,
	runAt: "document_idle",
	main(ctx) {
		mountStashController(ctx, {
			isActivePage: isPlatformPageActive,
			findTargets: findPlatformTargets,
			snapshot: snapshotPlatformPost,
			dirtyCardSelector:
				'article, shreddit-post, shreddit-comment, [data-testid^="feedItem"], [data-testid^="postThreadItem"], [data-test-id="pin"], .feed-shared-update-v2, .comments-comment-item, .soundList__item, .commentItem, .coub',
			observeAttributeFilter: ["href", "permalink", "data-urn", "data-permalink"],
			onRouteChange(callback) {
				let lastHref = location.href;
				const check = () => {
					if (location.href === lastHref) return;
					lastHref = location.href;
					callback();
				};
				window.addEventListener("popstate", check);
				const poll = setInterval(check, 400);
				return () => {
					window.removeEventListener("popstate", check);
					clearInterval(poll);
				};
			},
		});
	},
});
