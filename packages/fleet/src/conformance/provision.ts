import { join } from "node:path";

import { runMigrations } from "emdash/db";
import { generateEncryptionKey } from "emdash/internal/config/secrets";
import { runSetup } from "emdash/internal/setup";
import { defaultSeed } from "emdash/seed";
import { expect, it } from "vitest";

import { FleetUsageError } from "../errors.js";
import {
	otherStorageName,
	type BuildInfo,
	type FleetProvider,
	type ProviderContext,
	type ResourceRef,
	type SiteSpec,
} from "../provider.js";
import { ENCRYPTION_KEY_SECRET, provision } from "../provision.js";
import { ADMIN, statuses, type CommandRun } from "./commands.js";
import { OTHER_STORAGE, type ConformanceRun, type Operation } from "./harness.js";
import { FIXTURE_VERSION } from "./project.js";

const ENCRYPTION_KEY_PATTERN = /^emdash_enc_v1_/;

type CreateStorage = (
	provider: FleetProvider,
	site: SiteSpec,
	build: BuildInfo,
) => Promise<ResourceRef | ResourceRef[] | null>;

/** The provider, with `then` run once after its first `inspect` has answered. */
function afterFirstInspect(provider: FleetProvider, then: () => Promise<unknown>): FleetProvider {
	let pending: (() => Promise<unknown>) | undefined = then;
	const wrap = (target: FleetProvider): FleetProvider =>
		new Proxy(target, {
			get(inner, property) {
				if (property === "withContext") {
					return (context: ProviderContext) => wrap(inner.withContext(context));
				}
				if (property !== "inspect") return Reflect.get(inner, property, inner);
				return async (site: SiteSpec) => {
					const report = await inner.inspect(site);
					const run = pending;
					pending = undefined;
					await run?.();
					return report;
				};
			},
		});
	return wrap(provider);
}

/** `provision` for the `shared` layout, from nothing and after each way a run can stop. */
export function provisionTests(run: ConformanceRun, commands: CommandRun): void {
	it("provisions a site from nothing, with setup complete before the site answers", async () => {
		const loaded = run.fleet();

		const result = await provision(loaded, "bakery", commands.options());

		const [site] = result.sites;
		expect(site?.error).toBeUndefined();
		expect(site?.status).toBe("done");
		expect(site?.version).toBe(FIXTURE_VERSION);
		expect(site?.steps.map((step) => step.name)).toEqual([
			"limits",
			"database",
			"media",
			"sessions",
			"storage",
			"config",
			"migrate",
			"setup",
			"deploy",
			"schedule",
			"domain",
			"health",
			"sign-in-link",
		]);
		const state = await commands.siteDatabase(loaded);
		expect(state.setupComplete).toBe(true);
		expect(state.marker).toEqual({ fleet: "conformance", key: "bakery", origin: "provisioned" });
		expect(state.users).toEqual([
			{ id: expect.any(String), email: ADMIN, isAdmin: true, signedIn: false },
		]);
		expect((await run.inspect(loaded)).found.deployment?.id).toBe(site?.deploymentId);
		expect(site?.signInLink).toContain(
			`${new URL(run.platform.siteUrl("bakery")).origin}/_emdash/`,
		);
	});

	it("waits while a provisioned site's traffic is split, and changes nothing", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		await run.provider().detachDomain(run.spec(loaded));
		await run.platform.splitDeployment(run.spec(loaded));
		const calls = run.observed.calls.length;

		const result = await provision(loaded, "bakery", commands.options());

		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({
			status: "waiting",
			detail: expect.stringContaining("Finish or roll back"),
		});
		const asked = run.observed.calls.slice(calls);
		expect(asked).not.toContain("deploy");
		expect(asked).not.toContain("attachDomain");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
	});

	it("completes setup before the site gets its domain", async () => {
		const loaded = run.fleet();
		run.observed.failNext = "attachDomain";

		const result = await provision(loaded, "bakery", commands.options());

		expect(statuses(result.sites[0]!).domain).toBe("failed");
		const state = await commands.siteDatabase(loaded);
		expect(state.setupComplete).toBe(true);
		expect(state.users).toHaveLength(1);
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
	});

	it("leaves the database of a deployed site to deploy", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		commands.dependencies.migrator = {
			status: async () => {
				throw new Error("the migrations were read");
			},
			apply: async () => {
				throw new Error("the migrations were applied");
			},
			check: async () => {
				throw new Error("the migrations were checked");
			},
		};

		const again = await provision(loaded, "bakery", commands.options());

		expect(again.sites[0]?.error).toBeUndefined();
		expect(statuses(again.sites[0]!).migrate).toBe("skipped");
	});

	it("sends no second key when another run deployed the site meanwhile", async () => {
		const loaded = run.fleet();
		const migrator = commands.dependencies.migrator!;
		const other = commands.options();
		let raced = false;

		const result = await provision(
			loaded,
			"bakery",
			commands.options({
				dependencies: {
					...commands.dependencies,
					migrator: {
						async status(migration) {
							if (!raced) {
								raced = true;
								await provision(loaded, "bakery", other);
							}
							return migrator.status(migration);
						},
						apply: (migration, state) => migrator.apply(migration, state),
						check: (migration) => migrator.check(migration),
					},
				},
			}),
		);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(statuses(result.sites[0]!).deploy).toBe("skipped");
		expect(
			run.observed.deploySecrets.filter((secrets) => secrets?.[ENCRYPTION_KEY_SECRET]),
		).toHaveLength(1);
	});

	it("creates the Admin before the deploy when setup ended without one", async () => {
		const loaded = run.fleet();
		const provider = run.provider();
		await provider.ensureDatabase(run.spec(loaded));
		const db = await provider.connectDatabase(run.spec(loaded));
		try {
			await runMigrations(db);
			await db
				.insertInto("options")
				.values([
					{
						name: "emdash:fleet",
						value: JSON.stringify({ fleet: "conformance", key: "bakery", origin: "provisioned" }),
					},
					{ name: "emdash:setup_complete", value: "true" },
				])
				.execute();
		} finally {
			await db.destroy();
		}

		await expect(
			provision(loaded, "bakery", commands.options({ admin: undefined })),
		).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
		run.observed.failNext = "deploy";
		const result = await provision(loaded, "bakery", commands.options({ externalAuth: true }));

		expect(statuses(result.sites[0]!)).toMatchObject({ setup: "done", deploy: "failed" });
		expect((await commands.siteDatabase(loaded)).users).toMatchObject([
			{ email: ADMIN, isAdmin: true },
		]);
	});

	it("stops before creating anything at a database with another application's tables", async () => {
		const loaded = run.fleet();
		const provider = run.provider();
		await provider.ensureDatabase(run.spec(loaded));
		const db = await provider.connectDatabase(run.spec(loaded));
		try {
			await db.schema.createTable("invoices").addColumn("id", "text").execute();
		} finally {
			await db.destroy();
		}

		await expect(provision(loaded, "bakery", commands.options())).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
		});
		expect(run.observed.created).toEqual([]);
	});

	it("stops before creating anything at a deployment that exists without the site's database", async () => {
		const loaded = run.fleet();
		await run.createSite(loaded);
		await run
			.provider()
			.deleteResources(run.spec(loaded), [
				"otherStorage",
				"sessionStore",
				"mediaStorage",
				"database",
			]);

		await expect(provision(loaded, "bakery", commands.options())).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
			message: expect.stringContaining("Pick another key, or rename or delete what's there."),
		});
		expect(run.observed.created).toEqual([]);
		expect((await run.inspect(loaded)).found.database).toBeUndefined();
	});

	it("stops before creating anything at a deployment that runs on another database than the site's", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(loaded);
		const other = await run.provider().ensureDatabase(run.spec(loaded, "corner"));
		const renamed = run.fleet({ bakery: { resources: { database: other.name } } });

		await expect(provision(renamed, "bakery", commands.options())).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
			message: expect.stringContaining("under `resources.database` in the site's entry"),
		});
		expect(run.observed.created).toEqual([]);
	});

	it("stops at a deployment whose database was deleted, and doesn't advise naming that one", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(loaded);
		await run.provider().deleteResources(run.spec(loaded), ["database"]);
		const other = await run.provider().ensureDatabase(run.spec(loaded, "corner"));
		const renamed = run.fleet({ bakery: { resources: { database: other.name } } });

		const stopped = provision(renamed, "bakery", commands.options());

		await expect(stopped).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
			message: expect.stringContaining("is bound to the deleted database"),
		});
		await expect(stopped).rejects.not.toMatchObject({
			message: expect.stringContaining("resources.database"),
		});
	});

	it.for<[string, CreateStorage]>([
		["media storage", (provider, site) => provider.ensureMediaStorage(site)],
		["a session store", (provider, site) => provider.ensureSessionStore(site)],
		["other storage", (provider, site, build) => provider.ensureOtherStorage(site, build)],
	])(
		"stops before creating anything at %s that exists without the site's database",
		async ([, create], { skip }) => {
			const loaded = run.fleet();
			const [existing] = [await create(run.provider(), run.spec(loaded), run.build)].flat();
			if (!existing) return skip();

			await expect(provision(loaded, "bakery", commands.options())).rejects.toMatchObject({
				code: "SITE_NOT_OWNED",
				message: expect.stringContaining(`${existing.name} but no database`),
			});
			expect(run.observed.created).toEqual([]);
			expect((await run.inspect(loaded)).found.database).toBeUndefined();
		},
	);

	it("takes storage for the site's own when another run has created the database meanwhile", async () => {
		const loaded = run.fleet();
		const site = run.spec(loaded);
		await run.provider().ensureMediaStorage(site);
		const racing = {
			...loaded,
			provider: afterFirstInspect(loaded.provider!, () => run.provider().ensureDatabase(site)),
		};

		const result = await provision(racing, "bakery", commands.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
	});

	it("uses storage that the entry names, although the site has no database yet", async () => {
		const loaded = run.fleet({
			bakery: {
				resources: {
					mediaStorage: "shared-media",
					sessionStore: "shared-sessions",
					otherStorage: { [OTHER_STORAGE]: "shared-cache" },
				},
			},
		});
		const site = run.spec(loaded);
		const provider = run.provider();
		await provider.ensureMediaStorage(site);
		await provider.ensureSessionStore(site);
		await provider.ensureOtherStorage(site, run.build);

		const result = await provision(loaded, "bakery", commands.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(run.observed.created.map((ref) => ref.kind)).toEqual(
			expect.not.arrayContaining(["mediaStorage", "sessionStore", "otherStorage"]),
		);
	});

	it("fails before creating anything when a binding would get another site's resource", async () => {
		const neighbour = `bakery-${OTHER_STORAGE.toLowerCase()}`;
		const loaded = run.fleet({ bakery: {}, [neighbour]: {} });

		const result = await provision(loaded, "bakery", commands.options());

		expect(result.sites[0]?.error?.code).toBe("NAME_CONFLICT");
		expect(statuses(result.sites[0]!).storage).toBe("failed");
		expect(run.observed.created).toEqual([]);
		expect((await run.inspect(loaded)).found.database).toBeUndefined();
	});

	it("creates nothing and sends no key on a second run", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		const created = run.observed.created.length;
		const deploys = run.observed.deploySecrets.length;

		const second = await provision(loaded, "bakery", commands.options({ admin: undefined }));

		expect(second.sites[0]?.status).toBe("done");
		expect(statuses(second.sites[0]!).domain).toBe("skipped");
		expect(run.observed.calls.filter((call) => call === "attachDomain")).toHaveLength(1);
		expect(run.observed.created).toHaveLength(created);
		expect(run.observed.deploySecrets).toHaveLength(deploys);
		expect((await commands.siteDatabase(loaded)).users).toHaveLength(1);
	});

	it.each<Operation>([
		"inspect",
		"checkLimits",
		"ensureDatabase",
		"ensureMediaStorage",
		"ensureSessionStore",
		"ensureOtherStorage",
		"writeDeployConfig",
		"migrationTarget",
		"connectDatabase",
		"connectMediaStorage",
		"deploy",
		"ensureSchedule",
		"attachDomain",
	])("finishes on a second run after %s failed", async (operation) => {
		const loaded = run.fleet();
		run.observed.failNext = operation;

		const first = await provision(loaded, "bakery", commands.options());
		expect(first.sites[0]?.status).toBe("failed");
		expect(first.sites[0]?.error?.message).toContain(`injected failure in ${operation}`);

		const second = await provision(loaded, "bakery", commands.options());
		expect(second.sites[0]?.error).toBeUndefined();
		expect(second.sites[0]?.status).toBe("done");
		const names = run.observed.created.map((ref) => `${ref.kind} ${ref.name}`);
		expect(new Set(names).size).toBe(names.length);
		expect(run.observed.deploySecrets.filter(Boolean)).toHaveLength(1);
		expect((await commands.siteDatabase(loaded)).users).toHaveLength(1);
	});

	it("finishes on a second run after the migrations failed", async () => {
		const loaded = run.fleet();
		const migrator = commands.dependencies.migrator!;
		let fail = true;
		commands.dependencies.migrator = {
			status: (migration) => migrator.status(migration),
			apply(migration, state) {
				if (!fail) return migrator.apply(migration, state);
				fail = false;
				throw new Error("migration lock held");
			},
			check: (migration) => migrator.check(migration),
		};

		const first = await provision(loaded, "bakery", commands.options());
		expect(statuses(first.sites[0]!).migrate).toBe("failed");
		expect(run.observed.calls).not.toContain("deploy");

		const second = await provision(loaded, "bakery", commands.options());
		expect(second.sites[0]?.status).toBe("done");
	});

	it("fails the site when it doesn't report the new deployment in time", async () => {
		const loaded = run.fleet();
		commands.dependencies.fetch = async () => Response.json({ success: false }, { status: 404 });

		const result = await provision(loaded, "bakery", commands.options({ healthTimeoutMs: 0 }));

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!).health).toBe("failed");
		expect(result.sites[0]?.signInLink).toBeUndefined();
	});

	it("gives one site to two runs at once", async () => {
		const loaded = run.fleet();

		await Promise.all([
			provision(loaded, "bakery", commands.options()),
			provision(loaded, "bakery", commands.options()),
		]);
		const settled = await provision(loaded, "bakery", commands.options());

		expect(settled.sites[0]?.error).toBeUndefined();
		expect(settled.sites[0]?.status).toBe("done");
		const names = run.observed.created
			.filter((ref) => ref.kind !== "schedule")
			.map((ref) => `${ref.kind} ${ref.name}`);
		expect(new Set(names).size).toBe(names.length);
		expect((await commands.siteDatabase(loaded)).users).toHaveLength(1);
	});

	it("stops before creating anything when the database belongs to another fleet", async () => {
		await provision(run.fleet(), "bakery", commands.options());
		const other = run.fleet({ bakery: {} }, "another-agency");
		const created = run.observed.created.length;

		await expect(provision(other, "bakery", commands.options())).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
			message: expect.stringContaining('the fleet "conformance"'),
		});
		expect(run.observed.created).toHaveLength(created);
		expect((await commands.siteDatabase(other)).marker).toMatchObject({ fleet: "conformance" });
	});

	it("stops when the database belongs to another site of the fleet, whose entry is gone", async () => {
		const first = run.fleet();
		await provision(first, "bakery", commands.options());
		const loaded = run.fleet({
			corner: { resources: { database: run.spec(first).names.database } },
		});

		await expect(provision(loaded, "corner", commands.options())).rejects.toMatchObject({
			code: "SITE_NOT_OWNED",
			message: expect.stringContaining('the site "bakery"'),
		});
	});

	it("stops at a database whose site was set up without the fleet", async () => {
		const loaded = run.fleet();
		const bound = run.platform.provider.withContext(run.context());
		await bound.ensureDatabase(run.spec(loaded));
		await commands.dependencies.migrator!.apply(
			{
				site: run.spec(loaded),
				projectDir: join(run.root, "site"),
				target: [],
				env: {},
				redact: (text) => text,
			},
			{ pending: 1, names: [] },
		);
		const db = await bound.connectDatabase(run.spec(loaded));
		await runSetup(db, {
			site: {
				seed: defaultSeed,
				siteUrl: run.platform.siteUrl("bakery"),
				title: "Someone's site",
				includeContent: false,
				externalAuth: false,
			},
			admin: { email: "someone@example.com" },
		});
		await db.destroy();

		const stopped = provision(loaded, "bakery", commands.options());

		await expect(stopped).rejects.toBeInstanceOf(FleetUsageError);
		await expect(stopped).rejects.toMatchObject({
			message: expect.stringContaining("or adopt the site"),
		});
		const state = await commands.siteDatabase(loaded);
		expect(state.marker).toBeNull();
		expect(state.users.map((user) => user.email)).toEqual(["someone@example.com"]);
	});

	it("gives a new site the key from the variable its entry names, once", async () => {
		const key = generateEncryptionKey();
		const loaded = run.fleet({ bakery: { encryptionKeyEnv: "BAKERY_KEY" } });
		const env = { ...run.platform.env, BAKERY_KEY: key };

		const first = await provision(loaded, "bakery", commands.options({ env }));
		expect(first.sites[0]?.status).toBe("done");
		expect(run.observed.deploySecrets).toEqual([{ [ENCRYPTION_KEY_SECRET]: key }]);
		expect(JSON.stringify(first)).not.toContain(key);

		// Once the site has its key, the variable is no longer read.
		const second = await provision(loaded, "bakery", commands.options({ env: run.platform.env }));
		expect(second.sites[0]?.status).toBe("done");
		expect(run.observed.deploySecrets).toHaveLength(1);
	});

	it.each([
		["empty", ""],
		["malformed", "emdash_enc_v1_tooshort"],
		["two keys", `${generateEncryptionKey()},${generateEncryptionKey()}`],
	])("stops before creating anything when the key variable is %s", async (_case, value) => {
		const loaded = run.fleet({ bakery: { encryptionKeyEnv: "BAKERY_KEY" } });

		await expect(
			provision(
				loaded,
				"bakery",
				commands.options({ env: { ...run.platform.env, BAKERY_KEY: value } }),
			),
		).rejects.toMatchObject({ code: "ENCRYPTION_KEY_INVALID" });
		expect(run.observed.created).toEqual([]);
		expect((await run.inspect(loaded)).found).toEqual({});
	});

	it("generates a key for a site whose entry names no variable", async () => {
		await provision(run.fleet(), "bakery", commands.options());

		expect(run.observed.deploySecrets).toHaveLength(1);
		expect(run.observed.deploySecrets[0]?.[ENCRYPTION_KEY_SECRET]).toMatch(ENCRYPTION_KEY_PATTERN);
		expect(
			await run.platform.provider.withContext(run.context()).listSecretNames(run.spec(run.fleet())),
		).toContain(ENCRYPTION_KEY_SECRET);
	});

	it("gives another storage binding a resource per site, unless the sites share it", async () => {
		const loaded = run.fleet({ bakery: {}, corner: { sharedBindings: [OTHER_STORAGE] } });

		const bakery = await provision(loaded, "bakery", commands.options());
		expect(bakery.sites[0]?.error).toBeUndefined();
		expect(run.observed.created.filter((ref) => ref.kind === "otherStorage")).toEqual([
			expect.objectContaining({
				binding: OTHER_STORAGE,
				name: otherStorageName(run.spec(loaded), OTHER_STORAGE),
				created: true,
			}),
		]);

		run.observed.created.length = 0;
		await provision(loaded, "corner", commands.options());
		expect(run.observed.created.filter((ref) => ref.kind === "otherStorage")).toEqual([]);
	});

	it("names the deployment it would wait for in the dry run of a finished site, not the build's version", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());

		const planned = await provision(loaded, "bakery", commands.options({ dryRun: true }));

		const health = planned.sites[0]?.steps.find((step) => step.name === "health");
		expect(health?.detail).toContain(" to report deployment ");
		expect(planned.sites[0]).not.toHaveProperty("version");
	});

	it("changes nothing in a dry run and prints no credential", async () => {
		const loaded = run.fleet();
		const lines: string[] = [];

		const result = await provision(
			loaded,
			"bakery",
			commands.options({ dryRun: true, log: (line) => lines.push(line) }),
		);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("skipped");
		expect(result.sites[0]?.version).toBe(FIXTURE_VERSION);
		expect((await run.inspect(loaded)).found).toEqual({});
		expect(lines.join("\n")).toContain(run.spec(loaded).names.database);
		const printed = `${lines.join("\n")}\n${JSON.stringify(result)}`;
		for (const variable of run.platform.provider.credentialEnv) {
			expect(printed).not.toContain(run.platform.env[variable]);
		}
		expect(printed).not.toContain("emdash_enc_v1_");
	});

	it("waits for a person when the sign-in link isn't asked for, and issues one on the next run", async () => {
		const loaded = run.fleet();

		const first = await provision(loaded, "bakery", commands.options({ signInLink: false }));
		expect(first.sites[0]?.status).toBe("waiting");
		expect(first.sites[0]?.signInLink).toBeUndefined();

		const second = await provision(loaded, "bakery", commands.options({ admin: undefined }));
		expect(second.sites[0]?.status).toBe("done");
		expect(second.sites[0]?.signInLink).toBeDefined();
	});

	it("fails a site at its schedule when the platform has none left, without a public URL", async (test) => {
		if (!run.platform.exhaustSchedules) return test.skip();
		const loaded = run.fleet();
		await run.platform.exhaustSchedules();

		const result = await provision(loaded, "bakery", commands.options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(result.sites[0]?.error?.code).toBe("SCHEDULE_LIMIT");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
	});
}
