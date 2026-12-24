import type { UserFromGetMe } from "grammy/types";

export const BOT_USER: UserFromGetMe = {
	id: 999,
	is_bot: true,
	first_name: "MediaView",
	username: "MediaViewApp",
	can_join_groups: true,
	can_read_all_group_messages: true,
	supports_inline_queries: false,
	can_connect_to_business: false,
	has_main_web_app: false,
	has_topics_enabled: false,
	allows_users_to_create_topics: false,
	can_manage_bots: false,
	supports_join_request_queries: false,
};
