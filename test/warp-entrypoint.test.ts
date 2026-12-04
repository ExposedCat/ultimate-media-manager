import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function runWarp(options: {
	failures?: number;
	cached?: boolean;
	rotate?: boolean;
	generationFails?: boolean;
}) {
	const root = await mkdtemp(join(tmpdir(), "umm-warp-test-"));
	try {
		await mkdir(`${root}/bin`);
		await mkdir(`${root}/state`);
		await Bun.write(`${root}/failures`, String(options.failures ?? 0));
		await Bun.write(`${root}/events`, "");
		if (options.cached) {
			await Bun.write(`${root}/state/wgcf-account.toml`, "old account");
			await Bun.write(
				`${root}/state/wgcf-profile.conf`,
				"old profile\n\n[Socks5]\nBindAddress = 0.0.0.0:1080\n",
			);
		}
		const scripts = {
			wgcf: `#!/bin/sh
set -eu
echo "$1" >>"$UMM_WARP_TEST_DIR/events"
if [ "$1" = register ]; then
  remaining="$(cat "$UMM_WARP_TEST_DIR/failures")"
  if [ "$remaining" -gt 0 ]; then
    echo "$((remaining - 1))" >"$UMM_WARP_TEST_DIR/failures"
    exit 1
  fi
  echo "new account" >wgcf-account.toml
else
  [ "$UMM_WARP_TEST_GENERATION_FAILS" = 0 ] || exit 1
  echo "new profile" >wgcf-profile.conf
fi
`,
			wireproxy: `#!/bin/sh
echo "proxy $*" >>"$UMM_WARP_TEST_DIR/events"
`,
			sleep: `#!/bin/sh
echo "sleep $1" >>"$UMM_WARP_TEST_DIR/events"
if [ "$UMM_WARP_TEST_ROTATE" = 1 ]; then
  [ ! -e "$UMM_WARP_TEST_DIR/slept" ] || exit 1
  touch "$UMM_WARP_TEST_DIR/slept"
fi
`,
		};
		for (const [name, script] of Object.entries(scripts)) {
			const scriptPath = `${root}/bin/${name}`;
			await Bun.write(scriptPath, script);
			await chmod(scriptPath, 0o755);
		}
		const result = Bun.spawnSync(["sh", "warp/entrypoint.sh"], {
			env: {
				...process.env,
				PATH: `${root}/bin:${Bun.env.PATH ?? ""}`,
				WARP_STATE_DIR: `${root}/state`,
				WARP_ROTATE_MINUTES: options.rotate ? "1" : "0",
				UMM_WARP_TEST_DIR: root,
				UMM_WARP_TEST_ROTATE: options.rotate ? "1" : "0",
				UMM_WARP_TEST_GENERATION_FAILS: options.generationFails ? "1" : "0",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.exitCode).toBe(0);
		return {
			events: (await Bun.file(`${root}/events`).text()).trim().split("\n"),
			profile: await Bun.file(`${root}/state/wgcf-profile.conf`).text(),
			account: await Bun.file(`${root}/state/wgcf-account.toml`).text(),
			stderr: result.stderr.toString(),
		};
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("WARP registration backs off to 60 seconds before starting the proxy", async () => {
	const result = await runWarp({ failures: 5 });
	expect(result.events.filter((event) => event.startsWith("sleep "))).toEqual([
		"sleep 10",
		"sleep 20",
		"sleep 40",
		"sleep 60",
		"sleep 60",
	]);
	expect(result.events.filter((event) => event === "register").length).toBe(6);
	expect(result.events.at(-1)).toBe("proxy --config wgcf-profile.conf");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:1080");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:8080");
});

test("WARP reuses its persisted profile on startup and ensures HTTP proxy is enabled", async () => {
	const result = await runWarp({ cached: true });
	expect(result.events).toEqual(["proxy --config wgcf-profile.conf"]);
	expect(result.profile).toContain("old profile");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:1080");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:8080");
	expect(result.account).toBe("old account");
});

test("WARP replaces the profile and restarts the proxy after successful rotation", async () => {
	const result = await runWarp({ cached: true, rotate: true });
	expect(result.events.filter((event) => event.startsWith("proxy ")).length).toBe(
		2,
	);
	expect(result.account).toBe("new account\n");
	expect(result.profile).toContain("new profile");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:1080");
	expect(result.profile).toContain("BindAddress = 0.0.0.0:8080");
});

for (const failure of ["registration", "generation"]) {
	test(`WARP keeps its current proxy and profile on failed ${failure} during rotation`, async () => {
		const result = await runWarp({
			cached: true,
			rotate: true,
			failures: failure === "registration" ? 1 : 0,
			generationFails: failure === "generation",
		});
		expect(
			result.events.filter((event) => event.startsWith("proxy ")).length,
		).toBe(1);
		expect(result.profile).toContain("old profile");
		expect(result.account).toBe("old account");
		expect(result.stderr).toContain(
			"Rotation failed; keeping the current proxy",
		);
	});
}
