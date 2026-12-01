import { assert, assertEquals } from "jsr:@std/assert@^1";
import { MongoClient, ObjectId } from "mongodb";
import { initLocaleEngine } from "../src/config/locale-engine.ts";
import {
	deleteCachedMedia,
	setCachedMedia,
} from "../src/services/media-file-cache.ts";
import type { StashChats } from "../src/stash/chats.ts";
import { StashShares } from "../src/stash/shares.ts";
import type { Bot } from "../src/types/telegram.ts";

const mongoUrl = Deno.env.get("STASH_TEST_MONGO");
Deno.test({
	name: "Stash resumes its queue in order and credits confirmed deliveries once per account",
	ignore: !mongoUrl,
	async fn() {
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
			assertEquals(responses.filter((r) => r.status === 202).length, 1);
			const third = input();
			await queue.start(account, third);
			assertEquals((await queue.queue(account)).active, 3);
			assertEquals((await queue.queue(account)).issue?.state, "unknown");
			assertEquals((await queue.queue(other)).issue, null);
			assertEquals(await queue.get(other, saved.id), null);
			assertEquals(deliveries, [chatId]);
			await queue.dismiss(other, interrupted.id);
			assert((await queue.queue(account)).issue);
			await queue.dismiss(account, interrupted.id);
			held.resolve();
			for (let i = 0; i < 200 && (await queue.queue(account)).active > 0; i++)
				await new Promise((resolve) => setTimeout(resolve, 10));
			assertEquals((await queue.queue(account)).active, 0);
			assertEquals(deliveries, [chatId, -100, chatId]);
			assertEquals((await queue.start(account, next)).status, 200);
			assertEquals(
				await db.collection("stashShareReceipts").countDocuments(),
				3,
			);
			assertEquals(
				(await queue.rankedChats(account, false)).map((chat) => chat.id),
				[chatId, -100],
			);
			assertEquals(
				(await queue.rankedChats(other, false)).map((chat) => chat.id),
				[-100, chatId],
			);
		} finally {
			held.resolve();
			deleteCachedMedia(url);
			await db.dropDatabase();
			await client.close();
		}
	},
});
