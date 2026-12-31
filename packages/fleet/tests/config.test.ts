import { afterEach, describe, expect, it, vi } from "vitest";

import { FleetConfigError, resolveFleetConfig } from "../src/config.js";
import { localProvider, localRepositoryHost } from "../src/conformance/index.js";
import { FleetUsageError } from "../src/errors.js";
import { git } from "../src/hosts/git.js";
import { childEnvironment, otherStorageName, requireProvider, siteSpec } from "../src/provider.js";

const PATH = "/fleet/fleet.config.ts";

function configError(value: unknown): FleetConfigError {
	try {
		resolveFleetConfig(value, PATH);
	} catch (error) {
		if (error instanceof FleetConfigError) return error;
		throw error;
	}
	throw new Error("expected the config to be rejected");
}

describe("resolveFleetConfig", () => {
	it("keeps the sites in the order the config lists them", () => {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					mill: { url: "https://mill.example.com" },
					bakery: { url: "https://bakery.example.com" },
					harbour: { url: "https://harbour.example.com" },
				},
			},
			PATH,
		);

		expect(fleet.sites.map((site) => site.key)).toEqual(["mill", "bakery", "harbour"]);
	});

	it("applies defaults to sites that don't set the field themselves", () => {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", groups: ["clients"] },
				sites: {
					bakery: { url: "https://bakery.example.com" },
					harbour: { url: "https://harbour.example.com", layout: "repo", groups: ["priority"] },
					lantern: { url: "https://lantern.example.com", groups: [] },
				},
			},
			PATH,
		);

		expect(fleet.sites.map(({ key, layout, groups }) => ({ key, layout, groups }))).toEqual([
			{ key: "bakery", layout: "shared", groups: ["clients"] },
			{ key: "harbour", layout: "repo", groups: ["priority"] },
			{ key: "lantern", layout: "shared", groups: [] },
		]);
	});

	it("applies the default project and shared bindings, which an entry replaces", () => {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", project: "./site", sharedBindings: ["CACHE"] },
				sites: {
					bakery: { url: "https://bakery.example.com" },
					harbour: {
						url: "https://harbour.example.com",
						project: "./harbour",
						sharedBindings: [],
					},
				},
			},
			PATH,
		);

		expect(
			fleet.sites.map(({ key, project, sharedBindings }) => ({ key, project, sharedBindings })),
		).toEqual([
			{ key: "bakery", project: "./site", sharedBindings: ["CACHE"] },
			{ key: "harbour", project: "./harbour", sharedBindings: [] },
		]);
	});

	it("leaves a repo site without the default project, which names the shared project", () => {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", project: "./site", ref: "release" },
				sites: {
					bakery: { url: "https://bakery.example.com" },
					harbour: { url: "https://harbour.example.com", layout: "repo" },
					lantern: { url: "https://lantern.example.com", layout: "repo", project: "apps/web" },
				},
			},
			PATH,
		);

		expect(fleet.sites.map(({ key, project, ref }) => ({ key, project, ref }))).toEqual([
			{ key: "bakery", project: "./site", ref: "release" },
			{ key: "harbour", project: undefined, ref: "release" },
			{ key: "lantern", project: "apps/web", ref: "release" },
		]);
	});

	it("loads a config without a provider, and one with a provider", () => {
		const sites = { bakery: { url: "https://bakery.example.com", layout: "shared" } };
		const provider = localProvider({ root: "/fleet/platform" });

		expect(resolveFleetConfig({ name: "agency", sites }, PATH).provider).toBeUndefined();
		expect(resolveFleetConfig({ name: "agency", provider, sites }, PATH).provider).toBe(provider);
	});

	it("derives each resource name from the site key and the name prefix", () => {
		const config = {
			name: "agency",
			defaults: { layout: "shared" },
			sites: {
				bakery: { url: "https://www.bakery.example.com" },
				harbour: {
					url: "https://harbour.example.com",
					resources: {
						worker: "harbour-site",
						database: "harbour-db",
						otherStorage: { CACHE: "harbour-cache" },
					},
				},
			},
		};
		const fleet = resolveFleetConfig(config, PATH);
		const prefixed = resolveFleetConfig({ ...config, namePrefix: "north" }, PATH);

		expect(siteSpec(fleet, fleet.sites[0]!).names).toEqual({
			deployment: "emdash-bakery",
			database: "emdash-bakery",
			mediaStorage: "emdash-bakery-media",
			sessionStore: "emdash-bakery-session",
			schedule: "emdash-bakery",
			domain: "www.bakery.example.com",
		});
		expect(otherStorageName(siteSpec(fleet, fleet.sites[0]!), "PAGE_CACHE")).toBe(
			"emdash-bakery-page-cache",
		);
		expect(siteSpec(prefixed, prefixed.sites[0]!).names).toMatchObject({
			deployment: "north-bakery",
			mediaStorage: "north-bakery-media",
		});
		expect(otherStorageName(siteSpec(prefixed, prefixed.sites[0]!), "CACHE")).toBe(
			"north-bakery-cache",
		);

		const harbour = siteSpec(prefixed, prefixed.sites[1]!);
		expect(harbour.names).toMatchObject({
			deployment: "harbour-site",
			schedule: "harbour-site",
			database: "harbour-db",
			mediaStorage: "north-harbour-media",
		});
		expect(otherStorageName(harbour, "CACHE")).toBe("harbour-cache");
		expect(otherStorageName(harbour, "QUEUE")).toBe("north-harbour-queue");
	});

	it("refuses a derived storage name that is too long, and takes a named one", () => {
		const key = `site-${"x".repeat(35)}`;
		const sites = (entry: object) => ({ [key]: { url: "https://long.example.com", ...entry } });
		const config = { name: "agency", namePrefix: "north-agency", defaults: { layout: "shared" } };
		const derived = resolveFleetConfig({ ...config, sites: sites({}) }, PATH);
		const named = resolveFleetConfig(
			{ ...config, sites: sites({ resources: { otherStorage: { PAGE_CACHE: "long-cache" } } }) },
			PATH,
		);

		expect(() => otherStorageName(siteSpec(derived, derived.sites[0]!), "PAGE_CACHE")).toThrow(
			expect.objectContaining({
				code: "NAME_TOO_LONG",
				message: expect.stringContaining("resources.otherStorage"),
			}),
		);
		expect(otherStorageName(siteSpec(derived, derived.sites[0]!), "KV")).toHaveLength(56);
		expect(otherStorageName(siteSpec(named, named.sites[0]!), "PAGE_CACHE")).toBe("long-cache");
	});

	it.each([
		{ case: "the name of its own storage", bakery: {}, two: {}, binding: "TWO_CACHE" },
		{
			case: "its base name, beside a database of its own name",
			bakery: {},
			two: { resources: { database: "legacy-two" } },
			binding: "TWO",
		},
	])(
		"refuses a storage name that a site with a longer key derives: $case",
		({ bakery: bakeryEntry, two: twoEntry, binding }) => {
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					defaults: { layout: "shared" },
					sites: {
						bakery: { url: "https://bakery.example.com", ...bakeryEntry },
						"bakery-two": { url: "https://two.example.com", ...twoEntry },
					},
				},
				PATH,
			);
			const [bakery, two] = fleet.sites.map((site) => siteSpec(fleet, site));

			expect(() => otherStorageName(bakery!, binding)).toThrow(
				expect.objectContaining({
					code: "NAME_CONFLICT",
					message: expect.stringContaining('the site "bakery-two"'),
				}),
			);
			expect(otherStorageName(bakery!, "CACHE")).toBe("emdash-bakery-cache");
			expect(otherStorageName(two!, "CACHE")).toBe("emdash-bakery-two-cache");
		},
	);

	it("refuses a derived storage name that is the site's own media storage or session store", () => {
		const own = (resources: object) => {
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					defaults: { layout: "shared" },
					sites: { bakery: { url: "https://bakery.example.com", resources } },
				},
				PATH,
			);
			return siteSpec(fleet, fleet.sites[0]!);
		};

		for (const binding of ["MEDIA", "SESSION"]) {
			expect(() => otherStorageName(own({}), binding)).toThrow(
				expect.objectContaining({
					code: "NAME_CONFLICT",
					message: expect.stringContaining(
						"the site's own database, media storage or session store",
					),
				}),
			);
		}
		expect(otherStorageName(own({ mediaStorage: "bakery-uploads" }), "MEDIA")).toBe(
			"emdash-bakery-media",
		);
		const named = { otherStorage: { MEDIA: "emdash-bakery-media" } };
		expect(otherStorageName(own(named), "MEDIA")).toBe("emdash-bakery-media");
	});

	it("refuses a derived storage name that another site's entry gives, unless that site shares the binding", () => {
		const fleet = (sites: Record<string, object>) => {
			const loaded = resolveFleetConfig(
				{
					name: "agency",
					defaults: { layout: "shared" },
					sites: Object.fromEntries(
						Object.entries(sites).map(([key, entry]) => [
							key,
							{ url: `https://${key}.example.com`, ...entry },
						]),
					),
				},
				PATH,
			);
			return loaded.sites.map((site) => siteSpec(loaded, site));
		};
		const conflict = (owner: string) =>
			expect.objectContaining({
				code: "NAME_CONFLICT",
				message: expect.stringContaining(`belongs to the site "${owner}"`),
			});

		const [bakery, corner] = fleet({
			bakery: { resources: { otherStorage: { CACHE: "emdash-corner-cache" } } },
			corner: {},
		});
		expect(otherStorageName(bakery!, "CACHE")).toBe("emdash-corner-cache");
		expect(() => otherStorageName(corner!, "CACHE")).toThrow(conflict("bakery"));

		const [longer, two] = fleet({
			bakery: { resources: { otherStorage: { PAGE_CACHE: "emdash-bakery-two-cache" } } },
			"bakery-two": {},
		});
		expect(() => otherStorageName(longer!, "PAGE_CACHE")).toThrow(
			expect.objectContaining({ code: "NAME_CONFLICT" }),
		);
		expect(() => otherStorageName(two!, "CACHE")).toThrow(conflict("bakery"));

		const [, sharing] = fleet({
			bakery: {
				sharedBindings: ["CACHE"],
				resources: { otherStorage: { CACHE: "emdash-corner-cache" } },
			},
			corner: {},
		});
		expect(otherStorageName(sharing!, "CACHE")).toBe("emdash-corner-cache");
	});

	it("lets two entries name the same other storage", () => {
		const loaded = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: {
						url: "https://bakery.example.com",
						resources: { otherStorage: { CACHE: "legacy-cache" } },
					},
					corner: {
						url: "https://corner.example.com",
						resources: { otherStorage: { PAGE_CACHE: "legacy-cache" } },
					},
				},
			},
			PATH,
		);
		const [bakery, corner] = loaded.sites.map((site) => siteSpec(loaded, site));

		expect(otherStorageName(bakery!, "CACHE")).toBe("legacy-cache");
		expect(otherStorageName(corner!, "PAGE_CACHE")).toBe("legacy-cache");
	});

	it("loads a config that sets fields later commands read", () => {
		const config = {
			name: "agency",
			namePrefix: "client",
			defaults: { layout: "shared", project: "./site", sharedBindings: ["CACHE"] },
			sites: {
				harbour: {
					layout: "repo",
					url: "https://harbour.example.com",
					repository: "https://github.com/example-agency/harbour-site",
					tokenEnv: "EMDASH_TOKEN_HARBOUR",
					encryptionKeyEnv: "EMDASH_KEY_HARBOUR",
					ref: "main",
					template: "github:emdash-cms/templates/starter-cloudflare",
					resources: { database: "harbour-db" },
				},
			},
		};

		const fleet = resolveFleetConfig(config, PATH);

		expect(fleet.sites).toEqual([
			{
				key: "harbour",
				url: "https://harbour.example.com",
				layout: "repo",
				groups: [],
				tokenEnv: "EMDASH_TOKEN_HARBOUR",
				encryptionKeyEnv: "EMDASH_KEY_HARBOUR",
				sharedBindings: ["CACHE"],
				resources: { database: "harbour-db" },
				repository: "https://github.com/example-agency/harbour-site",
				ref: "main",
				template: "github:emdash-cms/templates/starter-cloudflare",
			},
		]);
		expect(fleet.namePrefix).toBe("client");
		expect(fleet.config).toBe(config);
	});

	it.each([
		{
			case: "a missing name",
			config: { sites: {} },
			path: "name:",
		},
		{
			case: "a name with a control character",
			config: { name: "agency\u001b[31m", sites: {} },
			path: "name: must not hold a control character",
		},
		{
			case: "a site key with capitals",
			config: { name: "agency", sites: { Bakery: { url: "https://bakery.example.com" } } },
			path: "sites.Bakery: isn't a valid site key",
		},
		{
			case: "a URL that isn't http or https",
			config: { name: "agency", sites: { bakery: { url: "ftp://bakery.example.com" } } },
			path: "sites.bakery.url: must be an http or https URL",
		},
		{
			case: "a URL with a user name",
			config: { name: "agency", sites: { bakery: { url: "https://deploy@bakery.example.com" } } },
			path: "sites.bakery.url: must not hold a user name or a password",
		},
		{
			case: "a URL with a password",
			config: { name: "agency", sites: { bakery: { url: "https://:s3cret@bakery.example.com" } } },
			path: "sites.bakery.url: must not hold a user name or a password",
		},
		{
			case: "an unknown layout",
			config: {
				name: "agency",
				sites: { bakery: { url: "https://bakery.example.com", layout: "mono" } },
			},
			path: "sites.bakery.layout:",
		},
		{
			case: "a group that isn't a string",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: { bakery: { url: "https://bakery.example.com", groups: ["clients", 2] } },
			},
			path: "sites.bakery.groups[1]:",
		},
		{
			case: "a site without a layout in the entry or the defaults",
			config: { name: "agency", sites: { bakery: { url: "https://bakery.example.com" } } },
			path: "sites.bakery.layout: is missing",
		},
		{
			case: "a token variable that isn't a variable name",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: { bakery: { url: "https://bakery.example.com", tokenEnv: "EMDASH-TOKEN-BAKERY" } },
			},
			path: "sites.bakery.tokenEnv: must be the name of an environment variable",
		},
		{
			case: "a token variable that holds another credential",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "CLOUDFLARE_API_TOKEN" },
				},
			},
			path: "sites.bakery.tokenEnv: names the variable of another credential",
		},
		{
			case: "a token variable in the defaults",
			config: {
				name: "agency",
				defaults: { layout: "shared", tokenEnv: "EMDASH_TOKEN" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			path: "defaults.tokenEnv: belongs in a site's entry",
		},
		{
			case: "a token variable that a second site names",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "EMDASH_TOKEN_SITE" },
					harbour: { url: "https://harbour.example.com", tokenEnv: "EMDASH_TOKEN_SITE" },
				},
			},
			path: "sites.harbour.tokenEnv: EMDASH_TOKEN_SITE is already the token variable of sites.bakery",
		},
		{
			case: "a token variable that a second site names in another case",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "Emdash_Token_Site" },
					harbour: { url: "https://harbour.example.com", tokenEnv: "emdash_token_SITE" },
				},
			},
			path: "sites.harbour.tokenEnv: emdash_token_SITE is already the token variable of sites.bakery; each site needs its own",
		},
		{
			case: "one variable for both the token and the encryption key of a site",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: {
						url: "https://bakery.example.com",
						tokenEnv: "EMDASH_BAKERY",
						encryptionKeyEnv: "EMDASH_BAKERY",
					},
				},
			},
			path: "sites.bakery.encryptionKeyEnv: EMDASH_BAKERY is already the token variable of sites.bakery; name another variable",
		},
		{
			case: "an encryption key variable that a second site names",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "SITE_KEY" },
					harbour: { url: "https://harbour.example.com", encryptionKeyEnv: "SITE_KEY" },
				},
			},
			path: "sites.harbour.encryptionKeyEnv: SITE_KEY is already the encryption key variable of sites.bakery",
		},
		{
			case: "an encryption key variable that is another site's token variable",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "EMDASH_TOKEN_BAKERY" },
					harbour: { url: "https://harbour.example.com", encryptionKeyEnv: "EMDASH_TOKEN_BAKERY" },
				},
			},
			path: "sites.harbour.encryptionKeyEnv: EMDASH_TOKEN_BAKERY is already the token variable of sites.bakery",
		},
		{
			case: "an encryption key variable that names another credential",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "github_token" },
				},
			},
			path: "sites.bakery.encryptionKeyEnv: names the variable of another credential, which would go to the site as its encryption key",
		},
		...(["tokenEnv", "encryptionKeyEnv"] as const).map((field) => ({
			case: `${field} naming the provider's credential`,
			config: {
				name: "agency",
				provider: {
					name: "platform",
					credentialEnv: ["PLATFORM_API_TOKEN"],
					withContext: () => ({}),
				},
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", [field]: "PLATFORM_API_TOKEN" },
				},
			},
			path: `sites.bakery.${field}: PLATFORM_API_TOKEN is the credential of the provider "platform"; name a variable of the site's own`,
		})),
		...(["tokenEnv", "encryptionKeyEnv"] as const).map((field) => ({
			case: `${field} naming a repository host's credential`,
			config: {
				name: "agency",
				repositoryHosts: [
					{
						name: "forge",
						origin: "https://git.example.com",
						credentialEnv: ["FORGE_TOKEN"],
						withContext: () => ({}),
						findRepository: async () => undefined,
					},
				],
				defaults: { layout: "repo" },
				sites: {
					bakery: { url: "https://bakery.example.com", [field]: "FORGE_TOKEN" },
				},
			},
			path: `sites.bakery.${field}: FORGE_TOKEN is the credential of the repository host "forge"; name a variable of the site's own`,
		})),
		{
			case: "a token variable naming a repository host's credential in another case",
			config: {
				name: "agency",
				repositoryHosts: [
					{
						name: "forge",
						origin: "https://git.example.com",
						credentialEnv: ["FORGE_TOKEN"],
						withContext: () => ({}),
						findRepository: async () => undefined,
					},
				],
				defaults: { layout: "repo" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "forge_token" },
				},
			},
			path: `sites.bakery.tokenEnv: forge_token is the credential of the repository host "forge"; name a variable of the site's own`,
		},
		{
			case: "a token variable naming the provider's credential in another case",
			config: {
				name: "agency",
				provider: {
					name: "platform",
					credentialEnv: ["PLATFORM_API_TOKEN"],
					withContext: () => ({}),
				},
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", tokenEnv: "platform_api_token" },
				},
			},
			path: `sites.bakery.tokenEnv: platform_api_token is the credential of the provider "platform"; name a variable of the site's own`,
		},
		{
			case: "a database that a second site names",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", resources: { database: "legacy" } },
					harbour: { url: "https://harbour.example.com", resources: { database: "legacy" } },
				},
			},
			path: "sites.harbour.resources.database: legacy is also the database of sites.bakery",
		},
		{
			case: "a Worker that another site derives",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com" },
					corner: { url: "https://corner.example.com", resources: { worker: "emdash-bakery" } },
				},
			},
			path: "sites.corner.resources.worker: emdash-bakery is also the Worker of sites.bakery",
		},
		{
			case: "media storage that a site listed later derives",
			config: {
				name: "agency",
				namePrefix: "north",
				defaults: { layout: "shared" },
				sites: {
					harbour: {
						url: "https://harbour.example.com",
						resources: { mediaStorage: "north-bakery-media" },
					},
					bakery: { url: "https://bakery.example.com" },
				},
			},
			path: "sites.harbour.resources.mediaStorage: north-bakery-media is also the media storage of sites.bakery",
		},
		{
			case: "a session store that a second site names",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", resources: { sessionStore: "sessions" } },
					corner: { url: "https://corner.example.com", resources: { sessionStore: "sessions" } },
				},
			},
			path: "sites.corner.resources.sessionStore: sessions is also the session store of sites.bakery",
		},
		{
			case: "a provider that isn't one",
			config: { name: "agency", provider: { name: "cloudflare" }, sites: {} },
			path: "provider: must be a fleet provider",
		},
		{
			case: "a provider without withContext",
			config: {
				name: "agency",
				provider: { name: "cloudflare", credentialEnv: ["CLOUDFLARE_API_TOKEN"] },
				sites: {},
			},
			path: "provider: must be a fleet provider",
		},
		{
			case: "a provider whose credential variable isn't a variable name",
			config: {
				name: "agency",
				provider: { name: "cloudflare", credentialEnv: ["api token"], withContext: () => ({}) },
				sites: {},
			},
			path: "provider: must be a fleet provider",
		},
		{
			case: "a name prefix that leaves a 40-character key no room",
			config: { name: "agency", namePrefix: "north-atlantics", sites: {} },
			path: "namePrefix: must be up to 14 lower-case letters",
		},
		{
			case: "a name prefix that ends in a hyphen",
			config: { name: "agency", namePrefix: "north-", sites: {} },
			path: "namePrefix:",
		},
		{
			case: "a name prefix with capitals",
			config: { name: "agency", namePrefix: "North", sites: {} },
			path: "namePrefix:",
		},
		{
			case: "a key variable that isn't a variable name",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: { bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "bakery key" } },
			},
			path: "sites.bakery.encryptionKeyEnv: must be the name of an environment variable",
		},
		{
			case: "the key variable a project's own build reads",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "EMDASH_ENCRYPTION_KEY" },
				},
			},
			path: "sites.bakery.encryptionKeyEnv: must not be EMDASH_ENCRYPTION_KEY",
		},
		{
			case: "the key variable a project's own build reads, in another case",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "Emdash_Encryption_Key" },
				},
			},
			path: "sites.bakery.encryptionKeyEnv: must not be EMDASH_ENCRYPTION_KEY",
		},
		{
			case: "a URL in the defaults",
			config: {
				name: "agency",
				defaults: { layout: "shared", url: "https://example.com" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			path: "defaults.url: belongs in a site's entry",
		},
		{
			case: "a key variable in the defaults",
			config: {
				name: "agency",
				defaults: { layout: "shared", encryptionKeyEnv: "EMDASH_KEY" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			path: "defaults.encryptionKeyEnv: belongs in a site's entry",
		},
		{
			case: "resource names in the defaults",
			config: {
				name: "agency",
				defaults: { layout: "shared", resources: { database: "one-db" } },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			path: "defaults.resources: belongs in a site's entry",
		},
		{
			case: "a shared binding that isn't a binding name",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", sharedBindings: ["CACHE", "page-cache"] },
				},
			},
			path: "sites.bakery.sharedBindings[1]: must be the name of a binding",
		},
		{
			case: "an empty resource name",
			config: {
				name: "agency",
				defaults: { layout: "shared" },
				sites: {
					bakery: { url: "https://bakery.example.com", resources: { otherStorage: { CACHE: "" } } },
				},
			},
			path: "sites.bakery.resources.otherStorage.CACHE: must not be empty",
		},
	])("names the path of $case", ({ config, path }) => {
		const error = configError(config);

		expect(error.code).toBe("CONFIG_INVALID");
		expect(error.message).toContain(`${PATH}: ${path}`);
	});

	it("names the first wrong value when there are several", () => {
		const error = configError({
			name: "agency",
			defaults: { layout: "shared" },
			sites: {
				bakery: { url: "https://bakery.example.com" },
				harbour: { url: "not a url" },
				lantern: { url: "also not a url" },
			},
		});

		expect(error.message).toContain("sites.harbour.url");
		expect(error.message).not.toContain("lantern");
	});
});

describe("the provider of a command run", () => {
	const TOKEN = "local-token-41c7";
	const fleet = (withProvider = true) =>
		resolveFleetConfig(
			{
				name: "agency",
				...(withProvider
					? {
							provider: localProvider({
								root: "/fleet/platform",
								credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
							}),
						}
					: {}),
				defaults: { layout: "shared" },
				sites: {
					bakery: {
						url: "https://bakery.example.com",
						tokenEnv: "EMDASH_TOKEN_BAKERY",
						encryptionKeyEnv: "BAKERY_KEY",
					},
				},
			},
			PATH,
		);
	const context = (env: Record<string, string>) => ({
		env,
		dryRun: false,
		log: () => {},
		redact: (text: string) => text,
	});
	const usageError = (run: () => unknown): FleetUsageError => {
		try {
			run();
		} catch (error) {
			if (error instanceof FleetUsageError) return error;
			throw error;
		}
		throw new Error("expected the command to stop");
	};

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("stops a command that needs a provider when the config names none", () => {
		const error = usageError(() => requireProvider(fleet(false), "provision", context({})));

		expect(error.code).toBe("PROVIDER_REQUIRED");
		expect(error.message).toContain("`provision` needs one");
	});

	it("stops when a credential of the provider isn't set, and names the variable", () => {
		const error = usageError(() => requireProvider(fleet(), "provision", context({})));

		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(error.message).toContain("LOCAL_PLATFORM_TOKEN isn't set");
	});

	it("says where the guide explains the Cloudflare token", () => {
		const loaded = fleet();
		loaded.provider = { ...loaded.provider!, name: "cloudflare" };

		const error = usageError(() => requireProvider(loaded, "provision", context({})));

		expect(error.message).toContain(
			"https://docs.emdashcms.com/deployment/fleet/#create-the-cloudflare-token",
		);
	});

	it("says that a credential of only whitespace is empty", () => {
		const error = usageError(() =>
			requireProvider(fleet(), "provision", context({ LOCAL_PLATFORM_TOKEN: " \t\r\n" })),
		);

		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(error.message).toContain("LOCAL_PLATFORM_TOKEN is set but empty");
	});

	it("returns the provider with the credential values to redact", () => {
		const run = requireProvider(fleet(), "provision", context({ LOCAL_PLATFORM_TOKEN: TOKEN }));
		const padded = context({ LOCAL_PLATFORM_TOKEN: `\t${TOKEN}\r\n` });

		expect(run.credentials).toEqual([TOKEN]);
		expect(requireProvider(fleet(), "provision", padded).credentials).toEqual([TOKEN]);
		expect(run.provider.name).toBe(fleet().provider?.name);
	});

	it("gives a process it starts no site's token or encryption key, only what that process needs", () => {
		vi.stubEnv("EMDASH_TOKEN_BAKERY", "site-token-9d2e");
		vi.stubEnv("BAKERY_KEY", "site-key-55aa");
		vi.stubEnv("FLEET_TEST_UNRELATED", "kept");

		const child = childEnvironment(
			fleet(),
			{ LOCAL_PLATFORM_TOKEN: TOKEN, FROM_ENV_FILE: "not passed on" },
			["LOCAL_PLATFORM_TOKEN"],
		);

		expect(child).toMatchObject({ FLEET_TEST_UNRELATED: "kept", LOCAL_PLATFORM_TOKEN: TOKEN });
		expect(child).not.toHaveProperty("EMDASH_TOKEN_BAKERY");
		expect(child).not.toHaveProperty("BAKERY_KEY");
		expect(child).not.toHaveProperty("FROM_ENV_FILE");
	});

	it("withholds a site's token and encryption key whatever the case of the variable's name", () => {
		vi.stubEnv("Emdash_Token_Bakery", "site-token-9d2e");
		vi.stubEnv("bakery_key", "site-key-55aa");

		const names = Object.keys(childEnvironment(fleet(), {}, [])).map((name) => name.toLowerCase());

		expect(names).not.toContain("emdash_token_bakery");
		expect(names).not.toContain("bakery_key");
	});

	it("gives a process a credential without the whitespace a request wouldn't send", () => {
		const child = childEnvironment(fleet(), { LOCAL_PLATFORM_TOKEN: `\t${TOKEN}\r\n` }, [
			"LOCAL_PLATFORM_TOKEN",
		]);

		expect(child.LOCAL_PLATFORM_TOKEN).toBe(TOKEN);
	});
});

function repoFleet(config: Record<string, unknown>) {
	return resolveFleetConfig({ name: "agency", defaults: { layout: "repo" }, ...config }, PATH);
}

function repoConfigError(config: Record<string, unknown>): FleetConfigError {
	return configError({ name: "agency", defaults: { layout: "repo" }, ...config });
}

describe("a site's url in the config", () => {
	const load = (url: string) =>
		resolveFleetConfig({ name: "agency", sites: { bakery: { layout: "shared", url } } }, PATH);

	it.each([
		"https://bakery.example.com",
		"https://bakery.example.com/",
		"http://localhost:4321",
		"http://127.0.0.1:4321",
		"http://[::1]:4321",
	])("takes %s", (url) => {
		expect(load(url).sites[0]!.url).toBe(url);
	});

	it.each([
		"https://example.com/bakery",
		"https://bakery.example.com/?preview",
		"https://bakery.example.com/#top",
	])("refuses %s, because every request goes to the site's origin", (url) => {
		expect(() => load(url)).toThrow(
			`${PATH}: sites.bakery.url: must end after the host name: the tool asks a site at its origin`,
		);
	});

	it.each([
		"http://bakery.example.com",
		"HTTP://bakery.example.com",
		"http://bakery.localhost:4321",
		"http://localhost.example.com",
		"http://examplelocalhost",
		"http://127.0.0.1.example.com",
		"http://127.0.0.2:4321",
		"http://192.168.1.10",
		"http://0.0.0.0:4321",
		"http://[2001:db8::1]",
	])("refuses %s, where a token could leave this machine in clear text", (url) => {
		expect(() => load(url)).toThrow(
			`${PATH}: sites.bakery.url: must be an https address, or http on this machine`,
		);
	});
});

describe("a site's repository in the config", () => {
	it.each([
		"https://github.com/example-agency/harbour-site",
		"https://git.example.com/agency/harbour-site.git",
		"git@git.example.com:agency/harbour-site.git",
		"ssh://git@git.example.com/agency/harbour-site.git",
		"git+ssh://git@git.example.com/agency/harbour-site.git",
		"/srv/git/harbour-site.git",
		"file:///srv/git/harbour-site.git",
		"http://127.0.0.1:8080/agency/harbour-site.git",
	])("takes %s", (repository) => {
		const fleet = repoFleet({
			sites: { harbour: { url: "https://harbour.example.com", repository } },
		});

		expect(fleet.sites[0]!.repository).toBe(repository);
	});

	it.each([
		[
			"a token in the URL",
			"https://x-access-token:ghp_abc@github.com/example-agency/harbour-site",
			"token",
		],
		[
			"a user name in the URL",
			"https://deploy@git.example.com/agency/harbour-site.git",
			"user name",
		],
		[
			"a password in an SSH URL",
			"ssh://git:ghp_abc@git.example.com/agency/harbour-site.git",
			"token",
		],
		["the git protocol", "git://git.example.com/agency/harbour-site.git", "https or ssh"],
		[
			"plain http to another machine",
			"http://git.example.com/agency/harbour-site.git",
			"https or ssh",
		],
		["ftp", "ftp://git.example.com/agency/harbour-site.git", "https or ssh"],
		[
			"a scheme that Git would look up a helper program for",
			"example://git.example.com/agency/harbour-site.git",
			"https or ssh",
		],
		["a query", "https://git.example.com/agency/harbour-site?ref=main", "query or a fragment"],
		["a fragment", "https://git.example.com/agency/harbour-site#main", "query or a fragment"],
		[
			"an empty path segment",
			"https://git.example.com//agency//harbour-site",
			"empty path segment",
		],
		[
			"a backslash, which Git and the tool read as two different servers",
			"http://127.0.0.1\\@git.example.com/agency/harbour-site.git",
			"backslash",
		],
		[
			"one slash after http, which Git reads as SSH to a server named http",
			"http:/127.0.0.1/agency/harbour-site.git",
			"`//` after its scheme",
		],
		[
			"one slash after https",
			"https:/git.example.com/agency/harbour-site.git",
			"`//` after its scheme",
		],
		[
			"backslashes after the scheme",
			"http:\\\\127.0.0.1\\@git.example.com/agency/harbour-site.git",
			"`//` after its scheme",
		],
		[
			"one slash after ftp, which Git reads as SSH to a server named ftp",
			"ftp:/git.example.com/agency/harbour-site.git",
			"`//` after its scheme",
		],
		["one slash after ws", "ws:/git.example.com/agency/harbour-site.git", "`//` after its scheme"],
		[
			"one slash after wss",
			"wss:/git.example.com/agency/harbour-site.git",
			"`//` after its scheme",
		],
		["a remote helper", "ext::sh -c 'touch /tmp/owned'", "URL of a Git repository"],
		["a remote helper without a space", "ext::touch", "remote helper"],
		["a relative path", "../harbour-site.git", "absolute path"],
		["a bare name", "harbour-site", "absolute path"],
		["an option", "--upload-pack=/tmp/owned", "URL of a Git repository"],
		["a line break", "https://git.example.com/a\n[core]", "URL of a Git repository"],
		["an empty string", "", "must not be empty"],
	])("refuses %s, and doesn't repeat it", (_case, repository, reason) => {
		const error = repoConfigError({
			sites: { harbour: { url: "https://harbour.example.com", repository } },
		});

		expect(error.code).toBe("CONFIG_INVALID");
		expect(error.message).toContain(`${PATH}: sites.harbour.repository`);
		expect(error.message).toContain(reason);
		expect(error.message).not.toContain("ghp_abc");
	});

	it("refuses a repository in the defaults", () => {
		const error = repoConfigError({
			defaults: { layout: "repo", repository: "https://github.com/example-agency/harbour-site" },
			sites: { harbour: { url: "https://harbour.example.com" } },
		});

		expect(error.message).toContain("defaults.repository");
		expect(error.message).toContain("each site has its own repository");
	});

	it("takes the branch to target from the entry, then from the defaults", () => {
		const fleet = repoFleet({
			defaults: { layout: "repo", ref: "production" },
			sites: {
				harbour: { url: "https://harbour.example.com" },
				lantern: { url: "https://lantern.example.com", ref: "release/next" },
			},
		});

		expect(fleet.sites.map((site) => site.ref)).toEqual(["production", "release/next"]);
	});

	it.each(["-x", "main..next", "refs/heads/main@{1}", "a b", "main/", ".hidden", "+main"])(
		"refuses the branch name %s",
		(ref) => {
			const error = repoConfigError({
				sites: { harbour: { url: "https://harbour.example.com", ref } },
			});

			expect(error.message).toContain("sites.harbour.ref: must be the name of a branch");
		},
	);

	it("passes the repository and the branch on to the repository host", () => {
		const fleet = repoFleet({
			sites: {
				harbour: {
					url: "https://harbour.example.com",
					repository: "https://github.com/example-agency/harbour-site",
					ref: "production",
					project: "apps/site",
				},
			},
		});

		expect(siteSpec(fleet, fleet.sites[0]!)).toMatchObject({
			repository: "https://github.com/example-agency/harbour-site",
			ref: "production",
			project: "apps/site",
		});
	});
});

describe("repository hosts in the config", () => {
	const sites = { harbour: { url: "https://harbour.example.com" } };

	it("loads a config without repository hosts", () => {
		expect(repoFleet({ sites }).repositoryHosts).toEqual([]);
	});

	it.each([
		["a string", "github"],
		["the function instead of its result", git],
		[
			"an object without the host's methods",
			{ name: "GitHub", origin: "https://github.com", credentialEnv: [] },
		],
		[
			"a host whose origin isn't an origin",
			{ ...localRepositoryHost({ root: "/tmp/none" }), origin: "github.com" },
		],
	])("refuses %s", (_case, host) => {
		const error = repoConfigError({ sites, repositoryHosts: [git(), host] });

		expect(error.message).toContain("repositoryHosts[1]: must be a repository host");
	});

	it("refuses two hosts for one origin", () => {
		const error = repoConfigError({
			sites,
			repositoryHosts: [
				git({ origin: "https://git.example.com", tokenEnv: "GIT_TOKEN" }),
				git({ origin: "https://git.example.com", tokenEnv: "OTHER_GIT_TOKEN" }),
			],
		});

		expect(error.message).toContain(
			"repositoryHosts[1]: https://git.example.com already has a repository host",
		);
	});

	it("refuses two hosts for every other Git server", () => {
		const error = repoConfigError({ sites, repositoryHosts: [git(), git()] });

		expect(error.message).toContain("repositoryHosts: lists 2 hosts for any other Git server");
	});

	it.each([
		[
			"a line break in the name",
			{ name: "Fleet\nBot", email: "fleet@example.com" },
			"commitAuthor.name",
		],
		[
			"angle brackets in the name",
			{ name: "Fleet <bot>", email: "fleet@example.com" },
			"commitAuthor.name",
		],
		["an email without @", { name: "Fleet", email: "fleet.example.com" }, "commitAuthor.email"],
		[
			"an email with a bracket",
			{ name: "Fleet", email: "fleet@example.com>" },
			"commitAuthor.email",
		],
	])("refuses a commit author with %s", (_case, commitAuthor, path) => {
		expect(repoConfigError({ sites, commitAuthor }).message).toContain(`${PATH}: ${path}`);
	});

	it("keeps the commit author", () => {
		const commitAuthor = { name: "Agency Fleet", email: "fleet@example.com" };

		expect(repoFleet({ sites, commitAuthor }).commitAuthor).toEqual(commitAuthor);
	});
});
