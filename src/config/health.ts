const HEALTH_HOST = "0.0.0.0";
const HEALTH_PORT = 3000;

export type HealthServer = Bun.Server<undefined>;

export function startHealthServer(
	stash?: (request: Request) => Promise<Response>,
): HealthServer {
	const server = Bun.serve({
		hostname: HEALTH_HOST,
		port: HEALTH_PORT,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/health" || (!stash && path === "/")) {
				return new Response("ok", { status: 200 });
			}
			return stash?.(request) ?? new Response("Not found", { status: 404 });
		},
	});
	console.info(`Listening on ${server.url}`);
	return server;
}

export async function stopHealthServer(server: HealthServer) {
	await server.stop();
}
