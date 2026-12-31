import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adopt } from "../src/adopt.js";
import { resolveFleetConfig } from "../src/config.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { localHarness } from "./helpers/local-platform.js";

describe("adopt on the local test platform", () => {
	const run = useConformancePlatform(localHarness());

	it("doesn't adopt a site whose database holds tables that aren't EmDash's, and sends nothing to it", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const path = join(run.root, "databases", `${run.spec(fleet).names.database}.db`);
		await rm(path);
		const db = new DatabaseSync(path);
		db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY)");
		db.close();
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", {
			env: run.platform.env,
			fetch: async (input, init) => {
				sent.push(input instanceof Request ? input.url : input.toString());
				return run.platform.fetchSite(input, init);
			},
		});

		expect(result.sites[0]?.steps.find((step) => step.name === "marker")).toMatchObject({
			status: "failed",
			detail: expect.stringContaining("holds tables that aren't an EmDash site's"),
		});
		expect(sent).toEqual([]);
	});
});

describe("adopt with headers that emdash login stored for the site", () => {
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-store-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(configHome, { recursive: true, force: true });
	});

	function adoptRepoSite(url: string, sent: (string | null)[], value = "fleet") {
		saveCredentials(url, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { "CF-Access-Client-Id": value },
		});
		const fleet = resolveFleetConfig(
			{ name: "agency", sites: { harbour: { url, layout: "repo" } } },
			join(configHome, "fleet.config.ts"),
		);
		return adopt(fleet, "harbour", {
			env: {},
			fetch: async (_input, init) => {
				sent.push(new Headers(init?.headers).get("cf-access-client-id"));
				return Response.json({ data: { product: "emdash", version: "1.6.0" } });
			},
		});
	}

	it("keeps a stored header's value out of the version and deployment the site answers with", async () => {
		const url = "https://harbour.example.com";
		const secret = "access-client-secret-0123456789abcdef";
		saveCredentials(url, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": secret },
		});
		const fleet = resolveFleetConfig(
			{ name: "agency", sites: { harbour: { url, layout: "repo" } } },
			join(configHome, "fleet.config.ts"),
		);

		const result = await adopt(fleet, "harbour", {
			env: {},
			fetch: async (_input, init) => {
				const echoed = new Headers(init?.headers).get("cf-access-client-secret");
				return Response.json({
					data: { product: "emdash", version: echoed, deploymentId: echoed },
				});
			},
		});

		expect(result.sites[0]?.status).toBe("done");
		expect(JSON.stringify(result)).not.toContain(secret);
	});

	it.each(["https://harbour.example.com", "http://127.0.0.1:4321"])(
		"sends them with the health request to %s",
		async (url) => {
			const sent: (string | null)[] = [];

			const result = await adoptRepoSite(url, sent);

			expect(result.sites[0]?.status).toBe("done");
			expect(sent).toEqual(["fleet"]);
		},
	);

	it("sends nothing when a stored header can't be sent, and says why", async () => {
		const sent: (string | null)[] = [];

		const result = await adoptRepoSite(
			"https://harbour.example.com",
			sent,
			"fleet\r\nX-Injected: 1",
		);

		expect(sent).toEqual([]);
		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "CREDENTIAL_UNSENDABLE",
				message: expect.stringContaining("the stored header CF-Access-Client-Id"),
			},
		});
	});
});
