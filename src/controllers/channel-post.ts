import { Composer } from "grammy";

import { processChannelPost } from "../services/channel-post.ts";
import type { CustomContext } from "../types/context.ts";

export const channelPostController = new Composer<CustomContext>();

channelPostController.on("channel_post:text", async (ctx) => {
	await processChannelPost(ctx, ctx.channelPost);
});
