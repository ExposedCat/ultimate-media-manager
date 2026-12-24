import type { CustomContext, CustomContextFields } from "../types/context.ts";

export function createReplyWithTextFunc(
	ctx: CustomContext,
): CustomContextFields["text"] {
	return (resourceKey, templateData, extra) =>
		ctx.reply(ctx.i18n.t(resourceKey, templateData), {
			link_preview_options: { is_disabled: true },
			...extra,
			parse_mode: "HTML",
		});
}
