// TODO: Use path aliases
import type { RunnerHandle } from "@grammyjs/runner";
import { createStashHandler } from "../stash/server.ts";
import type { Database } from "../types/database.ts";

import { startBot } from "./bot.ts";
import { connectToDb } from "./database.ts";
import { APP_ENV } from "./env.ts";
import {
	type HealthServer,
	startHealthServer,
	stopHealthServer,
} from "./health.ts";

function setupShutdown(
	runner: RunnerHandle,
	database: Database,
	healthServer: HealthServer,
) {
	let isShuttingDown = false;

	const shutdown = async () => {
		if (isShuttingDown) {
			return;
		}
		isShuttingDown = true;

		try {
			await stopHealthServer(healthServer);
			await runner.stop();
			database.close();
			process.exit(0);
		} catch (error) {
			console.error("Error occurred while stopping the app:", error);
			process.exit(1);
		}
	};

	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
}

export async function startApp() {
	try {
		void APP_ENV;
	} catch (error) {
		console.error("Error occurred while loading environment:", error);
		process.exit(1);
	}

	try {
		const { database } = connectToDb();
		try {
			const { bot, runner, i18n } = await startBot(database);
			const stashHandler = await createStashHandler(database, bot, i18n);
			const healthServer = startHealthServer(stashHandler);
			setupShutdown(runner, database, healthServer);
			runner.task()?.catch((error) => {
				console.error("Error occurred while running the bot:", error);
				process.exit(3);
			});
		} catch (error) {
			console.error("Error occurred while starting the bot:", error);
			process.exit(3);
		}
	} catch (error) {
		console.error("Error occurred while connecting to the database:", error);
		process.exit(2);
	}
}
