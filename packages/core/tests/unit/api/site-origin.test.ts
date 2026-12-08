import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	_resetEnvSiteUrlCache,
	getBrowserOrigin,
	getSiteOrigin,
	resolveSiteOrigin,
	type SiteOriginSources,
} from "../../../src/api/site-origin.js";

const CANONICAL = "https://site.example.com";

interface Configuration {
	name: string;
	env?: Record<string, string>;
	config?: SiteOriginSources["config"];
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

beforeEach(() => applyEnv(undefined));
afterEach(() => applyEnv(undefined));

describe("getSiteOrigin", () => {
	describe.each(configurations)("with $name", (configuration) => {
		it.each(requests)("for a request to $name", ({ request }) => {
			applyEnv(configuration.env);
			const requestUrl = new URL(request.url);

			expect(resolveSiteOrigin({ config: configuration.config, ...configuration.stored })).toBe(
				configuration.known,
			);
			expect(getSiteOrigin(requestUrl, configuration.config, configuration.stored)).toBe(
				configuration.known ?? requestUrl.origin,
			);
		});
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
	])("uses $name", ({ config, expected }) => {
		expect(getBrowserOrigin(new URL("https://other-host.example.net/x"), config)).toBe(expected);
	});
});
