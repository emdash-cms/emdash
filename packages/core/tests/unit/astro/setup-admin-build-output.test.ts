import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What `astro build` generates, whatever NODE_ENV the build process had.
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }));

import * as setupAdminVerify from "../../../src/astro/routes/api/setup/admin-verify.js";
import * as setupAdmin from "../../../src/astro/routes/api/setup/admin.js";

const locals = {
	emdash: {
		db: {},
		config: {
			auth: {
				type: "cloudflare-access",
				entrypoint: "@emdash-cms/cloudflare/auth",
				config: { teamDomain: "example.cloudflareaccess.com" },
			},
		},
	},
};

describe("passkey admin setup step in build output under external auth", () => {
	beforeEach(() => {
		// `NODE_ENV=test astro build` leaves import.meta.env.DEV true.
		vi.stubEnv("DEV", true);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		["setup/admin", setupAdmin.POST],
		["setup/admin/verify", setupAdminVerify.POST],
	] as const)("%s answers NOT_SUPPORTED", async (_name, handler) => {
		const response = await handler({ locals, session: {}, cookies: {} } as never);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: "NOT_SUPPORTED" } });
	});
});
