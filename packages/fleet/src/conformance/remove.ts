import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runMigrations } from "emdash/db";
import { expect, it } from "vitest";

import type { LoadedFleet } from "../config.js";
import { FleetProviderError } from "../provider.js";
import { provision } from "../provision.js";
import { remove, type RemoveOptions, type SiteExport } from "../remove.js";
import { restore } from "../restore.js";
import type { CommandRun } from "./commands.js";
import type { ConformanceRun } from "./harness.js";
import { writeProjectFixture } from "./project.js";

export const EXPORT_TOKEN = "ec_pat_conformance_export_7d2e";
const REMOVED_AT = "2026-11-29T10:00:00.000Z";
const CONFIG_FAILURE_PATTERN =
	/bakery-cache.*has no domain.*--restore again.*create it on the platform/;

/** What the removal tests use in place of a site's API and of `emdash site export`. */
export interface Removal {
	/** The runs of the stand-in for `emdash site export`, which writes the file it is asked for. */
	readonly exports: SiteExport[];
	/** A fleet whose sites read their token from `SITE_TOKEN`. */
	fleet(name?: string): LoadedFleet;
	/** Options with a token the site accepts for an export. */
	options(extra?: Partial<RemoveOptions>): RemoveOptions;
}

/**
 * The site answers a request for its exports only to `EXPORT_TOKEN`, and the
 * platform answers everything else.
 */
export function useRemoval(run: ConformanceRun): Removal {
	const exports: SiteExport[] = [];
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.pathname !== "/_emdash/api/admin/transfer/exports") {
			return run.platform.fetchSite(input, init);
		}
		return new Headers(init?.headers).get("authorization") === `Bearer ${EXPORT_TOKEN}`
			? Response.json({ data: { items: [] } })
			: Response.json({ error: { code: "INSUFFICIENT_SCOPE" } }, { status: 403 });
	};
	return {
		exports,
		fleet: (name) => run.fleet({ bakery: { tokenEnv: "SITE_TOKEN" } }, name),
		options: (extra = {}) => ({
			out: "exports",
			cwd: run.root,
			env: { ...run.platform.env, SITE_TOKEN: EXPORT_TOKEN },
			dependencies: {
				fetch,
				now: () => new Date(REMOVED_AT),
				exporter: {
					async export(site) {
						exports.push(site);
						await writeFile(site.output, "package");
					},
				},
			},
			...extra,
		}),
	};
}

/** `remove`. */
export function removeTests(run: ConformanceRun, commands: CommandRun): void {
	const removal = useRemoval(run);

	async function provisioned(): Promise<LoadedFleet> {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		removal.exports.length = 0;
		return loaded;
	}

	it("exports the site, marks it as removed, detaches its domain and removes its schedule", async () => {
		const loaded = await provisioned();
		const exportPath = join(run.root, "exports", "bakery.emdash");

		const result = await remove(loaded, "bakery", removal.options());

		const [site] = result.sites;
		expect(site?.error).toBeUndefined();
		expect(site?.status).toBe("done");
		expect(site?.steps.map((step) => step.name)).toEqual([
			"database",
			"export",
			"marker",
			"domain",
			"schedule",
		]);
		expect(site).toMatchObject({ removedAt: REMOVED_AT, exportPath });
		expect(site?.next?.[0]).toBe(
			`Delete the entry "bakery" from ${loaded.configPath} now, and from every other copy of the config. A run without ${loaded.provider?.credentialEnv.join(" or ")} can't tell that the site was removed. Once someone else has ${new URL(run.platform.siteUrl("bakery")).hostname}, it sends them the headers that emdash login stored for the site, and status can send them its token too. Put the entry back before you restore the site.`,
		);
		expect(site?.next?.join("\n")).toContain("session store");
		expect(removal.exports.map((exported) => [exported.url, exported.output])).toEqual([
			[new URL(run.platform.siteUrl("bakery")).origin, exportPath],
		]);
		expect(removal.exports[0]?.env.EMDASH_TOKEN).toBe(EXPORT_TOKEN);
		expect((await commands.siteDatabase(loaded)).marker).toEqual({
			fleet: "conformance",
			key: "bakery",
			origin: "provisioned",
			removedAt: REMOVED_AT,
		});
		const report = await run.inspect(loaded);
		expect(report.found.domain).toBeUndefined();
		expect(report.found.schedule).toBeUndefined();
		expect(report.found.database).toBeDefined();
		expect(report.found.deployment).toBeDefined();
		expect(report.found.mediaStorage).toBeDefined();
	});

	it("changes nothing when the site refuses the token for an export", async () => {
		const loaded = await provisioned();
		const before = await run.inspect(loaded);

		await expect(
			remove(
				loaded,
				"bakery",
				removal.options({ env: { ...run.platform.env, SITE_TOKEN: "ec_pat_content_only" } }),
			),
		).rejects.toMatchObject({ code: "EXPORT_TOKEN_REFUSED" });

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("finishes on a second run after a step failed, without a token and without a second export", async () => {
		const loaded = await provisioned();
		const scheduled = (await run.inspect(loaded)).found.schedule !== undefined;
		run.observed.failNext = "detachDomain";

		const first = await remove(loaded, "bakery", removal.options());

		expect(first.sites[0]).toMatchObject({
			status: "failed",
			error: { message: expect.stringContaining("Run remove bakery again") },
		});
		expect(first.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"export done",
			"marker done",
			"domain failed",
		]);
		expect((await run.inspect(loaded)).found.domain).toBeDefined();

		const second = await remove(loaded, "bakery", removal.options({ env: run.platform.env }));

		expect(second.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"export skipped",
			"marker skipped",
			"domain done",
			`schedule ${scheduled ? "done" : "skipped"}`,
		]);
		expect(second.sites[0]).toMatchObject({ status: "done", removedAt: REMOVED_AT });
		expect(second.sites[0]?.steps[1]?.detail).toContain("isn't in that export");
		expect(removal.exports).toHaveLength(1);
		const report = await run.inspect(loaded);
		expect(report.found.domain).toBeUndefined();
		expect(report.found.schedule).toBeUndefined();
	});

	it("refuses an export file that exists while the site isn't marked as removed", async () => {
		const loaded = await provisioned();
		const before = await run.inspect(loaded);
		await mkdir(join(run.root, "exports"));
		await writeFile(join(run.root, "exports", "bakery.emdash"), "an earlier package");

		await expect(remove(loaded, "bakery", removal.options())).rejects.toMatchObject({
			code: "EXPORT_EXISTS",
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("leaves the site in service when the export fails", async () => {
		const loaded = await provisioned();
		const before = await run.inspect(loaded);
		const options = removal.options();
		options.dependencies!.exporter = {
			async export() {
				throw new Error("emdash site export failed: the site ran out of time");
			},
		};

		const result = await remove(loaded, "bakery", options);

		expect(result.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"export failed",
		]);
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
		expect(existsSync(join(run.root, "exports", "bakery.emdash"))).toBe(false);
	});

	it("gives a site without a marker one that says it was adopted and removed", async () => {
		const loaded = removal.fleet();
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

		const result = await remove(loaded, "bakery", removal.options());

		expect(result.sites[0]?.status).toBe("done");
		expect((await commands.siteDatabase(loaded)).marker).toEqual({
			fleet: "conformance",
			key: "bakery",
			origin: "adopted",
			removedAt: REMOVED_AT,
		});
	});

	it("waits for a site that runs on another database than the one found by name, and removes it once that database is accepted", async () => {
		const original = await provisioned();
		const copy = `${run.spec(original).names.database}-copy`;
		const moved = run.fleet({
			bakery: { tokenEnv: "SITE_TOKEN", resources: { database: copy } },
		});
		const provider = run.provider();
		const copied = await provider.ensureDatabase(run.spec(moved));
		const db = await provider.connectDatabase(run.spec(moved));
		try {
			await runMigrations(db);
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		const bound = await provider.boundDatabase(run.spec(moved));
		const before = await run.inspect(moved);

		const waiting = await remove(
			moved,
			"bakery",
			removal.options({ acceptDatabase: `${copied.id}-other` }),
		);

		expect(waiting.sites[0]?.status).toBe("waiting");
		expect(waiting.sites[0]?.steps).toEqual([
			{
				name: "database",
				status: "waiting",
				detail: expect.stringContaining(`--accept-database ${copied.id}`),
			},
		]);
		expect(waiting.sites[0]?.next).toBeUndefined();
		expect(removal.exports).toEqual([]);
		expect(await run.inspect(moved)).toEqual(before);
		expect((await commands.siteDatabase(moved)).marker).toBeNull();

		run.observed.failNext = "detachDomain";
		const failed = await remove(moved, "bakery", removal.options({ acceptDatabase: copied.id }));
		expect(failed.sites[0]?.error?.message).toContain(
			`Run remove bakery again with --accept-database ${copied.id} to finish.`,
		);

		const accepted = await remove(moved, "bakery", removal.options({ acceptDatabase: copied.id }));

		expect(accepted.sites[0]?.error).toBeUndefined();
		expect(accepted.sites[0]?.status).toBe("done");
		expect(accepted.sites[0]?.steps[0]).toEqual({
			name: "database",
			status: "done",
			detail: `accepted ${copied.name} (${copied.id}); the site runs on ${bound?.name} (${bound?.id})`,
		});
		const next = accepted.sites[0]?.next?.join("\n");
		expect(next).toContain(`${copied.name} (${copied.id})`);
		expect(next).toContain(`${bound?.name} (${bound?.id})`);
		expect(removal.exports).toHaveLength(1);
		expect((await commands.siteDatabase(moved)).marker).toMatchObject({
			origin: "adopted",
			removedAt: REMOVED_AT,
		});
		expect((await commands.siteDatabase(original)).marker).not.toHaveProperty("removedAt");
		expect((await run.inspect(moved)).found.domain).toBeUndefined();
	});

	it("doesn't accept another database than the one the site runs on when setup never finished in it", async () => {
		const original = await provisioned();
		const empty = `${run.spec(original).names.database}-empty`;
		const moved = run.fleet({
			bakery: { tokenEnv: "SITE_TOKEN", resources: { database: empty } },
		});
		const provider = run.provider();
		const created = await provider.ensureDatabase(run.spec(moved));
		const db = await provider.connectDatabase(run.spec(moved));
		try {
			await runMigrations(db);
		} finally {
			await db.destroy();
		}
		const before = await run.inspect(moved);

		const waiting = await remove(moved, "bakery", removal.options());

		expect(waiting.sites[0]?.status).toBe("waiting");
		const offered = waiting.sites[0]?.steps.at(-1);
		expect(offered).toMatchObject({ name: "database", status: "waiting" });
		expect(offered?.detail).toContain(`Setup never finished in ${empty}`);
		expect(offered?.detail).not.toContain(`--accept-database ${created.id}`);

		await expect(
			remove(moved, "bakery", removal.options({ acceptDatabase: created.id })),
		).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining("it can't be accepted: setup never finished in it"),
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(moved)).toEqual(before);
		expect((await commands.siteDatabase(moved)).marker).toBeNull();
	});

	it("names the storage found by name that the site's deployment isn't bound to in its closing list", async () => {
		const loaded = await provisioned();
		const site = run.spec(loaded);
		const provider = run.provider();
		await provider.deleteResources(site, ["otherStorage"]);
		const [other] = await provider.ensureOtherStorage(site, run.build);

		const result = await remove(loaded, "bakery", removal.options());

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.next).toContain(
			`Look at the deployment's bindings before you delete storage: the deployment isn't bound to the storage ${other!.name}, which was found by name.`,
		);
	});

	it("leaves a site whose traffic is split waiting, and changes nothing", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const loaded = await provisioned();
		await run.platform.splitDeployment(run.spec(loaded));

		const result = await remove(loaded, "bakery", removal.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "database",
				status: "waiting",
				detail: expect.stringContaining("splits its traffic"),
			},
		]);
		expect(removal.exports).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
		expect((await run.inspect(loaded)).missing).toEqual([]);
	});

	it("refuses a site of another fleet", async () => {
		const loaded = await provisioned();
		const before = await run.inspect(loaded);

		await expect(
			remove(removal.fleet("another-agency"), "bakery", removal.options()),
		).rejects.toMatchObject({
			code: "REMOVE_REFUSED",
			message: expect.stringContaining('belongs to the fleet "conformance"'),
		});

		expect(removal.exports).toEqual([]);
		expect(await run.inspect(loaded)).toEqual(before);
	});
}

/** `reconcile --site <key> --restore`. */
export function restoreTests(run: ConformanceRun, commands: CommandRun): void {
	const removal = useRemoval(run);

	async function removed(): Promise<LoadedFleet> {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		const result = await remove(loaded, "bakery", removal.options());
		expect(result.sites[0]?.status).toBe("done");
		run.observed.calls.length = 0;
		return loaded;
	}

	/** A removed site whose database, found by name, isn't the one its deployment is bound to. */
	async function removedOnAnotherDatabase() {
		const original = removal.fleet();
		await provision(original, "bakery", commands.options());
		const moved = run.fleet({
			bakery: {
				tokenEnv: "SITE_TOKEN",
				resources: { database: `${run.spec(original).names.database}-copy` },
			},
		});
		const provider = run.provider();
		const copied = await provider.ensureDatabase(run.spec(moved));
		const db = await provider.connectDatabase(run.spec(moved));
		try {
			await runMigrations(db);
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}
		const result = await remove(moved, "bakery", removal.options({ acceptDatabase: copied.id }));
		expect(result.sites[0]?.status).toBe("done");
		run.observed.calls.length = 0;
		return { original, moved, copied };
	}

	async function undoSetup(fleet: LoadedFleet): Promise<void> {
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db.deleteFrom("options").where("name", "=", "emdash:setup_complete").execute();
		} finally {
			await db.destroy();
		}
	}

	async function deleteUsers(fleet: LoadedFleet): Promise<void> {
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db.deleteFrom("users").execute();
		} finally {
			await db.destroy();
		}
	}

	it("brings a removed site back: its schedule, its domain, and then the marker", async () => {
		const loaded = await removed();

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.map((step) => step.name)).toEqual([
			"database",
			"config",
			"schedule",
			"domain",
			"marker",
		]);
		expect(result.sites[0]?.next).toBeUndefined();
		expect((await run.inspect(loaded)).missing).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).toEqual({
			fleet: "conformance",
			key: "bakery",
			origin: "provisioned",
		});
		const answer = await run.platform.fetchSite(
			new URL("/_emdash/api/health", run.platform.siteUrl("bakery")),
		);
		expect(answer.status).toBe(200);
	});

	it("stops before the domain when the platform has no schedule left, and keeps the site removed", async (test) => {
		const loaded = await removed();
		if (
			!run.platform.exhaustSchedules ||
			(await run.provider().ensureSchedule(run.spec(loaded))) === null
		) {
			test.skip("the platform has no schedule limit");
			return;
		}
		await run.provider().removeSchedule(run.spec(loaded));
		await run.platform.exhaustSchedules();
		run.observed.calls.length = 0;

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SCHEDULE_LIMIT" },
		});
		expect(result.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"database done",
			"config done",
			"schedule failed",
		]);
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("writes the site's deploy config from the project's build before it sets the schedule", async () => {
		const loaded = await removed();
		await rm(join(run.root, ".emdash", "fleet"), { recursive: true, force: true });

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		const written = run.observed.calls.indexOf("writeDeployConfig");
		expect(written).toBeGreaterThanOrEqual(0);
		expect(written).toBeLessThan(run.observed.calls.indexOf("ensureSchedule"));
	});

	it("changes nothing for a shared site whose project isn't built", async () => {
		const loaded = await removed();
		const before = await run.inspect(loaded);
		await rm(join(run.root, "site", ".emdash"), { recursive: true, force: true });

		await expect(restore(loaded, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			code: "BUILD_MISSING",
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("stops before the schedule when the deploy config can't be written, and says that it creates no storage", async () => {
		const loaded = await removed();
		const before = await run.inspect(loaded);
		run.observed.failNext = "writeDeployConfig";
		run.observed.failure = new FleetProviderError(
			"PLATFORM_ERROR",
			"bakery-cache, the site's resource for the binding CACHE, doesn't exist yet.",
		);

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.steps.at(-1)).toMatchObject({ name: "config", status: "failed" });
		expect(result.sites[0]?.error).toMatchObject({
			code: "PLATFORM_ERROR",
			message: expect.stringMatching(CONFIG_FAILURE_PATTERN),
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect(await run.inspect(loaded)).toEqual(before);
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("finishes on a second run after the domain couldn't be attached", async () => {
		const loaded = await removed();
		run.observed.failNext = "attachDomain";

		const first = await restore(loaded, "bakery", { env: run.platform.env });

		expect(first.sites[0]?.steps.at(-1)).toMatchObject({ name: "domain", status: "failed" });
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");

		const second = await restore(loaded, "bakery", { env: run.platform.env });

		expect(second.sites[0]?.status).toBe("done");
		expect((await run.inspect(loaded)).missing).toEqual([]);
		expect((await commands.siteDatabase(loaded)).marker).not.toHaveProperty("removedAt");
	});

	it("says what to do about a restored site whose deployment isn't bound to the storage found by name", async () => {
		const loaded = await removed();
		const site = run.spec(loaded);
		const provider = run.provider();
		await provider.deleteResources(site, ["otherStorage"]);
		const [other] = await provider.ensureOtherStorage(site, run.build);

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.next).toEqual([
			`The site's deployment isn't bound to the storage ${other!.name}, which was found by name. Run deploy --site bakery to move the site to it, or name the one the site runs on under resources in its entry.`,
		]);
	});

	it("leaves a removed site whose traffic is split waiting, and changes nothing", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const loaded = await removed();
		await run.platform.splitDeployment(run.spec(loaded));

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "database",
				status: "waiting",
				detail: expect.stringContaining("splits its traffic"),
			},
		]);
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
		expect((await run.inspect(loaded)).found.domain).toBeUndefined();
	});

	it("leaves a removed site waiting when its traffic is split by the time its domain is attached", async () => {
		const loaded = await removed();
		run.observed.failNext = "attachDomain";
		run.observed.failure = new FleetProviderError(
			"DEPLOYMENT_SPLIT",
			"The deployment splits its traffic between 2 versions.",
		);

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "domain",
			status: "waiting",
			detail:
				"The deployment splits its traffic between 2 versions. The site is still marked as removed: run reconcile --site bakery --restore again to finish.",
		});
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("waits for a site that runs on another database than the one found by name, and restores it once that database is accepted", async () => {
		const { original, moved, copied } = await removedOnAnotherDatabase();
		const bound = await run.provider().boundDatabase(run.spec(moved));
		const before = await run.inspect(moved);

		const waiting = await restore(moved, "bakery", {
			env: run.platform.env,
			acceptDatabase: `${copied.id}-other`,
		});

		expect(waiting.sites[0]?.status).toBe("waiting");
		expect(waiting.sites[0]?.steps).toEqual([
			{
				name: "database",
				status: "waiting",
				detail: expect.stringContaining(`--accept-database ${copied.id}`),
			},
		]);
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect(await run.inspect(moved)).toEqual(before);
		expect((await commands.siteDatabase(moved)).marker).toHaveProperty("removedAt");

		run.observed.failNext = "attachDomain";
		const failed = await restore(moved, "bakery", {
			env: run.platform.env,
			acceptDatabase: copied.id,
		});
		expect(failed.sites[0]?.error?.message).toContain(
			`run reconcile --site bakery --restore again with --accept-database ${copied.id} to finish.`,
		);

		const accepted = await restore(moved, "bakery", {
			env: run.platform.env,
			acceptDatabase: copied.id,
		});

		expect(accepted.sites[0]?.error).toBeUndefined();
		expect(accepted.sites[0]?.status).toBe("done");
		expect(accepted.sites[0]?.steps[0]).toEqual({
			name: "database",
			status: "done",
			detail: `accepted ${copied.name} (${copied.id}); the site runs on ${bound?.name} (${bound?.id})`,
		});
		expect((await run.inspect(moved)).found.domain).toBeDefined();
		expect((await commands.siteDatabase(moved)).marker).not.toHaveProperty("removedAt");
		expect((await run.provider().boundDatabase(run.spec(original)))?.id).toBe(bound?.id);
	});

	it("doesn't restore a site without a user when only the project's current build uses an external sign-in", async () => {
		const loaded = await removed();
		await deleteUsers(loaded);
		await writeProjectFixture(join(run.root, "site"), true);

		await expect(restore(loaded, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			code: "RESTORE_REFUSED",
		});
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it.for([
		["setup never finished in its database", undoSetup, "setup never finished in the database"],
		["its database has no user", deleteUsers, "has no user"],
	] as const)("doesn't restore a site when %s", async ([, change, reason]) => {
		const loaded = await removed();
		await change(loaded);
		run.observed.calls.length = 0;

		await expect(restore(loaded, "bakery", { env: run.platform.env })).rejects.toMatchObject({
			code: "RESTORE_REFUSED",
			message: expect.stringMatching(
				new RegExp(`${reason}.*would publish a site that anyone can claim`),
			),
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});

	it("doesn't restore a site that runs on another database in which setup never finished, although the database found by name is accepted", async () => {
		const { original, moved, copied } = await removedOnAnotherDatabase();
		await undoSetup(original);
		run.observed.calls.length = 0;

		await expect(
			restore(moved, "bakery", { env: run.platform.env, acceptDatabase: copied.id }),
		).rejects.toMatchObject({
			code: "RESTORE_REFUSED",
			message: expect.stringContaining(
				`setup never finished in the database the site runs on, ${run.spec(original).names.database}`,
			),
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await commands.siteDatabase(moved)).marker).toHaveProperty("removedAt");
	});

	it("leaves a site that isn't removed as it is", async () => {
		const loaded = removal.fleet();
		await provision(loaded, "bakery", commands.options());
		run.observed.calls.length = 0;

		const result = await restore(loaded, "bakery", { env: run.platform.env });

		expect(result.sites[0]).toMatchObject({
			status: "skipped",
			steps: [{ name: "marker", status: "skipped" }],
		});
		expect(run.observed.calls).not.toContain("ensureSchedule");
		expect(run.observed.calls).not.toContain("attachDomain");
	});

	it("refuses to restore a site of another fleet", async () => {
		const loaded = await removed();

		await expect(
			restore(removal.fleet("another-agency"), "bakery", { env: run.platform.env }),
		).rejects.toMatchObject({ code: "RESTORE_REFUSED" });
		expect(run.observed.calls).not.toContain("attachDomain");
		expect((await commands.siteDatabase(loaded)).marker).toHaveProperty("removedAt");
	});
}
