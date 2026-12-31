import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Role } from "@emdash-cms/auth";
import { runMigrations } from "emdash/db";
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
import { createRedactor } from "../src/redact.js";
import { cliExporter, readableExport, remove, type RemoveOptions } from "../src/remove.js";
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

/** The fleet with a provider that can't name a site's other storage. */
function withoutOtherStorage(fleet: LoadedFleet): LoadedFleet {
	return withProviderMethods(fleet, (provider) => ({
		inspect: async (site) => {
			const { otherStorage: _, ...report } = await provider.inspect(site);
			return report;
		},
	}));
}

describe("an export that another user could read", () => {
	const nothing = () => undefined;

	it.each([
		["the operator's own directory", { uid: 501, mode: 0o40755 }, undefined],
		["another user's", { uid: 502, mode: 0o40700 }, "/out belongs to another user"],
		["one open to every user", { uid: 501, mode: 0o41777 }, "/out can be written by every user"],
		["one open to its group", { uid: 501, mode: 0o40775 }, "/out can be written by its group"],
	])("reads %s", (_, directory, problem) => {
		const found = readableExport("/out/bakery.emdash", 501, () => directory, nothing);

		expect(found?.split(",")[0]).toBe(problem);
	});

	it.each([".partial", ".partial.json", ".parts"])(
		"finds what another user left at %s in a directory of the operator's",
		(suffix) => {
			const at = `/out/bakery.emdash${suffix}`;
			const found = (uid: number) =>
				readableExport(
					"/out/bakery.emdash",
					501,
					() => ({ uid: 501, mode: 0o40755 }),
					(path) => (path === at ? { uid, mode: 0o40700 } : undefined),
				);

			expect(found(502)).toBe(
				`${at} belongs to another user, who could read the export. Remove it, or pass another directory to --out`,
			);
			expect(found(501)).toBeUndefined();
		},
	);

	it("reads nothing on a system without user IDs", () => {
		const open = () => ({ uid: 0, mode: 0o40777 });

		expect(readableExport("/out/bakery.emdash", undefined, open, nothing)).toBeUndefined();
	});
});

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

	it("gives the export the renewed token and the stored headers when the login store can't be written", async (context) => {
		// A read-only directory stops neither root nor a write on Windows.
		if (process.platform === "win32" || process.getuid?.() === 0) return context.skip();
		const loaded = await provisioned();
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_expired",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() - 60_000).toISOString(),
			customHeaders: { "X-Access": "gate" },
		});
		const options = removal.options({ env: run.platform.env });
		options.dependencies!.fetch = renewing().fetch;
		await chmod(join(configHome, "emdash"), 0o500);

		try {
			const result = await remove(loaded, "bakery", options);

			expect(result.sites[0]).toMatchObject({ status: "done", tokenUnsaved: expect.any(String) });
			expect(getCredentials("https://bakery.example.com")?.accessToken).toBe("ec_expired");
			expect(removal.exports[0]?.env).toMatchObject({
				EMDASH_TOKEN: EXPORT_TOKEN,
				EMDASH_HEADERS: "X-Access: gate",
			});
		} finally {
			await chmod(join(configHome, "emdash"), 0o700);
		}
	});

	it.for([
		["the site then refuses the export", 403, "EXPORT_TOKEN_REFUSED"],
		["another export's file is there", 200, "EXPORT_EXISTS"],
	] as const)(
		"says that a renewed token wasn't saved when %s",
		async ([, status, code], context) => {
			if (process.platform === "win32" || process.getuid?.() === 0) return context.skip();
			const loaded = await provisioned();
			saveCredentials("https://bakery.example.com", {
				accessToken: "ec_expired",
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() - 60_000).toISOString(),
			});
			const options = removal.options({ env: run.platform.env });
			const renewed = renewing().fetch;
			options.dependencies!.fetch = async (input, init) =>
				new URL(input instanceof Request ? input.url : input).pathname.endsWith("/transfer/exports")
					? new Response(null, { status })
					: renewed(input, init);
			if (code === "EXPORT_EXISTS") {
				await mkdir(join(run.root, "exports"), { recursive: true });
				await writeFile(join(run.root, "exports", "bakery.emdash"), "");
			}
			await chmod(join(configHome, "emdash"), 0o500);

			try {
				await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
					code,
					message: expect.stringContaining("The site's renewed token couldn't be saved either"),
				});
			} finally {
				await chmod(join(configHome, "emdash"), 0o700);
			}
		},
	);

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

	it("tells the operator to turn off other addresses of a provisioned repo site, and not of a shared one", async () => {
		const shared = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const repo = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });

		const asRepo = await remove(repo, "bakery", removal.options());
		const asShared = await remove(shared, "bakery", removal.options());

		expect(asRepo.sites[0]?.next?.join("\n")).toContain("every other public address");
		expect(asShared.sites[0]?.next?.join("\n")).not.toContain("every other public address");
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

	it("doesn't send the operator of a repo site whose setup never finished to reconcile --abandon", async () => {
		run.observed.failNext = "connectMediaStorage";
		await provision(removal.fleet(), "bakery", commands.options());
		const repo = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });

		const refused = await remove(repo, "bakery", removal.options()).catch((error) => error);

		expect(refused).toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining(
				"Finish its setup and run the command again, or delete its resources on the platform",
			),
		});
		expect(refused.message).not.toContain("reconcile --abandon bakery`");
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

	it("refuses a stored header whose name can't be sent, and doesn't quote the name", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret: bakery-secret": "" },
		});

		const refused = await remove(loaded, "bakery", removal.options()).catch(
			(error: unknown) => error,
		);

		expect(refused).toMatchObject({
			code: "CREDENTIAL_UNSENDABLE",
			message: expect.stringContaining("the name of a stored header"),
		});
		expect(String(refused)).not.toContain("bakery-secret");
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
			message: expect.stringMatching(
				/SITE_TOKEN is set but empty.*or unset it and run `emdash login/,
			),
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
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

	it.skipIf(process.platform === "win32")(
		"creates the directories of the export for the operator only, before the export writes to them",
		async () => {
			const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
			const output = join(run.root, "exports", "bakery.emdash");
			const options = removal.options();
			const { exporter } = options.dependencies!;
			const modes: number[] = [];
			options.dependencies!.exporter = {
				async export(site) {
					for (const directory of [dirname(output), `${output}.parts`]) {
						modes.push((await stat(directory)).mode & 0o777);
					}
					await exporter!.export(site);
				},
			};

			expect((await remove(loaded, "bakery", options)).sites[0]?.status).toBe("done");
			expect(modes).toEqual([0o700, 0o700]);
		},
	);

	it.skipIf(process.platform === "win32")(
		"exports nothing into a directory that other users can write to",
		async () => {
			const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
			const directory = join(run.root, "exports");
			await mkdir(directory);
			await chmod(directory, 0o777);

			const result = await remove(loaded, "bakery", removal.options());

			expect(result.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
				"database done",
				"export failed",
			]);
			expect(result.sites[0]?.error).toEqual({
				code: "EXPORT_FAILED",
				message: `${directory} can be written by every user, who could read the export. Pass a directory to --out that is yours and that only you can write to, as after chmod go-w. Run remove bakery again to finish.`,
			});
			expect(removal.exports).toEqual([]);
			expect((await run.inspect(loaded)).found.domain).toBeDefined();

			await chmod(directory, 0o755);
			expect((await remove(loaded, "bakery", removal.options())).sites[0]?.status).toBe("done");
		},
	);

	it.skipIf(process.platform === "win32")(
		"goes on with the parts of an unfinished export only when no other user could get at them",
		async () => {
			const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
			const output = join(run.root, "exports", "bakery.emdash");
			await mkdir(`${output}.parts`, { recursive: true });
			await chmod(dirname(output), 0o755);
			await chmod(`${output}.parts`, 0o755);
			await writeFile(join(`${output}.parts`, "part"), "finished");
			await writeFile(`${output}.partial`, "unfinished");
			const options = removal.options();
			const { exporter } = options.dependencies!;
			const found: unknown[] = [];
			options.dependencies!.exporter = {
				async export(site) {
					found.push(
						existsSync(`${output}.partial`),
						await readFile(join(`${output}.parts`, "part"), "utf8"),
					);
					await exporter!.export(site);
				},
			};

			expect((await remove(loaded, "bakery", options)).sites[0]?.error?.message).toContain(
				`${output}.parts is open to other users, who could read the export.`,
			);
			expect(found).toEqual([]);

			await chmod(`${output}.parts`, 0o700);
			expect((await remove(loaded, "bakery", options)).sites[0]?.status).toBe("done");
			expect(found).toEqual([false, "finished"]);
		},
	);

	it("goes on with an unfinished export of today, and starts anew when the last run is over a day old", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const output = join(run.root, "exports", "bakery.emdash");
		await mkdir(dirname(output), { recursive: true });
		const options = removal.options();
		const { exporter } = options.dependencies!;
		const resumed: boolean[] = [];
		options.dependencies!.exporter = {
			async export(site) {
				resumed.push(existsSync(`${output}.partial.json`));
				if (resumed.length === 1) throw new Error("the connection broke");
				await exporter!.export(site);
			},
		};
		for (const hours of [23, 25]) {
			// oxlint-disable-next-line no-await-in-loop -- one run after the other
			await writeFile(`${output}.partial.json`, "{}");
			const started = new Date(Date.now() - hours * 60 * 60 * 1000);
			// oxlint-disable-next-line no-await-in-loop -- as above
			await utimes(`${output}.partial.json`, started, started);
			// oxlint-disable-next-line no-await-in-loop -- as above
			await remove(loaded, "bakery", options);
		}

		expect(resumed).toEqual([true, false]);
		expect(existsSync(output)).toBe(true);
	});

	it("sends nothing to the URL of a provisioned site whose domain isn't attached", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		await run.provider().detachDomain(run.spec(loaded));
		const requests: string[] = [];
		const options = removal.options();
		options.dependencies!.fetch = async (input) => {
			requests.push(input instanceof Request ? input.url : String(input));
			return new Response(null, { status: 500 });
		};

		await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringMatching(/isn't attached to .*Finish the site with provision bakery/),
		});
		expect(requests).toEqual([]);
		expect(removal.exports).toEqual([]);
	});

	it("waits while an adopted site without a custom domain still answers at its URL, and is done once it doesn't", async () => {
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const { deploymentId } = await run.createSite(loaded);
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		await run.provider().detachDomain(run.spec(loaded));
		const options = removal.options();
		const answer = options.dependencies!.fetch!;
		const asked: (string | null)[] = [];
		let routed = true;
		options.dependencies!.fetch = async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.pathname !== "/_emdash/api/health" || !routed) return answer(input, init);
			asked.push(new Headers(init?.headers).get("authorization"));
			return Response.json({
				success: true,
				data: { product: "emdash", version: "1.6.0", registry: false, deploymentId },
			});
		};

		const waiting = await remove(withoutOtherStorage(loaded), "bakery", options);
		const still = await remove(loaded, "bakery", options);
		routed = false;
		const done = await remove(loaded, "bakery", options);

		for (const outcome of [waiting, still]) {
			expect(outcome.sites[0]).toMatchObject({ status: "waiting", removedAt: expect.any(String) });
			expect(outcome.sites[0]?.steps.slice(-2)).toMatchObject([
				{
					name: "domain",
					status: "waiting",
					detail: expect.stringContaining("https://bakery.example.com still answers as EmDash"),
				},
				{ name: "schedule" },
			]);
		}
		expect(waiting.sites[0]?.next?.join("\n")).toContain("every other public address");
		expect(waiting.sites[0]?.next?.join("\n")).not.toMatch(/delete/i);
		expect(done.sites[0]?.next?.[0]).toContain('Delete the entry "bakery"');
		expect((await run.inspect(loaded)).found.schedule).toBeUndefined();
		expect(done.sites[0]).toMatchObject({ status: "done" });
		expect(asked).toEqual([null, null, null]);
		expect(removal.exports).toHaveLength(1);
	});

	/** An adopted site without a custom domain, with a header stored for it. `answer` stands for its URL's health route. */
	async function withoutDomain(
		answer: (deploymentId: string) => Response,
	): Promise<{ loaded: LoadedFleet; options: RemoveOptions; requests: Headers[] }> {
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const { deploymentId } = await run.createSite(loaded);
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		await run.provider().detachDomain(run.spec(loaded));
		saveCredentials("https://bakery.example.com", {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Access": "gate" },
		});
		const options = removal.options();
		const site = options.dependencies!.fetch!;
		const requests: Headers[] = [];
		options.dependencies!.fetch = async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : input);
			requests.push(new Headers(init?.headers));
			return url.pathname === "/_emdash/api/health" ? answer(deploymentId) : site(input, init);
		};
		return { loaded, options, requests };
	}

	const health = (data: Record<string, unknown> = {}) =>
		Response.json({ success: true, data: { product: "emdash", version: "1.6.0", ...data } });

	it.for<[string, () => Response, string]>([
		["reports no deployment ID", () => health(), "reports no deployment ID"],
		[
			"reports another deployment ID",
			() => health({ deploymentId: "someone-elses" }),
			"reports another deployment ID",
		],
		[
			"answers only with the stored headers",
			() => new Response(null, { status: 302, headers: { location: "https://login.example.com" } }),
			"asked without the headers stored for the site",
		],
	])(
		"refuses an adopted site without a custom domain that %s, and sends no header or token there",
		async ([, answer, reason]) => {
			const { loaded, options, requests } = await withoutDomain(answer);

			await expect(remove(loaded, "bakery", options)).rejects.toMatchObject({
				code: "REMOVE_REFUSED",
				message: expect.stringContaining(reason),
			});

			expect(requests).toHaveLength(1);
			expect(requests[0]?.get("x-access")).toBeNull();
			expect(requests[0]?.get("authorization")).toBeNull();
			expect(removal.exports).toEqual([]);
			expect((await commands.siteDatabase(loaded)).marker).toBeNull();
		},
	);

	it("refuses an adopted site without a custom domain when the provider can't tell which deployment is running, and sends no header or token there", async () => {
		const { loaded, options, requests } = await withoutDomain((deploymentId) =>
			health({ deploymentId }),
		);
		const unknown = withProviderMethods(loaded, (provider) => ({
			async inspect(site) {
				const report = await provider.inspect(site);
				const name = site.names.deployment;
				return { ...report, found: { ...report.found, deployment: { name, id: name } } };
			},
		}));

		await expect(remove(unknown, "bakery", options)).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("the provider can't tell which deployment is running"),
		});

		expect(requests).toHaveLength(1);
		expect(requests[0]?.get("x-access")).toBeNull();
		expect(requests[0]?.get("authorization")).toBeNull();
	});

	it("asks for an adopted site's health without the stored headers in every run, and goes on when a later answer doesn't tell", async () => {
		let gated = false;
		const { loaded, options, requests } = await withoutDomain((deploymentId) =>
			gated
				? new Response(null, { status: 302, headers: { location: "https://login.example.com" } })
				: health({ deploymentId }),
		);

		const first = await remove(loaded, "bakery", options);
		const exporting = requests.length;
		gated = true;
		const second = await remove(loaded, "bakery", options);

		expect(first.sites[0]?.status).toBe("waiting");
		expect(second.sites[0]?.status).toBe("done");
		expect(second.sites[0]?.steps.find((step) => step.name === "domain")).toMatchObject({
			status: "skipped",
			detail: expect.stringContaining("gave no clear answer (HTTP 302)"),
		});
		expect(requests[0]?.get("x-access")).toBeNull();
		expect(requests.slice(exporting).map((sent) => sent.get("x-access"))).toEqual([null]);
	});

	it("finishes a stopped removal of an adopted site whose deployment is gone, whatever answers at its URL", async () => {
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN" } });
		await run.createSite(loaded);
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		run.observed.failNext = "removeSchedule";
		await remove(loaded, "bakery", removal.options());
		await run.provider().deleteResources(run.spec(loaded), ["deployment"]);
		const options = removal.options();
		options.dependencies!.fetch = async () =>
			Response.json({ success: true, data: { product: "emdash", version: "1.6.0" } });

		const result = await remove(withoutOtherStorage(loaded), "bakery", options);

		expect(result.sites[0]?.status).toBe("done");
		const next = result.sites[0]?.next?.join("\n");
		expect(next).not.toContain("deployment");
		expect(next).not.toContain("restore");
	});

	it("doesn't list a deleted database as one that still exists", async () => {
		const original = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		const { database } = run.spec(original).names;
		const moved = run.fleet({
			bakery: { tokenEnv: "SITE_TOKEN", resources: { database: `${database}-copy` } },
		});
		const copied = await run.provider().ensureDatabase(run.spec(moved));
		const db = await run.provider().connectDatabase(run.spec(moved));
		try {
			await runMigrations(db);
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		run.observed.failNext = "removeSchedule";
		const accepting = { acceptDatabase: copied.id };
		await remove(moved, "bakery", removal.options(accepting));
		await run.provider().deleteResources(run.spec(original), ["database"]);

		const asked = await remove(moved, "bakery", removal.options());
		const result = await remove(moved, "bakery", removal.options(accepting));

		expect(asked.sites[0]?.steps.at(-1)?.detail).toContain(
			"which was deleted. The removal is recorded in",
		);
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps[0]?.detail).toContain("is bound to the deleted database");
		expect(result.sites[0]?.next?.join("\n")).not.toContain("Two databases");
		await expect(restore(moved, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			code: "RESTORE_REFUSED",
			message: expect.stringMatching(
				/is bound to the deleted database .* Bind it to .* on the platform, then run/,
			),
		});
	});

	it.each([
		{ users: 1, advice: "deploy the site onto it first" },
		{ users: 0, advice: "has no user, so the site can't be deployed onto it either" },
	])(
		"doesn't offer to export a site whose database was deleted, with $users users in the one found by name",
		async ({ users, advice }) => {
			const original = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
			const { database } = run.spec(original).names;
			const moved = run.fleet({
				bakery: { tokenEnv: "SITE_TOKEN", resources: { database: `${database}-copy` } },
			});
			await run.provider().ensureDatabase(run.spec(moved));
			const db = await run.provider().connectDatabase(run.spec(moved));
			try {
				await runMigrations(db);
				await db
					.insertInto("options")
					.values({ name: "emdash:setup_complete", value: "true" })
					.execute();
				if (users > 0) {
					await db
						.insertInto("users")
						.values({
							id: "user-admin",
							email: "admin@example.com",
							name: null,
							avatar_url: null,
							role: Role.ADMIN,
							email_verified: 1,
							data: null,
						})
						.execute();
				}
			} finally {
				await db.destroy();
			}
			await run.provider().deleteResources(run.spec(original), ["database"]);

			const result = await remove(moved, "bakery", removal.options());

			expect(result.sites[0]?.status).toBe("waiting");
			const detail = result.sites[0]?.steps.at(-1)?.detail;
			expect(detail).toContain(
				"which was deleted. The site can't be exported without its database",
			);
			expect(detail).toContain(advice);
			expect(detail).not.toContain("--accept-database");
		},
	);

	const noConnection = (code: string) => () => {
		throw new TypeError("fetch failed", { cause: Object.assign(new Error(), { code }) });
	};
	const anotherSite = {
		success: true,
		data: { product: "emdash", version: "1.6.0", deploymentId: "another-deployment" },
	};

	it.each<[string, () => Response, string]>([
		["no server is behind it", noConnection("ENOTFOUND"), "isn't attached"],
		["the server takes no connection", noConnection("ECONNREFUSED"), "isn't attached"],
		["nothing is served there", () => new Response(null, { status: 404 }), "isn't attached"],
		["what was there is gone", () => new Response(null, { status: 410 }), "isn't attached"],
		["the connection breaks", noConnection("ECONNRESET"), "no clear answer (ECONNRESET)"],
		["a limit answers", () => new Response(null, { status: 429 }), "no clear answer (HTTP 429)"],
		["a sign-in page answers", () => new Response("<form>"), "no clear answer (HTTP 200)"],
		[
			"another EmDash deployment answers",
			() => Response.json(anotherSite),
			"no clear answer (EmDash with another deployment ID)",
		],
	])("finishes a stopped removal of an adopted site when %s", async (_what, answer, detail) => {
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN" } });
		await run.createSite(loaded);
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		run.observed.failNext = "removeSchedule";
		await remove(loaded, "bakery", removal.options());
		const options = removal.options();
		options.dependencies!.fetch = async () => answer();

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.find((step) => step.name === "domain")).toMatchObject({
			status: "skipped",
			detail: expect.stringContaining(detail),
		});
	});

	it("finishes a removal that stopped at the schedule, when the domain is already detached", async () => {
		const loaded = await provisioned({ bakery: { tokenEnv: "SITE_TOKEN" } });
		run.observed.failNext = "removeSchedule";
		const stopped = await remove(loaded, "bakery", removal.options());
		const between = await run.inspect(loaded);

		const result = await remove(loaded, "bakery", removal.options());

		expect(stopped.sites[0]?.steps.at(-1)).toMatchObject({ name: "schedule", status: "failed" });
		expect(between.found.domain).toBeUndefined();
		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect((await run.inspect(loaded)).found.schedule).toBeUndefined();
		expect(removal.exports).toHaveLength(1);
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
		redact: createRedactor(),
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

	it.skipIf(process.platform === "win32")(
		"writes an export that only the operator can read, also into a directory that others can enter",
		async () => {
			const cli = await stub(
				`import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(process.argv.at(-2) + ".parts");
writeFileSync(process.argv.at(-2), "package");`,
			);
			await chmod(dir, 0o755);
			const output = join(dir, "bakery.emdash");
			const before = process.umask(0o022);
			try {
				await cliExporter(cli).export(exported(output));

				expect((await stat(output)).mode & 0o777).toBe(0o600);
				expect((await stat(`${output}.parts`)).mode & 0o777).toBe(0o700);
				expect(process.umask()).toBe(0o022);
			} finally {
				process.umask(before);
			}
		},
	);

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

	it("hides a secret before it cuts what a failed export printed, so the cut leaves no part of it", async () => {
		const secret = "access-client-secret-0123456789abcdef";
		const cli = await stub(
			`const secret = ${JSON.stringify(secret)};
console.error("Request failed with the header " + secret.slice(0, 20));
console.error("    " + secret.slice(20));
for (const line of ["one", "two", "three", "four"]) console.error(line);
process.exit(1);`,
		);

		const failure = await cliExporter(cli)
			.export({ ...exported(join(dir, "bakery.emdash")), redact: createRedactor([secret]) })
			.catch((error: unknown) => error);

		expect((failure as Error).message).toContain("emdash site export failed");
		expect((failure as Error).message).not.toContain(secret.slice(20));
	});

	it("stops an export that doesn't end, and says so", async () => {
		const cli = await stub(`setInterval(() => {}, 1000);`);

		await expect(
			cliExporter(cli, 300).export(exported(join(dir, "bakery.emdash"))),
		).rejects.toThrow("emdash site export didn't finish within 0.3 seconds and was stopped");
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

	it("takes a credential out of a failed export's JSON error and cuts its long lines", async () => {
		const cli = await stub(
			`console.log(JSON.stringify({ error: { code: "FAILED", message: "sent site-token-4711 " + "x".repeat(5000) } })); process.exit(1);`,
		);
		const failing = cliExporter(cli).export({
			...exported(join(dir, "bakery.emdash")),
			redact: (text) => text.replaceAll("site-token-4711", "[redacted]"),
		});

		const failure = await failing.then(
			() => undefined,
			(error: Error) => error,
		);

		expect(failure?.message).toContain("sent [redacted] xxx");
		expect(failure?.message.length).toBeLessThan(1000);
	});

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

	it("says in both closing lists that the site's other storage wasn't checked when the provider can't name it", async () => {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		const unnamed = withoutOtherStorage(loaded);

		const removed = await remove(unnamed, "bakery", removal.options());
		const restored = await restore(unnamed, "bakery", { env: run.platform.env });

		expect(removed.sites[0]?.status).toBe("done");
		expect(removed.sites[0]?.next).toContain(
			"Look at the deployment's bindings before you delete storage: it wasn't checked whether the deployment is bound to the site's other storage, because the provider couldn't name that storage.",
		);
		expect(restored.sites[0]?.status).toBe("done");
		expect(restored.sites[0]?.next).toEqual([
			"It wasn't checked whether the site's deployment is bound to its other storage, because the provider couldn't name that storage.",
		]);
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

	it("leaves it to the repository's config whether the site moves to the storage found by name", async () => {
		const shared = removal.fleet();
		await provision(shared, "bakery", commands.options());
		await remove(shared, "bakery", removal.options());
		const loaded = run.fleet({ bakery: { tokenEnv: "SITE_TOKEN", layout: "repo" } });
		const site = run.spec(loaded);
		const provider = run.provider();
		await provider.deleteResources(site, ["sessionStore"]);
		const store = await provider.ensureSessionStore(site);

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.next?.at(-1)).toBe(
			`The site's deployment isn't bound to the session store ${store!.name}, which was found by name. If the site should run on it, bind it in the repository's config and run its deploy pipeline, or name the one the site runs on under resources in its entry.`,
		);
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
