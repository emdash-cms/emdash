import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useCliFleet } from "./helpers/cli-fleet.js";

describe("emdash-fleet status with a provider", { timeout: 30_000 }, () => {
	const fleet = useCliFleet();
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-credentials-"));
		const provisioned = await fleet.run(["provision", "bakery", "--admin", "owner@example.com"]);
		expect(provisioned.code).toBe(3);
		fleet.answer = (request) =>
			request.path === "/_emdash/api/admin/core-update"
				? Response.json({ data: { latest: "1.6.0", updateAvailable: false } })
				: undefined;
	});

	afterEach(async () => {
		await rm(configHome, { recursive: true, force: true });
	});

	const status = (args: string[] = [], env: Record<string, string | undefined> = {}) =>
		fleet.run(["status", ...args], { XDG_CONFIG_HOME: configHome, ...env });

	it("shows the pending migrations and whether a site was removed", async () => {
		const before = fleet.platformText();

		const result = await status(["--site", "bakery"]);

		const [header, bakery] = result.stdout.trimEnd().split("\n");
		expect(header).toMatch(
			/^KEY\s+VERSION\s+LATEST\s+DEPLOYMENT\s+REACHABLE\s+HTTP\s+MIGRATIONS\s+REMOVED\s+NOTE$/,
		);
		expect(bakery).toMatch(/^bakery\s+\S+\s+1\.6\.0\s+\S+\s+yes\s+200\s+none\s+no$/);
		expect(result.code).toBe(0);
		expect(fleet.platformText()).toBe(before);

		const json = JSON.parse((await status(["--site", "bakery", "--json"])).stdout);
		expect(json).toMatchObject({
			provider: "local",
			sites: [{ key: "bakery", pendingMigrations: 0, removed: false }],
		});
	});

	it("exits with code 2 and prints no table when the provider's credential is set but empty", async () => {
		const result = await status(["--site", "bakery"], { LOCAL_PLATFORM_TOKEN: "" });

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("LOCAL_PLATFORM_TOKEN is set but empty");
	});

	it.each([
		["the provider's credential isn't set", { LOCAL_PLATFORM_TOKEN: undefined }, true],
		["the config names no provider", {}, false],
	])("leaves both columns out when %s", async (_name, env, provider) => {
		await fleet.writeConfig({ provider });

		const result = await status(["--site", "bakery"], env);

		expect(result.stdout.split("\n")[0]).toMatch(
			/^KEY\s+VERSION\s+LATEST\s+DEPLOYMENT\s+REACHABLE\s+HTTP\s+NOTE$/,
		);
		expect(result.code).toBe(0);
		expect(
			JSON.parse((await status(["--site", "bakery", "--json"], env)).stdout),
		).not.toHaveProperty("provider");
	});
});
