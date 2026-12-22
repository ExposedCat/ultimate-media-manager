import { X_PAGES } from "../lib/settings";
import { mountStashController } from "../lib/stash-controller";
import { snapshotPost, xPostTargets } from "../lib/x-posts";
import "./stash.css";

export default defineContentScript({
	matches: X_PAGES,
	runAt: "document_idle",
	main(ctx) {
		mountStashController(ctx, {
			site: "x",
			isActivePage: () => true,
			findTargets: xPostTargets,
			snapshot: snapshotPost,
			dirtyCardSelector:
				'article, [data-testid="quoteTweet"], [role="link"]:not(a)',
			observeAttributeFilter: ["href", "data-href", "data-testid"],
		});
	},
});
