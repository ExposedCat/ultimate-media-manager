import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { initLocaleEngine } from "../src/config/locale-engine.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import type { StashChats } from "../src/stash/chats.ts";
import { StashShares } from "../src/stash/shares.ts";
import type { Bot } from "../src/types/telegram.ts";

const mongoUrl = Bun.env.STASH_TEST_MONGO;
test.skipIf(!mongoUrl)(
	"Stash resumes its queue in order and credits confirmed deliveries once per account",
	async () => {
		const client = await new MongoClient(String(mongoUrl)).connect();
		const db = client.db(`stash_test_${new ObjectId().toHexString()}`);
		const account = { id: 42, name: "User" };
		const other = { id: 43, name: "Other" };
		const chatId = -101;
		const url = "https://x.com/scout/status/301";
		const input = () => ({
			id: crypto.randomUUID(),
			chatId,
			posts: [{ url, media: [], hasVideo: false }],
		});
		const held = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const deliveries: number[] = [];
		const bot = {
			api: {
				async sendRichMessage(id: number) {
					deliveries.push(id);
					started.resolve();
					await held.promise;
					return {};
				},
			},
		} as unknown as Bot;
		const chats = {
			list: () => [
				{ id: -100, name: "Alpha" },
				{ id: chatId, name: "Second" },
			],
			authorizedChat: (id: number) => ({
				info: { id, type: "supergroup" },
				settings: { chatId: id },
			}),
		} as unknown as StashChats;
		const queue = new StashShares(
			db,
			chats,
			bot,
			initLocaleEngine("src/locales"),
		);
		const jobs = db.collection<{ _id: string }>("stashShares");
		const saved = input();
		const interrupted = input();
		const doc = (request: ReturnType<typeof input>, state: string) => ({
			_id: `${account.id}:${request.id}`,
			account,
			request,
			chatId,
			order: new ObjectId(),
			state,
			posts: [{ url, state }],
		});
		try {
			setCachedMedia(url, {
				kind: "image",
				fileId: "fixture",
				metadata: { text: "Queue test" },
			});
			await jobs.insertMany([
				doc(saved, "queued"),
				doc(interrupted, "sending"),
			]);
			await queue.init();
			await started.promise;
			const next = { ...input(), chatId: -100 };
			const responses = await Promise.all(
				Array.from({ length: 5 }, () => queue.start(account, next)),
			);
			expect(responses.filter((r) => r.status === 202).length).toEqual(1);
			const third = input();
			await queue.start(account, third);
			expect((await queue.queue(account)).active).toEqual(3);
			expect((await queue.queue(account)).issue?.state).toEqual("unknown");
			expect((await queue.queue(other)).issue).toEqual(null);
			expect(await queue.get(other, saved.id)).toEqual(null);
			expect(deliveries).toEqual([chatId]);
			await queue.dismiss(other, interrupted.id);
			assert((await queue.queue(account)).issue);
			await queue.dismiss(account, interrupted.id);
			held.resolve();
			for (let i = 0; i < 200 && (await queue.queue(account)).active > 0; i++)
				await new Promise((resolve) => setTimeout(resolve, 10));
			expect((await queue.queue(account)).active).toEqual(0);
			expect(deliveries).toEqual([chatId, -100, chatId]);
			expect((await queue.start(account, next)).status).toEqual(200);
			expect(await db.collection("stashShareReceipts").countDocuments()).toEqual(3);
			expect((await queue.rankedChats(account, false)).map((chat) => chat.id)).toEqual([chatId, -100]);
			expect((await queue.rankedChats(other, false)).map((chat) => chat.id)).toEqual([-100, chatId]);
		} finally {
			held.resolve();
			deleteCachedMedia(url);
			await db.dropDatabase();
			await client.close();
		}
	},
);
