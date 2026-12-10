import type { AstroIntegration } from "astro";
import { describe, expect, it, vi } from "vitest";

import { emdash } from "../../../../src/astro/integration/index.js";
import { RESOLVED_VIRTUAL_CONFIG_ID } from "../../../../src/astro/integration/virtual-modules.js";

function hook(integration: AstroIntegration, name: "astro:config:setup" | "astro:config:done") {
	const handler = integration.hooks[name];
	if (typeof handler !== "function") throw new Error(`Missing ${name} hook`);
	return handler;
}

async function sessionCookieNameFor(finalSession: unknown) {
	return (await runHooks(finalSession)).virtualConfig.sessionCookieName;
}

async function runHooks(
	finalSession: unknown,
	command: "dev" | "build" = "dev",
	// Later integrations may change session.cookie before config is finalized.
	setupSession: unknown = { cookie: "setup-cookie" },
) {
	const integration = emdash({});
	const root = new URL("file:///tmp/emdash-session-cookie/");
	const logger = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };
	const updateConfig = vi.fn();
	const setupConfig = {
		root,
		srcDir: new URL("src/", root),
		security: {},
		trailingSlash: "ignore",
		integrations: [{ name: "@astrojs/react", hooks: {} }],
		session: setupSession,
	};

	await hook(
		integration,
		"astro:config:setup",
	)({
		command,
		config: setupConfig,
		logger,
		injectRoute: vi.fn(),
		addMiddleware: vi.fn(),
		updateConfig,
	} as never);

	const finalConfig = { ...setupConfig, session: finalSession };
	await hook(integration, "astro:config:done")({ config: finalConfig, logger } as never);

	const plugins = updateConfig.mock.calls.flatMap(([update]) => update?.vite?.plugins ?? []);
	const virtualModules = plugins.find(
		(plugin: { name?: string }) => plugin?.name === "emdash-virtual-modules",
	) as { load: (id: string) => string } | undefined;
	if (!virtualModules) throw new Error("Missing EmDash virtual modules plugin");

	const source = virtualModules.load(RESOLVED_VIRTUAL_CONFIG_ID);
	return {
		virtualConfig: JSON.parse(source.replace(/^export default /, "").replace(/;$/, "")),
		sessionUpdates: updateConfig.mock.calls.flatMap(([update]) =>
			update?.session ? [update.session] : [],
		),
	};
}

describe("session cookie in a production build", () => {
	it("names the default session cookie __Host-astro-session and carries over astro-session", async () => {
		const renamed = { cookie: { name: "__Host-astro-session", secure: true } };
		const { virtualConfig, sessionUpdates } = await runHooks(renamed, "build", {});

		expect(sessionUpdates).toEqual([renamed]);
		expect(virtualConfig.sessionCookieName).toBe("__Host-astro-session");
		expect(virtualConfig.sessionCookieCarryOver).toEqual({ from: "astro-session" });
	});

	it("leaves a cookie name the site chose alone", async () => {
		const own = { cookie: { name: "site-session" } };
		const { virtualConfig, sessionUpdates } = await runHooks(own, "build", own);

		expect(sessionUpdates).toEqual([]);
		expect(virtualConfig.sessionCookieName).toBe("site-session");
		expect(virtualConfig.sessionCookieCarryOver).toBeUndefined();
	});
});

describe("session cookie in the config virtual module", () => {
	it.each([
		["a string cookie name", { cookie: "custom" }, "custom"],
		["an object cookie name", { cookie: { name: "custom" } }, "custom"],
		["the default cookie", undefined, "astro-session"],
		["an object without a name", { cookie: {} }, "astro-session"],
		["disabled sessions", false, "astro-session"],
	])("uses %s from the final Astro config", async (_description, session, expected) => {
		expect(await sessionCookieNameFor(session)).toBe(expected);
	});
});
