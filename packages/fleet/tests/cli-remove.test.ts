import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SITE_TOKEN, useCliFleet } from "./helpers/cli-fleet.js";

describe("emdash-fleet remove", { timeout: 30_000 }, () => {
	const fleet = useCliFleet();
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-credentials-"));
		const provisioned = await fleet.run(["provision", "bakery", "--admin", "owner@example.com"]);
		expect(provisioned.code).toBe(3);
		fleet.answer = (request) => {
			if (!request.path.startsWith("/_emdash/api/admin/transfer/exports")) return undefined;
			return request.method === "GET" && request.headers.authorization === `Bearer ${SITE_TOKEN}`
				? Response.json({ data: { items: [] } })
				: Response.json({ error: { code: "INSUFFICIENT_SCOPE", message: "no" } }, { status: 403 });
		};
	});

	afterEach(async () => {
		await rm(configHome, { recursive: true, force: true });
	});

	const remove = (args: string[], env: Record<string, string> = {}) =>
		fleet.run(["remove", "bakery", ...args], { XDG_CONFIG_HOME: configHome, ...env });

	it("stops without --out", async () => {
		const before = fleet.platformText();

		const result = await remove([]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Pass --out <dir> for the export.");
		expect(fleet.platformText()).toBe(before);
	});

	it("stops with exit code 2 and changes nothing without a token for the export", async () => {
		const before = fleet.platformText();

		const missing = await remove(["--out", "exports"], { EMDASH_TOKEN_BAKERY: "" });
		const refused = await remove(["--out", "exports"], { EMDASH_TOKEN_BAKERY: "ec_pat_other" });

		expect(missing.code).toBe(2);
		expect(missing.stderr).toContain("the export needs a token with the transfer:export scope");
		expect(missing.stderr).toContain("Set EMDASH_TOKEN_BAKERY");
		expect(refused.code).toBe(2);
		expect(refused.stderr).toContain("the site refused the token for an export (HTTP 403)");
		expect(refused.stderr).not.toContain("ec_pat_other");
		expect(fleet.platformText()).toBe(before);
		expect(existsSync(join(fleet.dir, "exports"))).toBe(false);
	});

	it("exits with 3 and changes nothing for a site that runs on another database than the one found by name", async () => {
		const platform = fleet.platform();
		const found = platform.databases["emdash-bakery"]!;
		platform.databases["emdash-bakery-old"] = "5f0c1f0e-0000-4000-8000-00000000000a";
		platform.deployments["emdash-bakery"]!.database = platform.databases["emdash-bakery-old"];
		await fleet.writePlatform(platform);
		const before = fleet.platformText();

		const waiting = await remove(["--out", "exports"]);
		const other = await remove(["--out", "exports", "--accept-database", `${found}-other`]);

		for (const result of [waiting, other]) {
			expect(result.code).toBe(3);
			expect(result.stdout).toMatch(/bakery\s+waiting\s+the database found by name, emdash-bakery/);
			expect(result.stdout).toContain(`--accept-database ${found}`);
			expect(result.stdout).not.toContain("Left to do");
		}
		expect(fleet.platformText()).toBe(before);
		expect(existsSync(join(fleet.dir, "exports"))).toBe(false);
	});

	it("leaves the site in service when emdash site export fails", async () => {
		const before = fleet.platformText();

		const result = await remove(["--out", "exports"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"emdash-fleet: bakery: export failed: emdash site export failed: no (INSUFFICIENT_SCOPE)",
		);
		expect(result.stdout).toMatch(
			/bakery\s+failed\s+emdash site export failed: no \(INSUFFICIENT_SCOPE\)/,
		);
		expect(result.stdout).toContain("Run remove bakery again to finish.");
		for (const output of [result.stdout, result.stderr]) expect(output).not.toContain(SITE_TOKEN);
		expect(fleet.platformText()).toBe(before);
		expect(existsSync(join(fleet.dir, "exports", "bakery.emdash"))).toBe(false);
	});
});
