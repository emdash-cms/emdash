import { mkdir, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { getMigrationStatus, runMigrations } from "emdash/db";
import { beforeEach, describe, expect, it } from "vitest";

import {
	otherStorageName,
	type ResourceKind,
	type SiteSpec,
	type StaleBinding,
} from "../provider.js";
import { HEALTH_PATH } from "../site-http.js";
import { OTHER_STORAGE, type ConformanceRun } from "./harness.js";
import { FIXTURE_VERSION } from "./project.js";

const PATH_SEPARATOR_PATTERN = /[\\/]/;
const EVERY_KIND: ResourceKind[] = [
	"domain",
	"schedule",
	"deployment",
	"otherStorage",
	"sessionStore",
	"mediaStorage",
	"database",
];

function storageLabels(storage: StaleBinding[]): string[] {
	return storage
		.map(({ kind, binding, name }) => [kind, binding, name].filter(Boolean).join(" "))
		.toSorted();
}

/** What each operation of the contract has to do, asked of the provider directly. */
export function providerContractTests(run: ConformanceRun): void {
	async function health(key: string): Promise<unknown> {
		const response = await run.platform.fetchSite(new URL(HEALTH_PATH, run.platform.siteUrl(key)));
		return response.ok ? response.json() : null;
	}

	async function ensureStorage(site: SiteSpec): Promise<StaleBinding[]> {
		const provider = run.provider();
		const store = await provider.ensureSessionStore(site);
		const other = await provider.ensureOtherStorage(site, run.build);
		const { name: database } = await provider.ensureDatabase(site);
		const { name: mediaStorage } = await provider.ensureMediaStorage(site);
		return [
			{ kind: "database", name: database },
			{ kind: "mediaStorage", name: mediaStorage },
			...(store ? [{ kind: "sessionStore" as const, name: store.name }] : []),
			...other.map(({ binding, name }) => ({ kind: "otherStorage" as const, binding, name })),
		];
	}

	it("gets a value from the harness for each credential variable it names", () => {
		for (const variable of run.platform.provider.credentialEnv) {
			expect(run.platform.env[variable]).toBeTruthy();
		}
	});

	it("reports nothing for a site that doesn't exist", async () => {
		const fleet = run.fleet();
		const provider = run.provider();

		const report = await provider.inspect(run.spec(fleet));

		expect(report.found).toEqual({});
		expect(report.missing).toEqual(expect.arrayContaining(["database", "deployment", "domain"]));
		expect(await provider.boundDatabase(run.spec(fleet))).toBeNull();
		expect(await provider.listSecretNames(run.spec(fleet))).toEqual([]);
		expect(await provider.listSiteKeys(run.spec(fleet).namePrefix)).toEqual([]);
	});

	it("says whether one more site fits, with the limits it counted", async () => {
		const report = await run.provider().checkLimits(run.spec(run.fleet()));

		expect(report.ok).toBe(true);
		expect(report.limits.length).toBeGreaterThan(0);
		for (const limit of report.limits) expect(limit.used).toBeLessThan(limit.limit);
	});

	it("creates the database and the media storage once, under the site's names", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();

		const database = await provider.ensureDatabase(site);
		const media = await provider.ensureMediaStorage(site);
		expect(database).toMatchObject({ kind: "database", name: site.names.database, created: true });
		expect(media).toMatchObject({
			kind: "mediaStorage",
			name: site.names.mediaStorage,
			created: true,
		});

		expect(await provider.ensureDatabase(site)).toEqual({ ...database, created: false });
		expect(await provider.ensureMediaStorage(site)).toEqual({ ...media, created: false });
		const report = await provider.inspect(site);
		expect(report.found.database).toEqual({ name: database.name, id: database.id });
		expect(report.found.mediaStorage).toEqual({ name: media.name, id: media.id });
		expect(report.missing).toContain("deployment");
	});

	it("uses the names an entry gives its resources", async () => {
		const fleet = run.fleet({
			bakery: { resources: { database: "legacy-bakery", mediaStorage: "legacy-bakery-files" } },
		});
		const provider = run.provider();

		expect((await provider.ensureDatabase(run.spec(fleet))).name).toBe("legacy-bakery");
		expect((await provider.ensureMediaStorage(run.spec(fleet))).name).toBe("legacy-bakery-files");
	});

	it("creates the session store once, or says the platform needs none", async () => {
		const site = run.spec(run.fleet());
		const provider = run.provider();

		const store = await provider.ensureSessionStore(site);
		const report = await provider.inspect(site);

		if (store === null) {
			expect(report.found.sessionStore).toBeUndefined();
			expect(report.missing).not.toContain("sessionStore");
			return;
		}
		expect(store).toMatchObject({
			kind: "sessionStore",
			name: site.names.sessionStore,
			created: true,
		});
		expect(await provider.ensureSessionStore(site)).toEqual({ ...store, created: false });
		expect(report.found.sessionStore).toEqual({ name: store.name, id: store.id });
	});

	it("gives another storage binding a resource per site, unless the sites share it", async () => {
		const fleet = run.fleet({ bakery: {}, corner: { sharedBindings: [OTHER_STORAGE] } });
		const provider = run.provider();

		const own = await provider.ensureOtherStorage(run.spec(fleet), run.build);
		expect(own).toEqual([
			expect.objectContaining({
				kind: "otherStorage",
				binding: OTHER_STORAGE,
				name: otherStorageName(run.spec(fleet), OTHER_STORAGE),
				created: true,
			}),
		]);
		expect(await provider.ensureOtherStorage(run.spec(fleet), run.build)).toEqual([
			{ ...own[0], created: false },
		]);
		expect(await provider.ensureOtherStorage(run.spec(fleet, "corner"), run.build)).toEqual([]);
	});

	it("reports the other storage a site has, and none for a binding the sites share", async () => {
		const fleet = run.fleet();
		const provider = run.provider();
		expect((await provider.inspect(run.spec(fleet))).otherStorage).toEqual([]);

		const [own] = await provider.ensureOtherStorage(run.spec(fleet), run.build);

		expect((await provider.inspect(run.spec(fleet))).otherStorage).toEqual([
			{ binding: OTHER_STORAGE, name: own!.name, id: own!.id },
		]);
		const shared = run.fleet({ bakery: { sharedBindings: [OTHER_STORAGE] } });
		expect((await provider.inspect(run.spec(shared))).otherStorage).toEqual([]);
	});

	it("reports other storage the build binds as missing until the site has it", async () => {
		const provider = run.provider();
		const shared = run.spec(run.fleet({ bakery: { sharedBindings: [OTHER_STORAGE] } }));
		const site = run.spec(run.fleet());
		await provider.ensureDatabase(site);
		expect((await provider.inspect(shared)).missing).not.toContain("otherStorage");
		expect((await provider.inspect(site)).missing).toContain("otherStorage");

		await provider.ensureOtherStorage(site, run.build);

		expect((await provider.inspect(site)).missing).not.toContain("otherStorage");
	});

	it("refuses a storage name that a site with a longer key derives, and still inspects the site", async () => {
		const fleet = run.fleet({
			bakery: {},
			[`bakery-${OTHER_STORAGE.toLowerCase()}`]: { resources: { database: "legacy-database" } },
		});
		const provider = run.provider();

		await expect(provider.ensureOtherStorage(run.spec(fleet), run.build)).rejects.toMatchObject({
			code: "NAME_CONFLICT",
		});
		const report = await provider.inspect(run.spec(fleet));
		expect(report.missing).toContain("database");
		expect(report.otherStorage).toBeUndefined();
	});

	it("refuses a derived storage name that another site's entry gives its storage", async () => {
		const named = `emdash-corner-${OTHER_STORAGE.toLowerCase()}`;
		const fleet = run.fleet({
			bakery: { resources: { otherStorage: { [OTHER_STORAGE]: named } } },
			corner: {},
		});
		const provider = run.provider();

		expect(await provider.ensureOtherStorage(run.spec(fleet), run.build)).toEqual([
			expect.objectContaining({ name: named, created: true }),
		]);
		await expect(
			provider.ensureOtherStorage(run.spec(fleet, "corner"), run.build),
		).rejects.toMatchObject({ code: "NAME_CONFLICT" });
	});

	it("opens each site's own database", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		const provider = run.provider();
		await provider.ensureDatabase(run.spec(fleet));
		await provider.ensureDatabase(run.spec(fleet, "corner"));

		const first = await provider.connectDatabase(run.spec(fleet));
		await runMigrations(first);
		await first
			.insertInto("options")
			.values({ name: "conformance:probe", value: JSON.stringify("kept") })
			.execute();
		await first.destroy();

		const again = await provider.connectDatabase(run.spec(fleet));
		expect((await getMigrationStatus(again)).pending).toEqual([]);
		expect(
			await again
				.selectFrom("options")
				.select("value")
				.where("name", "=", "conformance:probe")
				.executeTakeFirst(),
		).toEqual({ value: JSON.stringify("kept") });
		await again.destroy();

		const other = await provider.connectDatabase(run.spec(fleet, "corner"));
		expect((await getMigrationStatus(other)).applied).toEqual([]);
		await other.destroy();
	});

	it("opens the site's media storage for writing", async () => {
		const site = run.spec(run.fleet());
		const provider = run.provider();
		await provider.ensureMediaStorage(site);

		const storage = await provider.connectMediaStorage(site);
		await storage.upload({
			key: "seed/logo.png",
			body: new Uint8Array([137, 80, 78, 71]),
			contentType: "image/png",
		});

		expect(await storage.exists("seed/logo.png")).toBe(true);
		expect(await storage.exists("seed/missing.png")).toBe(false);
	});

	it("deploys a build with its secrets, and keeps them on the next deploy", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();

		const first = await run.createSite(fleet);

		const report = await provider.inspect(site);
		expect(report.found.deployment).toEqual({
			name: site.names.deployment,
			id: first.deploymentId,
		});
		expect(report.missing).toEqual([]);
		expect(await provider.listSecretNames(site)).toEqual(["CONFORMANCE_SECRET"]);
		const bound = await provider.boundDatabase(site);
		expect(bound).toMatchObject({ kind: "database", id: report.found.database?.id });
		expect(bound?.name).not.toBe(bound?.id);

		const config = await provider.writeDeployConfig(site, run.build);
		const second = await provider.deploy(site, config.path);
		expect(second.deploymentId).not.toBe(first.deploymentId);
		expect((await provider.inspect(site)).found.deployment?.id).toBe(second.deploymentId);
		expect(await provider.listSecretNames(site)).toEqual(["CONFORMANCE_SECRET"]);
	});

	it("never replaces a secret the site already has, and deploys nothing then", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		const { deploymentId } = await run.createSite(fleet);
		const config = await provider.writeDeployConfig(site, run.build);

		const error: unknown = await provider
			.deploy(site, config.path, { CONFORMANCE_SECRET: "another-secret-value" })
			.catch((caught: unknown) => caught);

		expect(error).toMatchObject({
			code: "SECRET_EXISTS",
			message: expect.stringContaining("CONFORMANCE_SECRET"),
		});
		expect(String(error)).not.toContain("another-secret-value");
		expect((await provider.inspect(site)).found.deployment?.id).toBe(deploymentId);
	});

	it("deploys nothing, attaches no domain and names no bound database while the site's traffic is split", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		await run.createSite(fleet);
		await provider.detachDomain(site);
		await run.platform.splitDeployment(site);
		const before = (await provider.inspect(site)).found.deployment;
		const config = await provider.writeDeployConfig(site, run.build);

		await expect(provider.deploy(site, config.path)).rejects.toMatchObject({
			code: "DEPLOYMENT_SPLIT",
		});
		await expect(provider.boundDatabase(site)).rejects.toMatchObject({ code: "DEPLOYMENT_SPLIT" });
		await expect(provider.attachDomain(site)).rejects.toMatchObject({ code: "DEPLOYMENT_SPLIT" });
		const report = await provider.inspect(site);
		expect(report.found.deployment).toEqual(before);
		expect(report.missing).toEqual(["domain"]);
	});

	it("names storage created again under the site's names until the next deploy binds it, unless the platform binds it by name", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		await run.createSite(fleet);
		expect((await provider.inspect(site)).staleBindings).toBeUndefined();

		await provider.deleteResources(site, [
			"database",
			"mediaStorage",
			"sessionStore",
			"otherStorage",
		]);
		const created = await ensureStorage(site);

		const byName: ResourceKind[] = run.platform.boundByName ?? [];
		expect(storageLabels((await provider.inspect(site)).staleBindings ?? [])).toEqual(
			storageLabels(created.filter(({ kind }) => !byName.includes(kind))),
		);
		const { database } = (await provider.inspect(site)).found;
		const bound = await provider.boundDatabase(site);
		expect(bound?.id === database?.id).toBe(byName.includes("database"));

		const config = await provider.writeDeployConfig(site, run.build);
		await provider.deploy(site, config.path);
		expect((await provider.inspect(site)).staleBindings).toBeUndefined();
	});

	it("names storage under other names that the entry gives the site, until the next deploy binds it", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		await run.createSite(fleet);

		const named = run.spec(
			run.fleet({
				bakery: {
					resources: {
						database: `${site.names.database}-other`,
						mediaStorage: `${site.names.mediaStorage}-other`,
						sessionStore: `${site.names.sessionStore}-other`,
						otherStorage: { [OTHER_STORAGE]: `${otherStorageName(site, OTHER_STORAGE)}-other` },
					},
				},
			}),
		);
		const created = await ensureStorage(named);
		expect(storageLabels((await provider.inspect(named)).staleBindings ?? [])).toEqual(
			storageLabels(created),
		);

		const config = await provider.writeDeployConfig(named, run.build);
		await provider.deploy(named, config.path);
		expect((await provider.inspect(named)).staleBindings).toBeUndefined();
	});

	it("names no stale binding for storage the sites share", async () => {
		const sharedBindings = [OTHER_STORAGE];
		const fleet = run.fleet({ bakery: { sharedBindings } });
		const provider = run.provider();
		await run.createSite(fleet);

		const database = `${run.spec(fleet).names.database}-other`;
		const named = run.spec(run.fleet({ bakery: { sharedBindings, resources: { database } } }));
		await provider.ensureDatabase(named);

		expect((await provider.inspect(named)).staleBindings).toEqual([
			expect.objectContaining({ kind: "database", name: database }),
		]);
	});

	it("names no stale binding while the site's traffic is split", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const fleet = run.fleet();
		const provider = run.provider();
		await run.createSite(fleet);
		const database = `${run.spec(fleet).names.database}-other`;
		const named = run.spec(run.fleet({ bakery: { resources: { database } } }));
		await provider.ensureDatabase(named);
		expect((await provider.inspect(named)).staleBindings).toHaveLength(1);

		await run.platform.splitDeployment(named);

		expect((await provider.inspect(named)).staleBindings).toBeUndefined();
	});

	it("says that a site's traffic is split between versions, and only then", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		expect((await provider.inspect(site)).split).toBeUndefined();
		await run.createSite(fleet);
		expect((await provider.inspect(site)).split).toBeUndefined();

		await run.platform.splitDeployment(site);

		expect((await provider.inspect(site)).split).toBe(true);
	});

	it("serves a site only while its domain is attached, also after another deploy", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		const { deploymentId } = await run.createSite(fleet);
		expect(await health("bakery")).toMatchObject({
			data: { product: "emdash", version: FIXTURE_VERSION, deploymentId },
		});

		await provider.attachDomain(site);
		const config = await provider.writeDeployConfig(site, run.build);
		const next = await provider.deploy(site, config.path);
		expect(await health("bakery")).toMatchObject({ data: { deploymentId: next.deploymentId } });

		await provider.detachDomain(site);
		expect(await health("bakery")).toBeNull();
		expect((await provider.inspect(site)).missing).toEqual(["domain"]);
		await provider.detachDomain(site);
	});

	it("has no public address for a site before its domain is attached", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		await provider.ensureDatabase(site);
		await provider.ensureMediaStorage(site);
		await provider.ensureSessionStore(site);
		await provider.ensureOtherStorage(site, run.build);
		const config = await provider.writeDeployConfig(site, run.build);

		await provider.deploy(site, config.path);

		expect(await health("bakery")).toBeNull();
		expect((await provider.inspect(site)).found.domain).toBeUndefined();
	});

	it("sets the schedule again after it was removed, or says the site needs none", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const provider = run.provider();
		await run.createSite(fleet);

		const schedule = await provider.ensureSchedule(site);
		if (schedule === null) {
			expect((await provider.inspect(site)).missing).not.toContain("schedule");
			return;
		}
		expect(schedule).toMatchObject({ kind: "schedule", created: false });

		await provider.removeSchedule(site);
		expect((await provider.inspect(site)).missing).toEqual(["schedule"]);
		expect(await provider.ensureSchedule(site)).toMatchObject({ kind: "schedule", created: true });
		expect((await provider.inspect(site)).missing).toEqual([]);
	});

	it("refuses a site's schedule by name when the platform has none left", async (test) => {
		if (!run.platform.exhaustSchedules) return test.skip();
		const fleet = run.fleet();
		await run.platform.exhaustSchedules();

		await expect(run.createSite(fleet)).rejects.toMatchObject({ code: "SCHEDULE_LIMIT" });
		expect((await run.inspect(fleet)).found.domain).toBeUndefined();
	});

	it("lists the site keys that have resources under a prefix", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		const provider = run.provider();
		await provider.ensureDatabase(run.spec(fleet));
		await run.createSite(fleet, "corner");

		const keys = await provider.listSiteKeys(run.spec(fleet).namePrefix);

		expect(keys.toSorted()).toEqual(["bakery", "corner"]);
		expect(await provider.listSiteKeys("elsewhere")).toEqual([]);
	});

	it("deletes the resources it is asked to, and no other site's", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		const provider = run.provider();
		await run.createSite(fleet);
		await run.createSite(fleet, "corner");
		const scheduled = (await provider.inspect(run.spec(fleet))).found.schedule !== undefined;

		await provider.deleteResources(run.spec(fleet), ["domain", "schedule"]);
		expect((await provider.inspect(run.spec(fleet))).missing.toSorted()).toEqual(
			scheduled ? ["domain", "schedule"] : ["domain"],
		);

		await provider.deleteResources(run.spec(fleet), EVERY_KIND);
		expect((await provider.inspect(run.spec(fleet))).found).toEqual({});
		expect(await provider.ensureOtherStorage(run.spec(fleet), run.build)).toEqual([
			expect.objectContaining({ created: true }),
		]);
		expect((await provider.inspect(run.spec(fleet, "corner"))).missing).toEqual([]);
		await provider.deleteResources(run.spec(fleet), EVERY_KIND);
	});

	it("deletes one site's resources and leaves a site whose key starts with the same letters", async () => {
		const fleet = run.fleet({ bakery: {}, "bakery-two": {} });
		await run.createSite(fleet, "bakery");
		await run.createSite(fleet, "bakery-two");

		await run.provider().deleteResources(run.spec(fleet, "bakery"), EVERY_KIND);

		expect((await run.inspect(fleet, "bakery")).found).toEqual({});
		expect((await run.inspect(fleet, "bakery-two")).missing).toEqual([]);
	});

	it("deletes a site that shares a binding whose name would be another site's database", async () => {
		const other = `shop-${OTHER_STORAGE.toLowerCase()}`;
		const fleet = run.fleet({ shop: { sharedBindings: [OTHER_STORAGE] }, [other]: {} });
		const provider = run.provider();
		await run.createSite(fleet, "shop");
		await provider.ensureDatabase(run.spec(fleet, other));

		await provider.deleteResources(run.spec(fleet, "shop"), EVERY_KIND);

		expect((await run.inspect(fleet, "shop")).found).toEqual({});
		expect((await run.inspect(fleet, other)).found.database).toBeDefined();
	});

	it("deletes only the kinds it is asked to delete", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const before = await run.inspect(fleet);

		await run.provider().deleteResources(run.spec(fleet), ["domain"]);

		const after = await run.inspect(fleet);
		expect(after.missing).toEqual(["domain"]);
		expect({ ...after.found, domain: before.found.domain }).toEqual(before.found);
	});

	it("changes nothing in a dry run and reports each change it would make", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		const lines: string[] = [];
		const provider = run.provider({ dryRun: true, log: (line) => lines.push(line) });

		const database = await provider.ensureDatabase(site);
		await provider.ensureMediaStorage(site);
		await provider.ensureSessionStore(site);
		await provider.ensureOtherStorage(site, run.build);
		const config = await provider.writeDeployConfig(site, run.build);
		await provider.deploy(site, config.path, { CONFORMANCE_SECRET: "conformance-secret-value" });
		await provider.ensureSchedule(site);
		await provider.attachDomain(site);

		expect(database).toMatchObject({ name: site.names.database, created: true });
		expect((await run.inspect(fleet)).found).toEqual({});
		const report = lines.join("\n");
		expect(report).toContain(site.names.database);
		expect(report).toContain(site.names.mediaStorage);
		expect(report).toContain(site.names.domain);
		expect(report).not.toContain("conformance-secret-value");
		for (const variable of provider.credentialEnv) {
			expect(report).not.toContain(run.platform.env[variable]);
		}
	});

	it("removes and deletes nothing in a dry run", async () => {
		const fleet = run.fleet();
		const site = run.spec(fleet);
		await run.createSite(fleet);
		const storage = await run.provider().connectMediaStorage(site);
		await storage.upload({
			key: "seed/logo.png",
			body: new Uint8Array([137, 80, 78, 71]),
			contentType: "image/png",
		});
		const before = await run.inspect(fleet);
		const lines: string[] = [];
		const provider = run.provider({ dryRun: true, log: (line) => lines.push(line) });

		await provider.removeSchedule(site);
		await provider.detachDomain(site);
		await provider.deleteResources(site, EVERY_KIND);

		expect(await run.inspect(fleet)).toEqual(before);
		expect(await storage.exists("seed/logo.png")).toBe(true);
		expect(lines.join("\n")).toContain(site.names.deployment);
	});

	describe("the deployment config in a site's repository", () => {
		const projectDir = () => join(run.root, "repository");
		const contents = async (files: string[]) =>
			Promise.all(files.map((file) => readFile(join(projectDir(), file), "utf8")));

		beforeEach(async (test) => {
			if (!run.platform.provider.writeRepositoryConfig || !run.platform.prepareRepositoryProject) {
				test.skip();
				return;
			}
			await mkdir(projectDir(), { recursive: true });
			await run.platform.prepareRepositoryProject(projectDir(), { otherStorage: OTHER_STORAGE });
		});

		it("writes files inside the project, without a credential, and the site's other storage", async () => {
			const fleet = run.fleet();
			const site = run.spec(fleet);
			const provider = run.provider();
			await provider.ensureDatabase(site);
			await provider.ensureMediaStorage(site);
			await provider.ensureSessionStore(site);

			const written = await provider.writeRepositoryConfig!(site, projectDir());

			expect(written.files.length).toBeGreaterThan(0);
			for (const file of written.files) {
				expect(isAbsolute(file) || file.split(PATH_SEPARATOR_PATTERN).includes("..")).toBe(false);
			}
			const text = (await contents(written.files)).join("\n");
			for (const variable of provider.credentialEnv) {
				expect(text).not.toContain(run.platform.env[variable]);
			}
			expect(written.otherStorage).toMatchObject([
				{
					kind: "otherStorage",
					binding: OTHER_STORAGE,
					name: otherStorageName(site, OTHER_STORAGE),
					created: true,
					bound: false,
				},
			]);
		});

		it("changes nothing when it is called again, until the site's domain is attached", async () => {
			const fleet = run.fleet();
			const site = run.spec(fleet);
			const provider = run.provider();
			await run.createSite(fleet);
			await provider.detachDomain(site);
			const first = await provider.writeRepositoryConfig!(site, projectDir());
			const before = await contents(first.files);

			const again = await provider.writeRepositoryConfig!(site, projectDir());

			expect(again.files).toEqual([]);
			expect(again.otherStorage).toMatchObject([
				{ binding: OTHER_STORAGE, created: false, bound: true },
			]);
			expect(await contents(first.files)).toEqual(before);

			await provider.attachDomain(site);
			const withDomain = await provider.writeRepositoryConfig!(site, projectDir());

			expect(withDomain.files.length).toBeGreaterThan(0);
			expect((await contents(withDomain.files)).join("\n")).toContain(site.names.domain);
			expect((await provider.writeRepositoryConfig!(site, projectDir())).files).toEqual([]);
		});

		it("writes nothing in a dry run, and reports what it would write", async () => {
			const fleet = run.fleet();
			const site = run.spec(fleet);
			const lines: string[] = [];
			const before = await readdir(projectDir(), { recursive: true });

			const written = await run.provider({ dryRun: true, log: (line) => lines.push(line) })
				.writeRepositoryConfig!(site, projectDir());

			expect(written.files.length).toBeGreaterThan(0);
			expect(await readdir(projectDir(), { recursive: true })).toEqual(before);
			expect((await run.inspect(fleet)).found).toEqual({});
			expect(lines.join("\n")).toContain(site.names.deployment);
		});

		it("says in a dry run which of the site's other storage exists, and creates none", async () => {
			const fleet = run.fleet();
			const site = run.spec(fleet);
			const planned = async () => {
				const provider = run.provider({ dryRun: true, log: () => {} });
				return (await provider.writeRepositoryConfig!(site, projectDir())).otherStorage;
			};

			expect(await planned()).toMatchObject([{ binding: OTHER_STORAGE, created: true }]);

			const [created] = await run.provider().ensureOtherStorage(site, run.build);
			expect(created).toMatchObject({ binding: OTHER_STORAGE, created: true });
			expect(await planned()).toMatchObject([
				{ binding: OTHER_STORAGE, name: created!.name, created: false },
			]);
		});

		it("says what the repository's pipeline needs without a credential's value", () => {
			const provider = run.provider();
			if (!provider.pipelineSetup) return;

			const lines = provider.pipelineSetup(run.spec(run.fleet()));

			expect(lines.length).toBeGreaterThan(0);
			for (const variable of provider.credentialEnv) {
				expect(lines.join("\n")).not.toContain(run.platform.env[variable]);
			}
		});
	});
}
