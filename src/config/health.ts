const HEALTH_HOST = "0.0.0.0";
const HEALTH_PORT = 3000;

export function startHealthServer(
	stash?: (request: Request) => Promise<Response>,
) {
	return Deno.serve(
		{
			hostname: HEALTH_HOST,
			port: HEALTH_PORT,
		},
		(request) => {
			const path = new URL(request.url).pathname;
			if (path === "/health" || (!stash && path === "/")) {
				return new Response("ok", { status: 200 });
			}
			return stash?.(request) ?? new Response("Not found", { status: 404 });
		},
	);
}

export async function stopHealthServer(server: Deno.HttpServer) {
	await server.shutdown();
}
