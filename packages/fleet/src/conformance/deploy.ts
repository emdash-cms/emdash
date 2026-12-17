import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { Role } from "@emdash-cms/auth";
import { runMigrations } from "emdash/db";
import { expect, it } from "vitest";

import type { LoadedFleet } from "../config.js";
import { deploy, type DeployOptions } from "../deploy.js";
import type { Migrator } from "../migrate.js";
import type { SiteSpec } from "../provider.js";
import { statuses, type CommandRun } from "./commands.js";
import { OTHER_STORAGE, type ConformanceRun } from "./harness.js";
import { FIXTURE_VERSION } from "./project.js";

const THREE_SITES = { bakery: {}, corner: {}, harbour: {} };

/** `deploy` for the `shared` layout, in waves. */
export function deployTests(run: ConformanceRun, commands: CommandRun): void {
	function options(extra: Partial<DeployOptions> = {}): DeployOptions {
		return {
			select: { all: true },
			env: run.platform.env,
			timeoutMs: 1000,
			dependencies: commands.dependencies,
			...extra,
		};
	}

	/** Puts the sites on the platform and returns each one's running deployment. */
	async function createSites(fleet: LoadedFleet): Promise<Record<string, string>> {
		const deployments: Record<string, string> = {};
		for (const site of fleet.sites) {
			// oxlint-disable-next-line no-await-in-loop -- one site at a time, as a platform with a request budget needs it
			deployments[site.key] = (await run.createSite(fleet, site.key)).deploymentId;
		}
		run.observed.calls.length = 0;
		return deployments;
	}

	async function running(fleet: LoadedFleet, key: string): Promise<string | undefined> {
		return (await run.inspect(fleet, key)).found.deployment?.id;
	}

	/** Reports `names` as pending for every site, and applies what the database really lacks. */
	function withPending(names: string[], apply?: Migrator["apply"]): Migrator {
		const migrator = commands.dependencies.migrator!;
		return {
			status: async () => ({ pending: names.length, names }),
			apply: apply ?? ((migration, state) => migrator.apply(migration, state)),
			check: (migration) => migrator.check(migration),
		};
	}

	it("deploys an unchanged build to every site and confirms each by its new deployment", async () => {
		const loaded = run.fleet(THREE_SITES);
		const before = await createSites(loaded);

		const result = await deploy(loaded, options({ waveSize: 2 }));

		expect(result.sites.map((site) => [site.key, site.status, site.wave])).toEqual([
			["bakery", "done", 1],
			["corner", "done", 1],
			["harbour", "done", 2],
		]);
		expect(result.waves).toBe(2);
		expect(result.stoppedAfter).toBeUndefined();
		expect(result.sites[0]?.steps.map((step) => step.name)).toEqual([
			"marker",
			"database",
			"config",
			"migrate",
			"deploy",
			"check",
			"health",
		]);
		for (const site of result.sites) {
			expect(site.version).toBe(FIXTURE_VERSION);
			expect(site.deploymentId).not.toBe(before[site.key]);
			// oxlint-disable-next-line no-await-in-loop -- three reads
			expect(await running(loaded, site.key)).toBe(site.deploymentId);
		}
	});

	it("fails a site that keeps reporting its old deployment", async () => {
		const loaded = run.fleet();
		const before = await createSites(loaded);
		commands.dependencies.fetch = async () =>
			Response.json({
				data: { product: "emdash", version: FIXTURE_VERSION, deploymentId: before.bakery },
			});

		const result = await deploy(loaded, options({ timeoutMs: 20 }));

		expect(statuses(result.sites[0]!)).toMatchObject({ deploy: "done", health: "failed" });
		expect(result.sites[0]?.error?.message).toContain("didn't report");
		expect(result.summary.failed).toBe(1);
	});

	it("starts no further wave after a site whose migration failed, and leaves that site's deployment as it was", async () => {
		const loaded = run.fleet(THREE_SITES);
		const before = await createSites(loaded);
		const migrator = commands.dependencies.migrator!;
		commands.dependencies.migrator = withPending(["900_reviews"], (migration, state) => {
			if (migration.site.key === "corner") throw new Error("emdash migrate failed: lock held");
			return migrator.apply(migration, state);
		});

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "done"],
			["corner", "failed"],
			["harbour", "skipped"],
		]);
		expect(statuses(result.sites[1]!)).toMatchObject({ migrate: "failed" });
		expect(result.sites[1]?.error).toEqual({
			code: "MIGRATE_FAILED",
			message: "emdash migrate failed: lock held",
		});
		expect(result.sites[2]?.steps[0]?.name).toBe("wave");
		expect(result.stoppedAfter).toBe(2);
		expect(await running(loaded, "corner")).toBe(before.corner);
		expect(await running(loaded, "harbour")).toBe(before.harbour);
		expect(run.observed.calls.filter((call) => call === "deploy")).toHaveLength(1);
	});

	it("lets the other site of a wave finish when one fails", async () => {
		const loaded = run.fleet(THREE_SITES);
		const before = await createSites(loaded);
		run.observed.failNext = "deploy";

		const result = await deploy(loaded, options({ waveSize: 2 }));

		expect(
			result.sites
				.slice(0, 2)
				.map((site) => site.status)
				.toSorted(),
		).toEqual(["done", "failed"]);
		expect(result.sites[2]?.status).toBe("skipped");
		expect(await running(loaded, "harbour")).toBe(before.harbour);
		expect(result.stoppedAfter).toBe(1);
	});

	it("waits at a site that runs on another database than the one found by name, until that database is accepted", async () => {
		const original = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(original);
		const copy = `${run.spec(original).names.database}-copy`;
		const moved = run.fleet({ bakery: { resources: { database: copy } }, corner: {} });
		const provider = run.provider();
		const copied = await provider.ensureDatabase(run.spec(moved));
		const db = await provider.connectDatabase(run.spec(moved));
		try {
			await runMigrations(db);
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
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
		} finally {
			await db.destroy();
		}

		const stopped = await deploy(moved, options({ acceptDatabase: `${copied.id}-other` }));

		expect(stopped.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "waiting"],
			["corner", "skipped"],
		]);
		expect(stopped.sites[0]?.steps.at(-1)).toMatchObject({
			name: "database",
			status: "waiting",
			detail: expect.stringContaining(`--accept-database ${copied.id}`),
		});
		expect(run.observed.calls).not.toContain("deploy");
		expect(await running(moved, "bakery")).toBe(before.bakery);

		const accepted = await deploy(moved, options({ acceptDatabase: copied.id }));

		expect(accepted.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "done"],
			["corner", "done"],
		]);
		expect((await provider.boundDatabase(run.spec(moved)))?.id).toBe(copied.id);
	});

	it.for([
		[
			"setup never finished in it",
			false,
			(name: string) => `Setup never finished in ${name}`,
			"setup never finished in it",
		],
		[
			"setup is complete in it and it has no user",
			true,
			(name: string) => `${name} has no user`,
			"it has no user",
		],
	] as const)(
		"doesn't deploy onto another database than the one the site runs on when %s",
		async ([, setupComplete, waits, fails]) => {
			const original = run.fleet({ bakery: {} });
			const before = await createSites(original);
			const serving = await run.provider().boundDatabase(run.spec(original));
			const empty = `${run.spec(original).names.database}-empty`;
			const moved = run.fleet({ bakery: { resources: { database: empty } } });
			const provider = run.provider();
			const created = await provider.ensureDatabase(run.spec(moved));
			const db = await provider.connectDatabase(run.spec(moved));
			try {
				await runMigrations(db);
				if (setupComplete) {
					await db
						.insertInto("options")
						.values({ name: "emdash:setup_complete", value: "true" })
						.execute();
				}
			} finally {
				await db.destroy();
			}

			const waiting = await deploy(moved, options());

			expect(waiting.sites.map((site) => [site.key, site.status])).toEqual([["bakery", "waiting"]]);
			const offered = waiting.sites[0]?.steps.at(-1);
			expect(offered).toMatchObject({ name: "database", status: "waiting" });
			expect(offered?.detail).toContain(waits(empty));
			expect(offered?.detail).not.toContain(`--accept-database ${created.id}`);

			const refused = await deploy(moved, options({ acceptDatabase: created.id }));

			expect(refused.sites.map((site) => [site.key, site.status])).toEqual([["bakery", "failed"]]);
			expect(refused.sites[0]?.steps.at(-1)).toMatchObject({
				name: "database",
				status: "failed",
				detail: expect.stringContaining(fails),
			});
			expect(run.observed.calls).not.toContain("deploy");
			expect(await running(moved, "bakery")).toBe(before.bakery);
			expect((await provider.boundDatabase(run.spec(moved)))?.id).toBe(serving?.id);
		},
	);

	async function markRemoved(fleet: LoadedFleet): Promise<void> {
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db
				.insertInto("options")
				.values({
					name: "emdash:fleet",
					value: JSON.stringify({
						fleet: "conformance",
						key: "bakery",
						origin: "provisioned",
						removedAt: "2026-11-29T10:00:00.000Z",
					}),
				})
				.execute();
		} finally {
			await db.destroy();
		}
	}

	it("skips a site whose marker says it was removed", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(loaded);
		await markRemoved(loaded);

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "skipped"],
			["corner", "done"],
		]);
		expect(result.sites[0]?.steps).toEqual([
			{ name: "marker", status: "skipped", detail: "removed on 2026-11-29T10:00:00.000Z" },
		]);
		expect(await running(loaded, "bakery")).toBe(before.bakery);
	});

	it("skips a removed site whose deployment was deleted, and deploys the site after it", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded);
		await markRemoved(loaded);
		await run.provider().deleteResources(run.spec(loaded), ["domain", "schedule", "deployment"]);

		const result = await deploy(loaded, options({ waveSize: 1 }));

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "skipped"],
			["corner", "done"],
		]);
		expect(result.sites[0]?.steps).toEqual([
			{ name: "marker", status: "skipped", detail: "removed on 2026-11-29T10:00:00.000Z" },
		]);
	});

	it("fails a site that has its database and no deployment, and deploys nothing to it", async () => {
		const loaded = run.fleet();
		await createSites(loaded);
		await run.provider().deleteResources(run.spec(loaded), ["domain", "schedule", "deployment"]);

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			steps: [
				{
					name: "resources",
					status: "failed",
					detail: `the deployment ${run.spec(loaded).names.deployment} is missing, and other resources of the site exist. Finish the site with provision bakery.`,
				},
			],
		});
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("doesn't deploy to a database that another fleet has marked", async () => {
		const loaded = run.fleet();
		const before = await createSites(run.fleet({ bakery: {} }, "another-agency"));
		const db = await run.provider().connectDatabase(run.spec(loaded));
		try {
			await db
				.insertInto("options")
				.values({
					name: "emdash:fleet",
					value: JSON.stringify({ fleet: "another-agency", key: "bakery", origin: "adopted" }),
				})
				.execute();
		} finally {
			await db.destroy();
		}

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SITE_NOT_OWNED", message: expect.stringContaining("another-agency") },
		});
		expect(await running(loaded, "bakery")).toBe(before.bakery);
	});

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

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "skipped",
			steps: [{ name: "resources", status: "skipped" }],
		});
		expect(result.sites[0]?.error).toBeUndefined();
		expect(run.observed.calls).not.toContain("deploy");
	});

	it.for([
		["media storage", (site: SiteSpec) => run.provider().ensureMediaStorage(site)],
		["other storage", (site: SiteSpec) => run.provider().ensureOtherStorage(site, run.build)],
	] as const)(
		"fails a site whose %s exists without its database, and deploys nothing",
		async ([, create], { skip }) => {
			const loaded = run.fleet();
			const [existing] = [await create(run.spec(loaded))].flat();
			if (!existing) return skip();

			const result = await deploy(loaded, options());

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				steps: [
					{
						name: "resources",
						status: "failed",
						detail: `the database ${run.spec(loaded).names.database} is missing, and other resources under the site's names exist`,
					},
				],
			});
			expect(run.observed.calls).not.toContain("deploy");
		},
	);

	it("changes nothing in a dry run, reads every site and names the pending migrations", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(loaded);
		await rm(join(run.root, ".emdash", "fleet"), { recursive: true, force: true });
		commands.dependencies.migrator = withPending(["900_reviews", "901_ratings"], () => {
			throw new Error("a dry run applied the migrations");
		});

		const result = await deploy(loaded, options({ dryRun: true }));

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "skipped"],
			["corner", "skipped"],
		]);
		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps.find((step) => step.name === "migrate")?.detail).toBe(
			"would apply 2 migrations: 900_reviews, 901_ratings",
		);
		expect(run.observed.calls).not.toContain("deploy");
		expect(await running(loaded, "bakery")).toBe(before.bakery);
		expect(existsSync(join(run.root, ".emdash", "fleet"))).toBe(false);
	});
}
