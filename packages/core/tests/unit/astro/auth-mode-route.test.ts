import type { APIContext } from "astro";
import { describe, expect, it } from "vitest";

import { GET as getAuthMode } from "../../../src/astro/routes/api/auth/mode.js";

interface AuthModeResponse {
	data: {
		magicLinkEnabled: boolean;
	};
}

function context(email?: { isAvailable: () => boolean }): APIContext {
	return {
		locals: {
			emdash: email === undefined ? { config: {} } : { config: {}, email },
		},
	} as unknown as APIContext;
}

async function getMagicLinkEnabled(email?: { isAvailable: () => boolean }) {
	const response = await getAuthMode(context(email));
	const body = (await response.json()) as AuthModeResponse;
	return body.data.magicLinkEnabled;
}

describe("auth mode route magic-link capability", () => {
	it("reports false when the email pipeline is absent", async () => {
		expect(await getMagicLinkEnabled()).toBe(false);
	});

	it("reports false when the email pipeline is unavailable", async () => {
		expect(await getMagicLinkEnabled({ isAvailable: () => false })).toBe(false);
	});

	it("reports true when the email pipeline is available", async () => {
		expect(await getMagicLinkEnabled({ isAvailable: () => true })).toBe(true);
	});

	it("reports false when the runtime is missing", async () => {
		const response = await getAuthMode({ locals: {} } as unknown as APIContext);
		const body = (await response.json()) as AuthModeResponse;

		expect(body.data.magicLinkEnabled).toBe(false);
	});
});
