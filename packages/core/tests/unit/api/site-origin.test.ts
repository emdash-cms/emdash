import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	_forgetSiteUrlSetting,
	_resetEnvSiteUrlCache,
	getBrowserOrigin,
	getSiteOrigin,
	rememberSiteUrlSetting,
	resolveSiteOrigin,
	type SiteOriginSources,
} from "../../../src/api/site-origin.js";
import { runWithContext } from "../../../src/request-context.js";

const CANONICAL = "https://site.example.com";

interface Configuration {
	name: string;
	env?: Record<string, string>;
	config?: SiteOriginSources["config"];
	remembered?: unknown;
	stored?: Omit<SiteOriginSources, "config">;
	/** The known origin; `undefined` means the request origin is used. */
	known: string | undefined;
}

const configurations: Configuration[] = [
	{ name: "config.siteUrl", config: { siteUrl: CANONICAL }, known: CANONICAL },
	{
		name: "EMDASH_SITE_URL",
		env: { EMDASH_SITE_URL: `${CANONICAL}/ignored/path` },
		known: CANONICAL,
	},
	{ name: "SITE_URL", env: { SITE_URL: CANONICAL }, known: CANONICAL },
	{
		name: "EMDASH_SITE_URL over SITE_URL",
		env: { EMDASH_SITE_URL: CANONICAL, SITE_URL: "https://other.example.com" },
		known: CANONICAL,
	},
	{
		name: "config.siteUrl over env and stored values",
		config: { siteUrl: CANONICAL },
		env: { EMDASH_SITE_URL: "https://env.example.com" },
		stored: {
			siteUrlSetting: "https://setting.example.com",
			setupUrl: "https://setup.example.com",
		},
		known: CANONICAL,
	},
	{
		name: "env over stored values",
		env: { EMDASH_SITE_URL: CANONICAL },
		stored: { siteUrlSetting: "https://setting.example.com" },
		known: CANONICAL,
	},
	{
		name: "Site URL setting passed in",
		stored: { siteUrlSetting: `${CANONICAL}/blog` },
		known: CANONICAL,
	},
	{ name: "Site URL setting remembered by the isolate", remembered: CANONICAL, known: CANONICAL },
	{
		name: "Site URL setting passed in over the remembered one",
		remembered: "https://stale.example.com",
		stored: { siteUrlSetting: CANONICAL },
		known: CANONICAL,
	},
	{
		name: "an explicitly empty Site URL setting ignores the remembered one",
		remembered: "https://stale.example.com",
		stored: { siteUrlSetting: undefined },
		known: undefined,
	},
	{
		name: "Site URL setting over the setup origin",
		stored: { siteUrlSetting: CANONICAL, setupUrl: "https://setup.example.com" },
		known: CANONICAL,
	},
	{ name: "setup origin when supplied", stored: { setupUrl: CANONICAL }, known: CANONICAL },
	{
		name: "plain-HTTP Site URL on a loopback host",
		stored: { siteUrlSetting: "http://localhost:4321" },
		known: "http://localhost:4321",
	},
	{
		name: "plain-HTTP Site URL on a public host is ignored",
		stored: { siteUrlSetting: "http://site.example.com", setupUrl: CANONICAL },
		known: CANONICAL,
	},
	{
		name: "unparseable values are ignored",
		stored: { siteUrlSetting: "site.example.com", setupUrl: "nope" },
		known: undefined,
	},
	{ name: "nothing configured or stored", known: undefined },
];

const requests: { name: string; request: Request }[] = [
	{ name: "the canonical host", request: new Request(`${CANONICAL}/_emdash/api/x`) },
	{
		name: "a different Host",
		request: new Request("https://other-host.example.net/_emdash/api/x"),
	},
	{
		name: "an internal proxy address",
		request: new Request("http://127.0.0.1:4321/_emdash/api/x"),
	},
	{
		name: "forwarded headers naming another host",
		request: new Request("https://other-host.example.net/_emdash/api/x", {
			headers: {
				Host: "other-host.example.net",
				"X-Forwarded-Host": "forwarded.example.org",
				"X-Forwarded-Proto": "http",
				Forwarded: "host=forwarded.example.org;proto=http",
			},
		}),
	},
];

function applyEnv(env: Record<string, string> | undefined) {
	delete process.env.EMDASH_SITE_URL;
	delete process.env.SITE_URL;
	for (const [key, value] of Object.entries(env ?? {})) process.env[key] = value;
	_resetEnvSiteUrlCache();
}

beforeEach(() => {
	applyEnv(undefined);
	_forgetSiteUrlSetting();
});

afterEach(() => {
	applyEnv(undefined);
	_forgetSiteUrlSetting();
});

describe("getSiteOrigin", () => {
	describe.each(configurations)("with $name", (configuration) => {
		it.each(requests)("for a request to $name", ({ request }) => {
			applyEnv(configuration.env);
			if ("remembered" in configuration) rememberSiteUrlSetting(configuration.remembered);
			const requestUrl = new URL(request.url);

			expect(resolveSiteOrigin({ config: configuration.config, ...configuration.stored })).toBe(
				configuration.known,
			);
			expect(getSiteOrigin(requestUrl, configuration.config, configuration.stored)).toBe(
				configuration.known ?? requestUrl.origin,
			);
		});
	});

	it("ignores the remembered Site URL for an isolated database", () => {
		rememberSiteUrlSetting(CANONICAL);
		const requestUrl = new URL("https://playground.example.net/");
		const origin = runWithContext({ editMode: false, dbIsIsolated: true }, () =>
			getSiteOrigin(requestUrl),
		);
		expect(origin).toBe("https://playground.example.net");
	});

	it("does not remember a Site URL read from an isolated database", () => {
		runWithContext({ editMode: false, dbIsIsolated: true }, () =>
			rememberSiteUrlSetting("https://playground-setting.example.net"),
		);
		expect(getSiteOrigin(new URL("https://other-host.example.net/"))).toBe(
			"https://other-host.example.net",
		);
	});
});

describe('getSiteOrigin with order: "setting-first"', () => {
	it.each([
		{
			name: "the Site URL beats config.siteUrl",
			config: { siteUrl: "https://cms.example.com" },
			stored: { siteUrlSetting: `${CANONICAL}/blog` },
			expected: CANONICAL,
		},
		{
			name: "the Site URL beats the env vars",
			env: { EMDASH_SITE_URL: "https://cms.example.com" },
			stored: { siteUrlSetting: CANONICAL },
			expected: CANONICAL,
		},
		{
			name: "a plain-HTTP Site URL on a public host is used",
			stored: { siteUrlSetting: "http://site.example.com" },
			expected: "http://site.example.com",
		},
		{
			name: "config.siteUrl without a Site URL",
			config: { siteUrl: CANONICAL },
			stored: { siteUrlSetting: undefined },
			expected: CANONICAL,
		},
		{
			name: "the remembered Site URL",
			remembered: CANONICAL,
			config: { siteUrl: "https://cms.example.com" },
			expected: CANONICAL,
		},
		{
			name: "the request origin when nothing is known",
			expected: "https://other-host.example.net",
		},
	])("uses $name", ({ env, config, stored, remembered, expected }) => {
		applyEnv(env);
		if (remembered) rememberSiteUrlSetting(remembered);
		expect(
			getSiteOrigin(new URL("https://other-host.example.net/x"), config, {
				...stored,
				order: "setting-first",
			}),
		).toBe(expected);
	});
});

describe("getBrowserOrigin", () => {
	it.each([
		{ name: "the configured origin", config: { siteUrl: CANONICAL }, expected: CANONICAL },
		{
			name: "the request origin without one",
			config: undefined,
			expected: "https://other-host.example.net",
		},
		{
			name: "the request origin even when a Site URL is stored",
			config: undefined,
			remembered: CANONICAL,
			expected: "https://other-host.example.net",
		},
	])("uses $name", ({ config, remembered, expected }) => {
		if (remembered) rememberSiteUrlSetting(remembered);
		expect(getBrowserOrigin(new URL("https://other-host.example.net/x"), config)).toBe(expected);
	});
});
