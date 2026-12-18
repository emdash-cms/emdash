import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Role } from "@emdash-cms/auth";
import type { Database } from "emdash";
import type { Kysely } from "kysely";
import { expect, it } from "vitest";

import { FleetProviderError, otherStorageName, type SiteSpec } from "../provider.js";
import { provision } from "../provision.js";
import { abandon, reconcile } from "../reconcile.js";
import type { CommandRun } from "./commands.js";
import { OTHER_STORAGE, type ConformanceRun } from "./harness.js";
import { FIXTURE_VERSION } from "./project.js";

const REMOVED_AT = "2026-11-20T10:00:00.000Z";

function markRemoved(db: Kysely<Database>, fleet: string, key: string) {
	return db
		.updateTable("options")
		.set({ value: JSON.stringify({ fleet, key, origin: "provisioned", removedAt: REMOVED_AT }) })
		.where("name", "=", "emdash:fleet")
		.execute();
}

/** `reconcile` and `reconcile --abandon`. */
export function reconcileTests(run: ConformanceRun, commands: CommandRun): void {
	it("lets reconcile finish a site whose provisioning stopped after setup", async () => {
		const loaded = run.fleet();
		run.observed.failNext = "deploy";
		await provision(loaded, "bakery", commands.options());

		const result = await reconcile(loaded, {
			select: { sites: ["bakery"] },
			signInLink: true,
			healthTimeoutMs: 1000,
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect((await run.inspect(loaded)).missing).toEqual([]);
	});

	it("lets reconcile create a deployed site's missing other storage, and says to deploy the site", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		await run.provider().deleteResources(run.spec(loaded), ["otherStorage"]);
		run.observed.calls.length = 0;

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { message: expect.stringContaining('Run `deploy` for "bakery"') },
		});
		expect(result.sites[0]?.steps.find((step) => step.name === "storage")?.status).toBe("done");
		expect((await run.inspect(loaded)).missing).not.toContain("otherStorage");
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("doesn't let reconcile finish a site with a build of another emdash than the tool runs", async () => {
		const loaded = run.fleet();
		run.observed.failNext = "deploy";
		await provision(loaded, "bakery", commands.options());
		const manifestPath = join(run.build.projectDir, ".emdash", "migrations.json");
		const manifest = await readFile(manifestPath, "utf8");
		await writeFile(manifestPath, manifest.replace(FIXTURE_VERSION, "0.9.0-other"));
		const created = run.observed.created.length;
		run.observed.calls.length = 0;

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "EMDASH_VERSION_MISMATCH" },
		});
		expect(run.observed.created).toHaveLength(created);
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("doesn't let reconcile create anything for a site without a marker", async () => {
		const loaded = run.fleet();
		run.observed.failNext = "migrationTarget";
		await provision(loaded, "bakery", commands.options());
		const created = run.observed.created.length;

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.status).toBe("waiting");
		expect(run.observed.created).toHaveLength(created);
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("waits for the Admin's email when setup stopped before the site had its Admin", async () => {
		const loaded = run.fleet();
		run.observed.failNext = "connectMediaStorage";
		await provision(loaded, "bakery", commands.options());
		const created = run.observed.created.length;

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps[0]?.detail).toContain("provision bakery --admin");
		expect(run.observed.created).toHaveLength(created);
	});

	it("changes nothing on a site that is complete, and issues no sign-in link", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		run.observed.calls.length = 0;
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

		const result = await reconcile(loaded, {
			select: { all: true },
			signInLink: true,
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.signInLink).toBeUndefined();
		expect(run.observed.calls).not.toContain("ensureDatabase");
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("doesn't let reconcile call a site complete when the provider can't tell its other storage", async () => {
		await provision(run.fleet(), "bakery", commands.options());
		const neighbour = `bakery-${OTHER_STORAGE.toLowerCase()}`;
		const loaded = run.fleet({ bakery: {}, [neighbour]: {} });
		expect((await run.inspect(loaded, "bakery")).otherStorage).toBeUndefined();

		const result = await reconcile(loaded, {
			select: { sites: ["bakery"] },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]).toMatchObject({ status: "failed", error: { code: "NAME_CONFLICT" } });
	});

	it("starts no further site after the platform refused a request for its rate", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await provision(loaded, "bakery", commands.options());
		await provision(loaded, "corner", commands.options());
		run.observed.calls.length = 0;
		run.observed.failNext = "inspect";
		run.observed.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.", {
			retryAfterSeconds: 30,
		});

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites.map((site) => [site.key, site.status, site.error?.code])).toEqual([
			["bakery", "failed", "RATE_LIMITED"],
			["corner", "skipped", undefined],
		]);
		expect(result.unnamedIncomplete).toBeDefined();
		expect(run.observed.calls).toEqual(["inspect"]);
	});

	it("reports an adopted site whose schedule is missing, and creates nothing for it", async (test) => {
		const loaded = run.fleet();
		await run.createSite(loaded);
		const db = await run.provider().connectDatabase(run.spec(loaded));
		await db
			.insertInto("options")
			.values({ name: "emdash:setup_complete", value: "true" })
			.execute();
		await db.destroy();
		const options = {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		};

		expect((await reconcile(loaded, options)).sites[0]?.status).toBe("done");
		if ((await run.inspect(loaded)).found.schedule === undefined) {
			test.skip("the platform has no schedules");
			return;
		}
		await run.provider().removeSchedule(run.spec(loaded));
		const result = await reconcile(loaded, options);

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "RESOURCE_MISSING", message: expect.stringContaining("schedule") },
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect((await run.inspect(loaded)).found.schedule).toBeUndefined();
	});

	const withMarker = (value: unknown) => async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.updateTable("options")
				.set({ value: JSON.stringify(value) })
				.where("name", "=", "emdash:fleet")
				.execute();
		} finally {
			await db.destroy();
		}
	};
	const notOwned: [reason: string, prepare: () => Promise<void>][] = [
		[
			"holds tables that aren't an EmDash site's",
			async () => {
				const loaded = run.fleet();
				const provider = run.provider();
				await provider.ensureDatabase(run.spec(loaded));
				const db = await provider.connectDatabase(run.spec(loaded));
				try {
					await db.schema.createTable("invoices").addColumn("id", "text").execute();
				} finally {
					await db.destroy();
				}
			},
		],
		["holds a fleet marker this version can't read", withMarker({ fleet: 7 })],
		[
			'belongs to the fleet "another-agency"',
			withMarker({ fleet: "another-agency", key: "bakery", origin: "adopted" }),
		],
	];

	it.each(notOwned)(
		"fails a site whose database %s, and changes nothing",
		async (reason, prepare) => {
			await prepare();
			const created = run.observed.created.length;
			run.observed.calls.length = 0;

			const result = await reconcile(run.fleet(), {
				select: { all: true },
				env: run.platform.env,
				dependencies: commands.dependencies,
			});

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: { code: "SITE_NOT_OWNED", message: expect.stringContaining(reason) },
			});
			expect(run.observed.created).toHaveLength(created);
			expect(run.observed.calls).not.toContain("deploy");
		},
	);

	it.for([
		["media storage", (site: SiteSpec) => run.provider().ensureMediaStorage(site)],
		["other storage", (site: SiteSpec) => run.provider().ensureOtherStorage(site, run.build)],
	] as const)(
		"fails a site whose %s exists without its database, and creates nothing",
		async ([, create], { skip }) => {
			const loaded = run.fleet();
			const [existing] = [await create(run.spec(loaded))].flat();
			if (!existing) return skip();

			const result = await reconcile(loaded, {
				select: { all: true },
				env: run.platform.env,
				dependencies: commands.dependencies,
			});

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: { code: "DATABASE_MISSING" },
			});
			expect(run.observed.created).toEqual([]);
		},
	);

	it("skips a site that has nothing yet but storage that its entry names", async () => {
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

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("skipped");
		expect(run.observed.created).toEqual([]);
	});

	it("skips a removed site, and marks a removed site that no entry names", async () => {
		const both = run.fleet({ bakery: {}, corner: {} });
		await provision(both, "bakery", commands.options());
		await provision(both, "corner", commands.options());
		await Promise.all(
			["bakery", "corner"].map(async (key) => {
				const db = await run.provider().connectDatabase(run.spec(both, key));
				try {
					await markRemoved(db, both.name, key);
				} finally {
					await db.destroy();
				}
			}),
		);
		const loaded = run.fleet();
		await run.provider().deleteResources(run.spec(loaded), ["domain", "schedule"]);
		run.observed.calls.length = 0;

		const result = await reconcile(loaded, {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.sites[0]?.status).toBe("skipped");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
		expect(result.unnamed).toEqual([{ key: "corner", fleet: both.name, removedAt: REMOVED_AT }]);
	});

	it("says the list of unnamed resources is incomplete after a refused request", async () => {
		await provision(run.fleet({ bakery: {}, corner: {} }), "corner", commands.options());
		run.observed.failNext = "connectDatabase";
		run.observed.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.");

		const result = await reconcile(run.fleet({ bakery: {} }), {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.unnamed).toEqual([]);
		expect(result.unnamedIncomplete).toContain("The platform refused it.");
	});

	it("lists the sites that no entry names", async () => {
		await provision(run.fleet({ bakery: {}, corner: {} }), "corner", commands.options());

		const result = await reconcile(run.fleet({ bakery: {} }), {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.unnamed).toEqual([{ key: "corner", fleet: "conformance" }]);
	});

	it("doesn't list a site whose resources an entry names under another key", async () => {
		const existing = run.fleet({ blog: {} });
		await run.createSite(existing, "blog");
		const { names } = run.spec(existing, "blog");

		const result = await reconcile(
			run.fleet({ bakery: { resources: { worker: names.deployment, database: names.database } } }),
			{ select: { all: true }, env: run.platform.env, dependencies: commands.dependencies },
		);

		expect(result.unnamedIncomplete).toBeUndefined();
		expect(result.unnamed).toEqual([]);
	});

	it("says why it doesn't know an unnamed site's marker, and doesn't call it unmarked", async () => {
		const both = run.fleet({ bakery: {}, corner: {}, harbour: {} });
		await provision(both, "corner", commands.options());
		await provision(both, "harbour", commands.options());
		const db = await run.provider().connectDatabase(run.spec(both, "harbour"));
		await db
			.updateTable("options")
			.set({ value: JSON.stringify({ fleet: 7 }) })
			.where("name", "=", "emdash:fleet")
			.execute();
		await db.destroy();
		run.observed.failNext = "connectDatabase";
		run.observed.failure = new Error("The database can't be read.");

		const result = await reconcile(run.fleet({ bakery: {} }), {
			select: { all: true },
			env: run.platform.env,
			dependencies: commands.dependencies,
		});

		expect(result.unnamed).toEqual([
			{ key: "corner", markerUnknown: "The database can't be read." },
			{ key: "harbour", markerUnknown: "the database holds a marker this version can't read" },
		]);
	});

	it("abandons a provisioning nobody has used, after the confirmation", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		const asked: string[][] = [];

		const declined = await abandon(loaded, "bakery", {
			env: run.platform.env,
			confirm: async (resources) => {
				asked.push(resources);
				return false;
			},
		});
		expect(declined.sites[0]?.status).toBe("skipped");
		expect((await run.inspect(loaded)).missing).toEqual([]);

		const result = await abandon(loaded, "bakery", {
			env: run.platform.env,
			confirm: async () => true,
		});
		const otherStorage = otherStorageName(run.spec(loaded), OTHER_STORAGE);
		expect(result.sites[0]?.status).toBe("done");
		expect(asked[0]).toEqual(
			expect.arrayContaining([
				`database ${run.spec(loaded).names.database}`,
				`otherStorage ${otherStorage}`,
			]),
		);
		expect(result.sites[0]?.steps.at(-1)?.detail).toContain(otherStorage);
		const after = await run.inspect(loaded);
		expect(after.found).toEqual({});
		expect(after.otherStorage).toEqual([]);
	});

	it("reports a rate limit while it deletes under the provider's code", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		run.observed.failNext = "deleteResources";
		run.observed.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.");

		const result = await abandon(loaded, "bakery", {
			env: run.platform.env,
			confirm: async () => true,
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "RATE_LIMITED", message: "The platform refused it." },
		});
	});

	it("keeps the storage that the entry names when it abandons a site", async () => {
		const loaded = run.fleet({
			bakery: {
				resources: {
					mediaStorage: "shared-media",
					sessionStore: "shared-sessions",
					otherStorage: { [OTHER_STORAGE]: "shared-cache" },
				},
			},
		});
		await provision(loaded, "bakery", commands.options());
		const sessions = (await run.inspect(loaded)).found.sessionStore !== undefined;
		const asked: { resources: string[]; kept: string[] }[] = [];

		const result = await abandon(loaded, "bakery", {
			env: run.platform.env,
			confirm: async (resources, kept) => {
				asked.push({ resources, kept });
				return true;
			},
		});

		const named = [
			"otherStorage shared-cache",
			...(sessions ? ["sessionStore shared-sessions"] : []),
			"mediaStorage shared-media",
		];
		expect(result.sites[0]?.status).toBe("done");
		expect(asked[0]?.kept).toEqual(named);
		expect(asked[0]?.resources).toContain(`database ${run.spec(loaded).names.database}`);
		expect(asked[0]?.resources.filter((resource) => named.includes(resource))).toEqual([]);
		expect(result.sites[0]?.steps.at(-1)?.detail).toContain("kept otherStorage shared-cache");
		const after = await run.inspect(loaded);
		expect(Object.keys(after.found).toSorted()).toEqual(
			sessions ? ["mediaStorage", "sessionStore"] : ["mediaStorage"],
		);
		expect(after.otherStorage?.map((storage) => storage.name)).toEqual(["shared-cache"]);
	});

	const refusals: [reason: string, change: (db: Kysely<Database>) => Promise<unknown>][] = [
		[
			"its Admin has signed in",
			(db) => db.updateTable("users").set({ last_login_at: "2026-11-28T09:00:00.000Z" }).execute(),
		],
		[
			"its Admin has registered a passkey",
			async (db) => {
				const admin = await db.selectFrom("users").select("id").executeTakeFirstOrThrow();
				await db
					.insertInto("credentials")
					.values({
						id: "credential-1",
						user_id: admin.id,
						public_key: new Uint8Array([1, 2, 3]),
						algorithm: -7,
						counter: 0,
						device_type: "multiDevice",
						backed_up: 1,
						transports: null,
						name: null,
					})
					.execute();
			},
		],
		[
			"the site has users besides its first Admin",
			async (db) => {
				const admin = await db.selectFrom("users").selectAll().executeTakeFirstOrThrow();
				await db
					.insertInto("users")
					.values({ ...admin, id: "user-editor", email: "editor@example.com", role: Role.EDITOR })
					.execute();
			},
		],
		["the site was removed", (db) => markRemoved(db, "conformance", "bakery")],
	];

	it.each(refusals)("refuses to abandon a site when %s", async (reason, change) => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await change(db);
		} finally {
			await db.destroy();
		}
		let asked = false;

		await expect(
			abandon(loaded, "bakery", {
				env: run.platform.env,
				confirm: async () => {
					asked = true;
					return true;
				},
			}),
		).rejects.toMatchObject({ code: "ABANDON_REFUSED", message: expect.stringContaining(reason) });
		expect(asked).toBe(false);
		expect((await run.inspect(loaded)).missing).toEqual([]);
	});

	it("refuses to abandon a site whose Admin signed in while the question was open", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());

		await expect(
			abandon(loaded, "bakery", {
				env: run.platform.env,
				confirm: async () => {
					const db = await run.provider().connectDatabase(run.spec(loaded));
					await db
						.updateTable("users")
						.set({ last_login_at: "2026-11-28T09:00:00.000Z" })
						.execute();
					await db.destroy();
					return true;
				},
			}),
		).rejects.toMatchObject({ code: "ABANDON_REFUSED" });
		expect((await run.inspect(loaded)).missing).toEqual([]);
	});

	it("refuses to abandon a site whose deployment runs on another database than the one under its name", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await provision(loaded, "bakery", commands.options());
		await run.provider().ensureDatabase(run.spec(loaded, "corner"));
		const renamed = run.fleet({
			bakery: { resources: { database: run.spec(loaded, "corner").names.database } },
		});
		let asked = false;

		await expect(
			abandon(renamed, "bakery", {
				env: run.platform.env,
				confirm: async () => {
					asked = true;
					return true;
				},
			}),
		).rejects.toMatchObject({
			code: "ABANDON_REFUSED",
			message: expect.stringContaining(run.spec(loaded).names.database),
		});
		expect(asked).toBe(false);
		expect((await run.inspect(loaded)).missing).toEqual([]);
	});

	it("refuses to abandon a database with another application's tables", async () => {
		const loaded = run.fleet();
		const provider = run.provider();
		await provider.ensureDatabase(run.spec(loaded));
		const db = await provider.connectDatabase(run.spec(loaded));
		try {
			await db.schema.createTable("invoices").addColumn("id", "text").execute();
		} finally {
			await db.destroy();
		}

		await expect(
			abandon(loaded, "bakery", { env: run.platform.env, confirm: async () => true }),
		).rejects.toMatchObject({ code: "ABANDON_REFUSED" });
		expect((await run.inspect(loaded)).found.database).toBeDefined();
	});

	it("refuses to abandon storage that exists without the site's database", async () => {
		const loaded = run.fleet();
		await run.provider().ensureMediaStorage(run.spec(loaded));

		await expect(
			abandon(loaded, "bakery", { env: run.platform.env, confirm: async () => true }),
		).rejects.toMatchObject({ code: "ABANDON_REFUSED" });
		expect((await run.inspect(loaded)).found.mediaStorage).toBeDefined();
	});

	it("refuses to abandon a site of another fleet", async () => {
		await provision(run.fleet(), "bakery", commands.options());

		await expect(
			abandon(run.fleet({ bakery: {} }, "another-agency"), "bakery", {
				env: run.platform.env,
				confirm: async () => true,
			}),
		).rejects.toMatchObject({ code: "ABANDON_REFUSED" });
		expect((await run.inspect(run.fleet())).missing).toEqual([]);
	});
}
