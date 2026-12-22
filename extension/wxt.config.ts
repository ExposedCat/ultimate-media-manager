import process from "node:process";
import { defineConfig } from "wxt";
import { DEFAULT_ORIGIN } from "./lib/settings";

export default defineConfig({
	manifestVersion: 3,
	manifest: () => {
		const url = new URL(process.env.WXT_STASH_ORIGIN || DEFAULT_ORIGIN);
		return {
			name: "Stash",
			description:
				"Share posts, videos, clips, and tracks from 18 platforms to your Telegram chats, with screen time limits.",
			permissions: ["cookies", "storage"],
			host_permissions: [`${url.protocol}//${url.hostname}/*`],
			action: { default_title: "Stash" },
			icons: { 128: "icon.png" },
			browser_specific_settings: {
				gecko: {
					id: "stash@ummr.mercat-pumpkinseed.ts.net",
					strict_min_version: "140.0",
					data_collection_permissions: {
						required: [
							"authenticationInfo",
							"browsingActivity",
							"websiteContent",
						],
					},
				},
			},
		};
	},
});
