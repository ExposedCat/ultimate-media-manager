import { MongoClient } from "mongodb";

import type {
	Chat,
	Database,
	DeveloperNoticeCounter,
	DeveloperNoticeRecord,
	UserSettings,
} from "../types/database.ts";
import { APP_ENV } from "./env.ts";

const DEVELOPER_NOTICE_TTL_SECONDS = 90 * 24 * 60 * 60;

export async function connectToDb() {
	const client = new MongoClient(APP_ENV.DB_CONNECTION_STRING);
	await client.connect();
	const mongoDb = client.db();
	const chat = mongoDb.collection<Chat>("chat");
	const userSettings = mongoDb.collection<UserSettings>("userSettings");
	const developerNoticeCounter = mongoDb.collection<DeveloperNoticeCounter>(
		"developerNoticeCounter",
	);
	const developerNotice =
		mongoDb.collection<DeveloperNoticeRecord>("developerNotice");
	await Promise.all([
		developerNoticeCounter.createIndex({ chatId: 1 }, { unique: true }),
		developerNotice.createIndex(
			{ sentAt: 1 },
			{ expireAfterSeconds: DEVELOPER_NOTICE_TTL_SECONDS },
		),
	]);
	const database: Database = {
		chat,
		userSettings,
		developerNoticeCounter,
		developerNotice,
	};
	return { database, client };
}
