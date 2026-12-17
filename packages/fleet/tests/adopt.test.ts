import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adopt } from "../src/adopt.js";
import { resolveFleetConfig } from "../src/config.js";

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

	it.each(["https://harbour.example.com", "http://127.0.0.1:4321"])(
		"sends them with the health request to %s",
		async (url) => {
			const sent: (string | null)[] = [];

			const result = await adoptRepoSite(url, sent);

			expect(result.sites[0]?.status).toBe("done");
			expect(sent).toEqual(["fleet"]);
		},
	);

	it("sends nothing to a site on plain http elsewhere, and says why", async () => {
		const sent: (string | null)[] = [];

		const result = await adoptRepoSite("http://harbour.example.com", sent);

		expect(sent).toEqual([]);
		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "REQUEST_NOT_SENT",
				message: expect.stringContaining("http://harbour.example.com isn't an https address"),
			},
		});
	});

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
