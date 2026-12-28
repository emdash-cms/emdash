import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getCredentials, saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LoadedFleet } from "../src/config.js";
import { useCommands } from "../src/conformance/commands.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { EXPORT_TOKEN, useRemoval } from "../src/conformance/remove.js";
import { deploy } from "../src/deploy.js";
import type { FleetProvider, ProviderContext } from "../src/provider.js";
import { provision } from "../src/provision.js";
import { reconcile } from "../src/reconcile.js";
import { cliExporter, remove } from "../src/remove.js";
import { restore } from "../src/restore.js";
import { LOCAL_TOKEN, localHarness } from "./helpers/local-platform.js";

/** The fleet with some methods of its provider replaced, for a state the test platform can't be put into. */
function withProviderMethods(
	fleet: LoadedFleet,
	methods: (provider: FleetProvider) => Partial<FleetProvider>,
): LoadedFleet {
	return {
		...fleet,
		provider: new Proxy(fleet.provider!, {
			get(target, property) {
				if (property !== "withContext") return Reflect.get(target, property, target);
				return (context: ProviderContext) => {
					const provider = target.withContext(context);
					const replaced: Partial<Record<PropertyKey, unknown>> = methods(provider);
					return new Proxy(provider, {
						get(inner, name) {
							if (name in replaced) return replaced[name];
							const value: unknown = Reflect.get(inner, name, inner);
							return typeof value === "function" ? value.bind(inner) : value;
						},
					});
				};
			},
		}),
	};
}

describe("remove", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);
	const removal = useRemoval(run);
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-credentials-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
		removal.exports.length = 0;
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(configHome, { recursive: true, force: true });
	});

	async function provisioned(sites = { bakery: {} }) {
		const loaded = run.fleet(sites);
		await provision(loaded, "bakery", commands.options());
		return loaded;
	}

	/** A site API that renews a stored token and answers for its exports only to the renewed one. */
	function renewing(status = 200): { fetch: typeof globalThis.fetch; refreshes: unknown[] } {
		const options = removal.options();
		const refreshes: unknown[] = [];
		return {
			refreshes,
			fetch: async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : input);
				if (url.pathname !== "/_emdash/api/oauth/token/refresh") {
					return options.dependencies!.fetch!(input, init);
				}
				refreshes.push(typeof init?.body === "string" ? JSON.parse(init.body) : init?.body);
				return Response.json(
					status === 200 ? { data: { access_token: EXPORT_TOKEN, expires_in: 3600 } } : {},
					{ status },
				);
			},
		};
	}

	it("changes nothing for a site without a token", async () => {
		const loaded = await provisioned();
		const before = await run.inspect(loaded);

		await expect(
			remove(loaded, "bakery", removal.options({ env: run.platform.env })),
		).rejects.toMatchObject({
			code: "EXPORT_TOKEN_MISSING",
			message: expect.stringContaining("emdash login --url https://bakery.example.com"),
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("uses the token that emdash login stored, and leaves it to the export to read it", async () => {
		const loaded = await provisioned();
		vi.stubEnv("LOCAL_PLATFORM_TOKEN", LOCAL_TOKEN);
		vi.stubEnv("EMDASH_TOKEN", "ec_pat_of_another_site");
		saveCredentials("https://bakery.example.com", {
			accessToken: EXPORT_TOKEN,
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		});

		const result = await remove(loaded, "bakery", removal.options({ env: run.platform.env }));

		expect(result.sites[0]?.status).toBe("done");
		expect(removal.exports[0]?.env).not.toHaveProperty("EMDASH_TOKEN");
		expect(removal.exports[0]?.env).not.toHaveProperty("LOCAL_PLATFORM_TOKEN");
		expect(removal.exports[0]?.env.PATH).toBe(process.env.PATH);
	});

	it("gives the export the headers stored for the site when the token comes from the entry's variable", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: {
				"CF-Access-Client-Id": "bakery.access",
				"CF-Access-Client-Secret": "bakery-secret",
			},
		});

		const result = await remove(loaded, "bakery", removal.options());

		expect(result.sites[0]?.status).toBe("done");
		expect(removal.exports[0]?.env.EMDASH_TOKEN).toBe(EXPORT_TOKEN);
		expect(removal.exports[0]?.env.EMDASH_HEADERS).toBe(
			"CF-Access-Client-Id: bakery.access\nCF-Access-Client-Secret: bakery-secret",
		);
	});

	it.for([
		["a stored token", {}],
		["a token from the entry's variable", { tokenEnv: "SITE_TOKEN" }],
	] as const)(
		"keeps EMDASH_HEADERS of its own environment from the export, with %s",
		async ([, entry]) => {
			const loaded = await provisioned({ bakery: entry });
			vi.stubEnv("EMDASH_HEADERS", "CF-Access-Client-Secret: of-another-site");
			saveCredentials("https://bakery.example.com", {
				accessToken: EXPORT_TOKEN,
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
			});

			const result = await remove(loaded, "bakery", removal.options());

			expect(result.sites[0]?.status).toBe("done");
			expect(removal.exports[0]?.env).not.toHaveProperty("EMDASH_HEADERS");
		},
	);

	it.for([
		["a stored token", {}, []],
		[
			"a token from the entry's variable",
			{ tokenEnv: "SITE_TOKEN" },
			[["EMDASH_TOKEN", EXPORT_TOKEN]],
		],
	] as const)(
		"keeps a token, a URL, headers and the provider's credential of its own environment from the export in any spelling of their names, with %s",
		async ([, entry, own]) => {
			const loaded = await provisioned({ bakery: entry });
			vi.stubEnv("emdash_token", "ec_pat_of_another_site");
			vi.stubEnv("Emdash_Url", "https://another.example.com");
			vi.stubEnv("emdash_headers", "CF-Access-Client-Secret: of-another-site");
			vi.stubEnv("local_platform_token", LOCAL_TOKEN);
			saveCredentials("https://bakery.example.com", {
				accessToken: EXPORT_TOKEN,
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
			});

			const result = await remove(loaded, "bakery", removal.options());

			expect(result.sites[0]?.status).toBe("done");
			const withheld = new Set([
				"EMDASH_TOKEN",
				"EMDASH_URL",
				"EMDASH_HEADERS",
				"LOCAL_PLATFORM_TOKEN",
			]);
			expect(
				Object.entries(removal.exports[0]?.env ?? {}).filter(([name]) =>
					withheld.has(name.toUpperCase()),
				),
			).toEqual(own);
		},
	);

	it("renews a stored token that has expired and saves the new one", async () => {
		const loaded = await provisioned();
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_expired",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() - 60_000).toISOString(),
		});
		const site = renewing();
		const options = removal.options({ env: run.platform.env });
		options.dependencies!.fetch = site.fetch;

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.status).toBe("done");
		expect(site.refreshes).toEqual([
			{ grant_type: "refresh_token", refresh_token: "ec_refresh_1" },
		]);
		const stored = getCredentials("https://bakery.example.com");
		expect(stored?.accessToken).toBe(EXPORT_TOKEN);
		expect(stored?.refreshToken).toBe("ec_refresh_1");
		expect(new Date(stored!.expiresAt).getTime()).toBeGreaterThan(Date.now() + 3_000_000);
	});

	it("changes nothing when the stored token can't be renewed", async () => {
		const loaded = await provisioned();
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_expired",
			refreshToken: "ec_refresh_revoked",
			expiresAt: new Date(Date.now() - 60_000).toISOString(),
		});
		const options = removal.options({ env: run.platform.env });
		options.dependencies!.fetch = renewing(400).fetch;

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "EXPORT_TOKEN_MISSING",
			message: expect.stringContaining("the stored sign-in has expired"),
		});
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
		expect(getCredentials("https://bakery.example.com")?.accessToken).toBe("ec_expired");
	});

	it("changes nothing when the site doesn't answer", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		options.dependencies!.fetch = async () => {
			throw new TypeError("fetch failed", {
				cause: Object.assign(new Error(), { code: "ENOTFOUND" }),
			});
		};

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("didn't answer (ENOTFOUND)"),
		});
		expect(removal.exports).toEqual([]);
	});

	it("sends no token to a URL that doesn't answer as EmDash", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		const sent: (string | null)[] = [];
		options.dependencies!.fetch = async (_input, init) => {
			sent.push(new Headers(init?.headers).get("authorization"));
			return new Response("<h1>Domain for sale</h1>", { status: 200 });
		};

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("didn't answer as an EmDash site (HTTP 200)"),
		});
		expect(sent).toEqual([null]);
		expect(removal.exports).toEqual([]);
	});

	it("sends no token to a URL that reports another deployment ID than the site's deployment", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const running = (await run.inspect(loaded)).found.deployment!;
		const before = await run.inspect(loaded);
		const options = removal.options();
		const sent: (string | null)[] = [];
		options.dependencies!.fetch = async (_input, init) => {
			sent.push(new Headers(init?.headers).get("authorization"));
			return Response.json({
				data: { product: "emdash", version: "1.6.0", deploymentId: `${running.id}-other` },
			});
		};

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining(
				`reports another deployment ID than the one ${running.name} runs (${running.id})`,
			),
		});
		expect(sent).toEqual([null]);
		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("removes a site whose provider can't tell which deployment is running", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const unknown = withProviderMethods(loaded, (provider) => ({
			async inspect(site) {
				const report = await provider.inspect(site);
				const name = site.names.deployment;
				return { ...report, found: { ...report.found, deployment: { name, id: name } } };
			},
		}));

		const result = await remove(unknown, "bakery", removal.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
	});

	it("removes a site that reports no deployment ID", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		const site = options.dependencies!.fetch!;
		options.dependencies!.fetch = async (input, init) =>
			new URL(input instanceof Request ? input.url : input).pathname === "/_emdash/api/health"
				? Response.json({ data: { product: "emdash", version: "1.6.0" } })
				: site(input, init);

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
	});

	it("changes nothing when the site answers for its exports with an error", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		const site = options.dependencies!.fetch!;
		options.dependencies!.fetch = async (input, init) =>
			new URL(input instanceof Request ? input.url : input).pathname.endsWith("/transfer/exports")
				? Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 })
				: site(input, init);

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("answered HTTP 500"),
		});
		expect(removal.exports).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("changes nothing when the site doesn't answer for its exports", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		const site = options.dependencies!.fetch!;
		options.dependencies!.fetch = async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (!url.pathname.endsWith("/transfer/exports")) return site(input, init);
			throw new TypeError("fetch failed", {
				cause: Object.assign(new Error(), { code: "ECONNRESET" }),
			});
		};

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("didn't answer (ECONNRESET)"),
		});
		expect(removal.exports).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it.each([
		{
			marker: { fleet: "conformance", key: "corner", origin: "provisioned" },
			reason: 'belongs to the site "corner"',
		},
		{ marker: { fleet: "conformance" }, reason: "a fleet marker this version can't read" },
	])("refuses a database whose marker $reason", async ({ marker, reason }) => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.updateTable("options")
				.set({ value: JSON.stringify(marker) })
				.where("name", "=", "emdash:fleet")
				.execute();
		} finally {
			await db.destroy();
		}
		const before = await run.inspect(loaded);

		await expect(remove(loaded, "bakery", removal.options())).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining(reason),
		});
		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
	});

	it("says to move the export away when the run stops before the site is marked", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const exportPath = join(run.root, "exports", "bakery.emdash");
		const options = removal.options();
		const marked = options.dependencies!.now!;
		options.dependencies!.now = () => {
			throw new Error("The database refused the write");
		};

		const first = await remove(loaded, "bakery", options);

		expect(first.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"export done",
			"marker failed",
		]);
		expect(first.sites[0]?.error?.message).toBe(
			`The database refused the write. The site is still in service. Move ${exportPath} away, then run remove bakery again: it exports the site again.`,
		);
		expect((await run.inspect(loaded)).found.domain).toBeDefined();
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");

		options.dependencies!.now = marked;
		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "EXPORT_EXISTS",
		});
		await rm(exportPath);
		const second = await remove(loaded, "bakery", options);

		expect(second.sites[0]?.status).toBe("done");
		expect(removal.exports).toHaveLength(2);
	});

	it("says to move away what a failed export left behind", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const exportPath = join(run.root, "exports", "bakery.emdash");
		const options = removal.options();
		options.dependencies!.exporter = {
			async export(site) {
				await writeFile(site.output, "half a package");
				throw new Error("emdash site export failed: the connection closed");
			},
		};

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.error?.message).toContain(`Move ${exportPath} away`);
		expect(result.sites[0]?.error?.message).not.toContain("again to finish");
	});

	it("refuses a provisioning whose setup never finished", async () => {
		const loaded = removal.fleet();
		run.observed.failNext = "connectMediaStorage";
		await provision(loaded, "bakery", commands.options());

		await expect(remove(loaded, "bakery", removal.options())).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("reconcile --abandon bakery"),
		});
		expect(removal.exports).toEqual([]);
	});

	it("keeps the tokens out of what it reports", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		options.dependencies!.exporter = {
			async export() {
				throw new Error(`refused for ${EXPORT_TOKEN} and ${LOCAL_TOKEN}`);
			},
		};

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.error?.message).toContain("refused for [redacted] and [redacted]");
		expect(JSON.stringify(result)).not.toContain(EXPORT_TOKEN);
	});

	/** Builds each request as `fetch` does, which refuses a header value with a line break in it. */
	function validating(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
		return async (input, init) => {
			void new Request(input, init);
			return fetch(input, init);
		};
	}

	it("keeps a token with a line break in it out of the refusal", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const options = removal.options();
		options.env = { ...options.env, SITE_TOKEN: "ec_pat_first_line\nOTHER_SECRET=second_line" };
		options.dependencies!.fetch = validating(options.dependencies!.fetch!);

		const refused = await remove(loaded, "bakery", options).catch((error: unknown) => error);

		expect(refused).toMatchObject({
			code: "EXPORT_TOKEN_MISSING",
			message: expect.stringContaining("SITE_TOKEN holds a line break"),
		});
		expect(String(refused)).not.toContain("ec_pat_first_line");
		expect(String(refused)).not.toContain("second_line");
		expect(removal.exports).toEqual([]);
	});

	it("keeps a stored header with a line break in it out of the refusal", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "bakery-secret\nwrapped-line" },
		});
		const options = removal.options();
		options.dependencies!.fetch = validating(options.dependencies!.fetch!);

		const refused = await remove(loaded, "bakery", options).catch((error: unknown) => error);

		expect(refused).toMatchObject({
			code: "CREDENTIAL_UNSENDABLE",
			message: expect.stringContaining(
				"the stored header CF-Access-Client-Secret holds a line break",
			),
		});
		expect(String(refused)).not.toContain("bakery-secret");
		expect(String(refused)).not.toContain("wrapped-line");
		expect(removal.exports).toEqual([]);
	});

	it("refuses a token variable that is set but empty, although a token is stored", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		saveCredentials("https://bakery.example.com", {
			accessToken: EXPORT_TOKEN,
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		});
		const before = await run.inspect(loaded);

		await expect(
			remove(loaded, "bakery", removal.options({ env: { ...run.platform.env, SITE_TOKEN: "" } })),
		).rejects.toMatchObject({
			code: "EXPORT_TOKEN_MISSING",
			message: expect.stringContaining("SITE_TOKEN is set but empty"),
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
	});

	it("sends no token to a site whose url isn't an https address, and says so as it is", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const plain: LoadedFleet = {
			...loaded,
			sites: loaded.sites.map((site) => ({ ...site, url: "http://bakery.example.com" })),
		};
		const options = removal.options();
		const site = options.dependencies!.fetch!;
		const sent: Headers[] = [];
		options.dependencies!.fetch = async (input, init) => {
			sent.push(new Headers(init?.headers));
			return site(input, init);
		};

		await expect(remove(plain, "bakery", options)).rejects.toMatchObject({
			code: "REQUEST_NOT_SENT",
			message:
				"\"bakery\" wasn't removed: http://bakery.example.com isn't an https address, so no token or stored header is sent to it; set the site's url to its https address. Nothing was changed.",
		});

		expect(sent.some((headers) => headers.has("authorization"))).toBe(false);
		expect(removal.exports).toEqual([]);
	});

	it("stops with the reason when the site's database can't be read", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		run.observed.failNext = "connectDatabase";

		await expect(remove(loaded, "bakery", removal.options())).rejects.toMatchObject({
			name: "FleetProviderError",
			code: "PLATFORM_ERROR",
			message: `"bakery" wasn't removed: the database ${run.spec(loaded).names.database} couldn't be read: injected failure in connectDatabase. Nothing was changed.`,
		});
		expect(removal.exports).toEqual([]);
	});

	it("tells the operator of a repo site to disable its pipeline", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const repo = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });

		const result = await remove(repo, "bakery", removal.options());

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.next?.join("\n")).toContain("Disable the deploy pipeline");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
	});

	it("refuses a site whose deployment is gone, because it can't tell which database the site runs on", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		await run.provider().deleteResources(run.spec(loaded), ["deployment"]);

		await expect(remove(loaded, "bakery", removal.options())).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("doesn't exist, so the database the site runs on"),
		});
		expect(removal.exports).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("finishes a removal whose deployment was deleted after the site was marked", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		run.observed.failNext = "detachDomain";
		await remove(loaded, "bakery", removal.options());
		await run.provider().deleteResources(run.spec(loaded), ["deployment"]);

		const result = await remove(loaded, "bakery", removal.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps[0]).toEqual({
			name: "database",
			status: "skipped",
			detail: `${run.spec(loaded).names.deployment} doesn't exist`,
		});
		expect(removal.exports).toHaveLength(1);
	});

	it("is skipped by deploy and by reconcile once it is removed", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		await remove(loaded, "bakery", removal.options());
		const before = await run.inspect(loaded);
		run.observed.calls.length = 0;
		const options = {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		};

		const deployed = await deploy(loaded, options);
		const reconciled = await reconcile(loaded, options);

		for (const result of [deployed, reconciled]) {
			expect(result.sites[0]).toMatchObject({
				status: "skipped",
				steps: [{ name: "marker", status: "skipped" }],
			});
		}
		expect(run.observed.calls).not.toContain("deploy");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(await run.inspect(loaded)).toEqual(before);
	});
});

describe("the export process", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "emdash-fleet-export-"));
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	async function stub(body: string): Promise<string> {
		const path = join(dir, "emdash-cli.mjs");
		await writeFile(path, body);
		return path;
	}

	const exported = (output: string, url = "https://bakery.example.com") => ({
		site: { key: "bakery", url } as never,
		url,
		output,
		env: { ...process.env, EMDASH_TOKEN: EXPORT_TOKEN } as Record<string, string>,
	});

	it("runs emdash site export for the site, with the token in its environment only", async () => {
		const cli = await stub(
			`import { writeFileSync } from "node:fs";
writeFileSync(process.argv.at(-2), JSON.stringify({ args: process.argv.slice(2), token: process.env.EMDASH_TOKEN }));`,
		);
		const output = join(dir, "bakery.emdash");

		await cliExporter(cli).export(exported(output));

		expect(JSON.parse(await readFile(output, "utf8"))).toEqual({
			args: ["site", "export", "--url", "https://bakery.example.com", "--output", output, "--json"],
			token: EXPORT_TOKEN,
		});
	});

	it("reports the error that a failed export printed as JSON", async () => {
		const cli = await stub(
			`console.error("Reading the site");
console.log(JSON.stringify({ error: { code: "INSUFFICIENT_SCOPE", message: "The token lacks the transfer:export scope" } }, null, 2));
process.exit(1);`,
		);

		await expect(cliExporter(cli).export(exported(join(dir, "bakery.emdash")))).rejects.toThrow(
			"emdash site export failed: The token lacks the transfer:export scope (INSUFFICIENT_SCOPE)",
		);
	});

	it("stops an export that doesn't end, and says so", async () => {
		const cli = await stub(`setInterval(() => {}, 1000);`);

		await expect(
			cliExporter(cli, 300).export(exported(join(dir, "bakery.emdash"))),
		).rejects.toThrow("emdash site export didn't finish within 0.3 seconds and was stopped");
	});

	it("starts no export for a site on plain http elsewhere", async () => {
		const started = join(dir, "started");
		const cli = await stub(
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(started)}, "");\n`,
		);

		await expect(
			cliExporter(cli).export(exported(join(dir, "bakery.emdash"), "http://bakery.example.com")),
		).rejects.toThrow("http://bakery.example.com isn't an https address, so no token");

		expect(existsSync(started)).toBe(false);
	});

	it("runs the export for a site on this machine over plain http", async () => {
		const cli = await stub(
			`import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv.at(-2), "package");\n`,
		);
		const output = join(dir, "bakery.emdash");

		await cliExporter(cli).export(exported(output, "http://localhost:4321"));

		expect(existsSync(output)).toBe(true);
	});

	it.for(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
		"stops the export on %s, then passes the signal on",
		async (signal) => {
			const pidFile = join(dir, "export.pid");
			const cli = await stub(
				`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 10_000);\n`,
			);
			const realKill = process.kill.bind(process);
			const kill = vi
				.spyOn(process, "kill")
				.mockImplementation((pid, sent) => (pid === process.pid ? true : realKill(pid, sent)));
			const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
			const listeners = signals.map((name) => process.listenerCount(name));
			try {
				const exporting = cliExporter(cli).export(exported(join(dir, "bakery.emdash")));
				await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
				const pid = Number(readFileSync(pidFile, "utf8"));

				process.emit(signal, signal);

				await expect(exporting).rejects.toThrow("emdash site export failed");
				await vi.waitFor(() => expect(() => realKill(pid, 0)).toThrow());
				expect(kill).toHaveBeenCalledWith(process.pid, signal);
				expect(signals.map((name) => process.listenerCount(name))).toEqual(listeners);
			} finally {
				kill.mockRestore();
			}
		},
	);

	it("reports what a failed export printed", async () => {
		const cli = await stub(`console.error("Token lacks required scope"); process.exit(1);`);

		await expect(cliExporter(cli).export(exported(join(dir, "bakery.emdash")))).rejects.toThrow(
			"emdash site export failed: Token lacks required scope",
		);
	});
});

describe("reconcile --restore", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);
	const removal = useRemoval(run);

	it("stops with the reason when the site's database can't be read", async () => {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		await remove(loaded, "bakery", removal.options());
		run.observed.failNext = "connectDatabase";

		await expect(restore(loaded, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			name: "FleetProviderError",
			code: "PLATFORM_ERROR",
			message: `"bakery" wasn't restored: the database ${run.spec(loaded).names.database} couldn't be read: injected failure in connectDatabase. Nothing was changed.`,
		});
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("doesn't restore a site whose deployment is bound to no database", async () => {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		await remove(loaded, "bakery", removal.options());
		run.observed.calls.length = 0;
		const unbound = withProviderMethods(loaded, () => ({ boundDatabase: async () => null }));

		await expect(restore(unbound, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			code: "RESTORE_REFUSED",
			message: expect.stringContaining("is bound to no database"),
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});
});

describe("reconcile --restore of a repo site", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);
	const removal = useRemoval(run);

	it("needs no build, writes no deploy config, and says that the pipeline sets the repository's schedule", async () => {
		const shared = removal.fleet();
		await provision(shared, "bakery", commands.options());
		await remove(shared, "bakery", removal.options());
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });
		await rm(join(run.root, "site", ".emdash"), { recursive: true, force: true });
		await rm(join(run.root, ".emdash", "fleet"), { recursive: true, force: true });
		run.observed.calls.length = 0;

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"schedule done",
			"domain done",
			"marker done",
		]);
		expect(run.observed.calls).not.toContain("writeDeployConfig");
		expect(existsSync(join(run.root, ".emdash", "fleet"))).toBe(false);
		expect(result.sites[0]?.next).toEqual([expect.stringContaining("deploy pipeline")]);
	});

	it("names the pipeline again on the run that finishes after the domain couldn't be attached", async () => {
		const shared = removal.fleet();
		await provision(shared, "bakery", commands.options());
		await remove(shared, "bakery", removal.options());
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });
		run.observed.failNext = "attachDomain";

		const first = await restore(loaded, "bakery", { env: run.platform.env });
		const second = await restore(loaded, "bakery", { env: run.platform.env });

		expect(first.sites[0]?.status).toBe("failed");
		expect(first.sites[0]?.next).toBeUndefined();
		expect(second.sites[0]?.status).toBe("done");
		expect(second.sites[0]?.steps.find((step) => step.name === "schedule")?.status).toBe("skipped");
		expect(second.sites[0]?.next).toEqual([expect.stringContaining("deploy pipeline")]);
	});
});

describe("reconcile --restore on a platform without schedules", () => {
	const run = useConformancePlatform(localHarness({ schedule: false }));
	const commands = useCommands(run);
	const removal = useRemoval(run);

	it("brings a removed site back without a schedule", async () => {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		await remove(loaded, "bakery", removal.options());

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "database",
				status: "done",
				detail: `the site runs on ${run.spec(loaded).names.database}`,
			},
			{ name: "config", status: "done", detail: expect.stringContaining("wrote") },
			{ name: "schedule", status: "skipped", detail: "the site runs its scheduled work itself" },
			{ name: "domain", status: "done", detail: expect.stringContaining("attached") },
			{ name: "marker", status: "done", detail: expect.stringContaining("back in service") },
		]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});
});
