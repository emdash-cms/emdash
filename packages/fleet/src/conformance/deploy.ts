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
import { writeProvisionedMarker } from "../site-database.js";
import { statuses, type CommandRun } from "./commands.js";
import { OTHER_STORAGE, type ConformanceRun } from "./harness.js";
import { FIXTURE_VERSION, writeProjectFixture } from "./project.js";

const THREE_SITES = { bakery: {}, corner: {}, harbour: {} };

/** Gives a site that `createSite` made its first user. */
export async function addAdmin(
	run: ConformanceRun,
	fleet: LoadedFleet,
	key: string,
): Promise<void> {
	const db = await run.provider().connectDatabase(run.spec(fleet, key));
	try {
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
}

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

	/**
	 * Puts the sites on the platform, each with an Admin but the ones in
	 * `withoutUser`, and returns each one's running deployment.
	 */
	async function createSites(
		fleet: LoadedFleet,
		withoutUser: string[] = [],
	): Promise<Record<string, string>> {
		const deployments: Record<string, string> = {};
		for (const site of fleet.sites) {
			// oxlint-disable-next-line no-await-in-loop -- one site at a time, as a platform with a request budget needs it
			deployments[site.key] = (await run.createSite(fleet, site.key)).deploymentId;
			// oxlint-disable-next-line no-await-in-loop -- as above
			if (!withoutUser.includes(site.key)) await addAdmin(run, fleet, site.key);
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

	it("leaves a site that runs on another database than the one found by name waiting until that database is accepted, and deploys the site after it", async () => {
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

		const waited = await deploy(moved, options({ acceptDatabase: `${copied.id}-other` }));

		expect(waited.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "waiting"],
			["corner", "done"],
		]);
		expect(waited.sites[0]?.steps.at(-1)).toMatchObject({
			name: "database",
			status: "waiting",
			detail: expect.stringContaining(`--accept-database ${copied.id}`),
		});
		expect(waited.stoppedAfter).toBeUndefined();
		expect(run.observed.calls.filter((call) => call === "deploy")).toHaveLength(1);
		expect(await running(moved, "bakery")).toBe(before.bakery);
		expect(await running(moved, "corner")).not.toBe(before.corner);

		await provider.deleteResources(run.spec(original), ["database"]);
		const accepted = await deploy(moved, options({ acceptDatabase: copied.id }));

		expect(accepted.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "done"],
			["corner", "done"],
		]);
		expect(accepted.sites[0]?.steps.find((step) => step.name === "database")?.detail).toContain(
			"was bound to the deleted database",
		);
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

	it("names the storage found by name that the site's deployment wasn't bound to, which the deploy binds", async () => {
		const loaded = run.fleet();
		const site = run.spec(loaded);
		await createSites(loaded);
		const provider = run.provider();
		await provider.deleteResources(site, ["sessionStore", "otherStorage"]);
		const store = await provider.ensureSessionStore(site);
		const [other] = await provider.ensureOtherStorage(site, run.build);
		const names = [
			...(store ? [`the session store ${store.name}`] : []),
			`the storage ${other!.name}`,
		];
		const found = names.join(" and ");
		const others = names.length === 1 ? "one" : "ones";

		const planned = await deploy(loaded, options({ dryRun: true }));
		const result = await deploy(loaded, options());

		expect(planned.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).toBe(
			`would deploy ${site.names.deployment} with emdash ${FIXTURE_VERSION} and bind the site to ${found} instead of the ${others} it is bound to`,
		);
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).toMatch(
			new RegExp(`^deployed ${site.names.deployment}, deployment \\S+; the site now runs on `),
		);
		expect(result.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).toContain(
			`; the site now runs on ${found} instead of the ${others} it was bound to`,
		);
		expect((await run.inspect(loaded)).staleBindings).toBeUndefined();

		const again = await deploy(loaded, options());

		expect(again.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).not.toContain(
			"instead of",
		);
	});

	it("names the media storage that the deploy moves a site to", async () => {
		const original = run.fleet();
		await createSites(original);
		const other = `${run.spec(original).names.mediaStorage}-other`;
		const loaded = run.fleet({ bakery: { resources: { mediaStorage: other } } });
		const site = run.spec(loaded);
		await run.provider().ensureMediaStorage(site);

		const planned = await deploy(loaded, options({ dryRun: true }));
		const result = await deploy(loaded, options());

		expect(planned.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).toBe(
			`would deploy ${site.names.deployment} with emdash ${FIXTURE_VERSION} and bind the site to the media storage ${other} instead of the one it is bound to`,
		);
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.find((step) => step.name === "deploy")?.detail).toContain(
			`; the site now runs on the media storage ${other} instead of the one it was bound to`,
		);
		expect((await run.inspect(loaded)).staleBindings).toBeUndefined();
	});

	it("leaves a site whose traffic is split waiting before it migrates anything, and deploys the site after it", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const loaded = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(loaded);
		await run.platform.splitDeployment(run.spec(loaded));
		const migrator = commands.dependencies.migrator!;
		const migrated: string[] = [];
		commands.dependencies.migrator = withPending(["900_reviews"], (migration, state) => {
			migrated.push(migration.site.key);
			return migrator.apply(migration, state);
		});

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status, site.error])).toEqual([
			["bakery", "waiting", undefined],
			["corner", "done", undefined],
		]);
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "database",
			status: "waiting",
			detail: expect.stringContaining("splits its traffic"),
		});
		expect(migrated).toEqual(["corner"]);
		expect(await running(loaded, "bakery")).toBe(before.bakery);
		expect(run.observed.calls.filter((call) => call === "deploy")).toHaveLength(1);
	});

	it("leaves a provisioned site without its custom domain waiting for provision, and deploys an adopted one without it", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(loaded);
		const provider = run.provider();
		const db = await provider.connectDatabase(run.spec(loaded));
		try {
			await writeProvisionedMarker(db, run.spec(loaded));
		} finally {
			await db.destroy();
		}
		await provider.deleteResources(run.spec(loaded), ["domain"]);
		await provider.deleteResources(run.spec(loaded, "corner"), ["domain"]);

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			key: "bakery",
			status: "waiting",
			steps: [
				{
					name: "resources",
					status: "waiting",
					detail: `the custom domain ${run.spec(loaded).names.domain} isn't attached to ${run.spec(loaded).names.deployment}. Finish the site with provision bakery.`,
				},
			],
		});
		expect(await running(loaded, "bakery")).toBe(before.bakery);
		expect(result.sites[1]?.steps.map((step) => step.name)).toContain("deploy");
		expect(await running(loaded, "corner")).not.toBe(before.corner);
		expect(run.observed.calls.filter((call) => call === "deploy")).toHaveLength(1);
	});

	it("names the databases, not provision, for a provisioned site without its domain that runs on another database", async () => {
		const original = run.fleet();
		await createSites(original);
		await run.provider().deleteResources(run.spec(original), ["domain"]);
		const other = `${run.spec(original).names.database}-copy`;
		const loaded = run.fleet({ bakery: { resources: { database: other } } });
		const provider = run.provider();
		const copy = await provider.ensureDatabase(run.spec(loaded));
		const db = await provider.connectDatabase(run.spec(loaded));
		try {
			await runMigrations(db);
			await writeProvisionedMarker(db, run.spec(loaded));
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		await addAdmin(run, loaded, "bakery");

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "database",
			status: "waiting",
			detail: expect.stringContaining(`--accept-database ${copy.id}`),
		});
	});

	it.each([
		{ build: "uses EmDash's own sign-in", externalAuth: false },
		{ build: "doesn't say which sign-in it uses", externalAuth: null },
	])(
		"leaves a site without a user waiting when the build $build, in a dry run too, and deploys the others",
		async ({ build, externalAuth }) => {
			await writeProjectFixture(join(run.root, "site"), externalAuth);
			const loaded = run.fleet({ bakery: {}, corner: {} });
			const before = await createSites(loaded, ["bakery"]);

			const planned = await deploy(loaded, options({ dryRun: true }));
			const result = await deploy(loaded, options());

			for (const outcome of [planned, result]) {
				expect(outcome.sites[0]).toMatchObject({ key: "bakery", status: "waiting" });
				expect(outcome.sites[0]?.steps.at(-1)).toEqual({
					name: "database",
					status: "waiting",
					detail: `the site runs on ${run.spec(loaded).names.database}, which has no user account, and the build ${build}, so anyone who opens the site's setup could become its Admin. Have the site's owner sign in to the running site first, then run the command again`,
				});
			}
			expect(result.sites[1]).toMatchObject({ key: "corner", status: "done" });
			expect(await running(loaded, "bakery")).toBe(before.bakery);
			expect(await running(loaded, "corner")).not.toBe(before.corner);
		},
	);

	it("deploys a site without a user when the build has an external sign-in, and says who becomes its Admin", async () => {
		await writeProjectFixture(join(run.root, "site"), true);
		const loaded = run.fleet();
		const before = await createSites(loaded, ["bakery"]);

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.find((step) => step.name === "database")).toEqual({
			name: "database",
			status: "done",
			detail: `the site runs on ${run.spec(loaded).names.database}, which has no user account: the first person the build's external sign-in lets through becomes its Admin`,
		});
		expect(await running(loaded, "bakery")).not.toBe(before.bakery);
	});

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

	it("leaves a site that has its database and no deployment waiting for provision, and deploys the site after it", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		const before = await createSites(loaded);
		await run.provider().deleteResources(run.spec(loaded), ["domain", "schedule", "deployment"]);

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "waiting"],
			["corner", "done"],
		]);
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "resources",
				status: "waiting",
				detail: `the deployment ${run.spec(loaded).names.deployment} is missing, and other resources of the site exist. Finish the site with provision bakery.`,
			},
		]);
		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.stoppedAfter).toBeUndefined();
		expect(run.observed.calls.filter((call) => call === "deploy")).toHaveLength(1);
		expect(await running(loaded, "corner")).not.toBe(before.corner);
	});

	it.each([
		["was set up without this fleet", () => ({ name: "emdash:setup_complete", value: "true" })],
		[
			"this fleet adopted",
			(fleet: LoadedFleet) => ({
				name: "emdash:fleet",
				value: JSON.stringify({ fleet: fleet.name, key: "bakery", origin: "adopted" }),
			}),
		],
	])(
		"fails a site that %s when its deployment is missing, and starts no further wave",
		async (_name, option) => {
			const loaded = run.fleet({ bakery: {}, corner: {} });
			const before = await createSites(loaded);
			const db = await run.provider().connectDatabase(run.spec(loaded));
			try {
				await db.insertInto("options").values(option(loaded)).execute();
			} finally {
				await db.destroy();
			}
			await run.provider().deleteResources(run.spec(loaded), ["domain", "schedule", "deployment"]);

			const result = await deploy(loaded, options());

			expect(result.sites.map((site) => [site.key, site.status])).toEqual([
				["bakery", "failed"],
				["corner", "skipped"],
			]);
			expect(result.sites[0]?.error).toEqual({
				code: "RESOURCES_FAILED",
				message: `the deployment ${run.spec(loaded).names.deployment} is missing, and this tool can't create it: provision didn't create this site. Deploy it the way it was deployed before the site was adopted.`,
			});
			expect(result.stoppedAfter).toBe(1);
			expect(run.observed.calls).not.toContain("deploy");
			expect(await running(loaded, "corner")).toBe(before.corner);
		},
	);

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
