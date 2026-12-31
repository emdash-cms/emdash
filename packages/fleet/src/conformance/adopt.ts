import { expect, it } from "vitest";

import { adopt } from "../adopt.js";
import type { LoadedFleet } from "../config.js";
import { FleetProviderError } from "../provider.js";
import type { SiteResult } from "../result.js";
import { OTHER_STORAGE, type ConformanceRun } from "./harness.js";

function statuses(site: SiteResult): Record<string, string> {
	return Object.fromEntries(site.steps.map((step) => [step.name, step.status]));
}

/** `adopt` for a `shared` site. */
export function adoptTests(run: ConformanceRun): void {
	const options = () => ({
		env: run.platform.env,
		fetch: run.platform.fetchSite,
	});
	/** Options whose fetch records each URL it is asked for. */
	const counting = (sent: string[]) => {
		const fetch: typeof globalThis.fetch = async (input, init) => {
			sent.push(input instanceof Request ? input.url : input.toString());
			return run.platform.fetchSite(input, init);
		};
		return { ...options(), fetch };
	};

	const writeOption = async (fleet: LoadedFleet, name: string, value: unknown) => {
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db
				.insertInto("options")
				.values({ name, value: JSON.stringify(value) })
				.execute();
		} finally {
			await db.destroy();
		}
	};
	const writeMarker = (fleet: LoadedFleet, marker: { origin: string; removedAt?: string }) =>
		writeOption(fleet, "emdash:fleet", { fleet: fleet.name, key: "bakery", ...marker });
	/** A site that exists on the platform and whose setup is complete, without a user. */
	const setUpSite = async (fleet: LoadedFleet) => {
		await run.createSite(fleet);
		await writeOption(fleet, "emdash:setup_complete", true);
	};

	it("doesn't adopt a site whose setup never finished, and sends nothing to it", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", counting(sent));

		expect(statuses(result.sites[0]!)).toMatchObject({ marker: "failed" });
		expect(result.sites[0]?.error?.message).toContain("the site's setup isn't complete");
		expect(sent).toEqual([]);
	});

	it("names a database without a user in its marker step", async () => {
		const fleet = run.fleet();
		await setUpSite(fleet);

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.find((step) => step.name === "marker")?.detail).toContain(
			"the database has no user yet",
		);
	});

	it("adopts a site whose resources and database match, and changes nothing", async () => {
		const fleet = run.fleet();
		await setUpSite(fleet);

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps.map((step) => [step.name, step.status])).toEqual([
			["resources", "done"],
			["database", "done"],
			["marker", "done"],
			["health", "done"],
		]);
		expect(run.observed.calls.toSorted()).toEqual(["boundDatabase", "connectDatabase", "inspect"]);
	});

	it("doesn't adopt a URL that isn't an EmDash site", async () => {
		const fleet = run.fleet();
		await setUpSite(fleet);
		await run.provider().detachDomain(run.spec(fleet));

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!)).toMatchObject({ marker: "done", health: "failed" });
	});

	it("sends nothing to a site whose marker says it was removed", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		await writeMarker(fleet, { origin: "provisioned", removedAt: "2026-12-01T09:00:00.000Z" });
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", counting(sent));

		expect(statuses(result.sites[0]!)).toEqual({ marker: "failed" });
		expect(result.sites[0]?.error).toMatchObject({
			code: "SITE_REMOVED",
			message: expect.stringContaining(
				"the site was removed on 2026-12-01T09:00:00.000Z. To bring it back, run reconcile --site bakery --restore",
			),
		});
		expect(sent).toEqual([]);
	});

	it("finds a removal in the database found by name when the site runs on another one", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(fleet);
		await run.createSite(fleet, "corner");
		const { database } = run.spec(fleet, "corner").names;
		const renamed = run.fleet({ bakery: { resources: { database } } });
		await writeMarker(renamed, { origin: "adopted", removedAt: "2026-12-01T09:00:00.000Z" });
		const sent: string[] = [];

		const result = await adopt(renamed, "bakery", counting(sent));

		expect(result.sites[0]?.error?.code).toBe("SITE_REMOVED");
		expect(sent).toEqual([]);
	});

	it.each([
		{ other: "fleet", owner: { fleet: "another-agency", key: "bakery" } },
		{ other: "site of the fleet", owner: { fleet: "conformance", key: "corner" } },
	])(
		"doesn't adopt a site whose database belongs to another $other, and names the owner",
		async ({ owner }) => {
			const fleet = run.fleet();
			await run.createSite(fleet);
			await writeMarker(fleet, {
				...owner,
				origin: "provisioned",
				removedAt: "2026-12-01T09:00:00.000Z",
			});
			const sent: string[] = [];

			const result = await adopt(fleet, "bakery", counting(sent));

			expect(statuses(result.sites[0]!)).toMatchObject({ marker: "failed" });
			expect(result.sites[0]?.error?.message).toContain(
				`belongs to the site "${owner.key}" of the fleet "${owner.fleet}"`,
			);
			expect(sent).toEqual([]);
		},
	);

	it("doesn't adopt a site whose traffic is split, and sends nothing to it", async (test) => {
		if (!run.platform.splitDeployment) return test.skip();
		const fleet = run.fleet();
		await run.createSite(fleet);
		await run.platform.splitDeployment(run.spec(fleet));
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", counting(sent));

		expect(statuses(result.sites[0]!)).toEqual({ resources: "done", database: "failed" });
		expect(result.sites[0]?.error?.code).toBe("DEPLOYMENT_SPLIT");
		expect(sent).toEqual([]);
	});

	it("doesn't adopt a site that runs on another database than the one under its name", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(fleet);
		await run.provider().ensureDatabase(run.spec(fleet, "corner"));
		const renamed = run.fleet({
			bakery: { resources: { database: run.spec(fleet, "corner").names.database } },
		});

		const result = await adopt(renamed, "bakery", options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!)).toMatchObject({ resources: "done", database: "failed" });
		const message = result.sites[0]?.error?.message;
		expect(message).toContain(
			`the database ${run.spec(fleet, "corner").names.database}, found by name, isn't the one the site runs on, ${run.spec(fleet).names.database}.`,
		);
		expect(message).toContain("under `resources` in the entry");
		expect(message).toContain('run `deploy` for "bakery" if the site should move to the one found');
	});

	it("doesn't advise naming the database of a running site when that one was deleted", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(fleet);
		await run.provider().deleteResources(run.spec(fleet), ["database"]);
		const other = await run.provider().ensureDatabase(run.spec(fleet, "corner"));
		const renamed = run.fleet({ bakery: { resources: { database: other.name } } });

		const result = await adopt(renamed, "bakery", options());

		const message = result.sites[0]?.error?.message;
		expect(message).toContain("is bound to the deleted database");
		expect(message).not.toContain("under `resources`");
	});

	it("doesn't advise naming a database when the running site's one was deleted and there is no other", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		await run.provider().deleteResources(run.spec(fleet), ["database"]);

		const result = await adopt(fleet, "bakery", options());

		const message = result.sites[0]?.error?.message;
		expect(message).toContain("is bound to the deleted database");
		expect(message).not.toContain("under `resources`");
	});

	it("advises naming only what still exists when the running site's database was deleted", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		await run.provider().deleteResources(run.spec(fleet), ["database", "otherStorage"]);
		const database = `${run.spec(fleet).names.database}-other`;
		const renamed = run.fleet({ bakery: { resources: { database } } });
		const site = run.spec(renamed);
		await run.provider().ensureDatabase(site);
		const [other] = await run.provider().ensureOtherStorage(site, run.build);

		const result = await adopt(renamed, "bakery", options());

		expect(statuses(result.sites[0]!)).toEqual({ resources: "failed" });
		const message = result.sites[0]?.error?.message;
		expect(message).toContain("is bound to the deleted database");
		expect(message).toContain(`${other!.name}, found by name, isn't the one the site runs on`);
		expect(message).not.toContain(`the database ${site.names.database}`);
	});

	it("doesn't adopt a site that runs on other storage than the one under its name, and names both ways", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const site = run.spec(fleet);
		await run.provider().deleteResources(site, ["otherStorage"]);
		const [other] = await run.provider().ensureOtherStorage(site, run.build);
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", counting(sent));

		expect(statuses(result.sites[0]!)).toEqual({ resources: "failed" });
		const message = result.sites[0]?.error?.message;
		expect(message).toContain(`${other!.name}, found by name, isn't the one the site runs on`);
		expect(message).toContain("under `resources` in the entry");
		expect(message).toContain('run `deploy` for "bakery" if the site should move to the one found');
		expect(sent).toEqual([]);
	});

	it("names the database too when the site runs on other storage and another database", async () => {
		const sites = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(sites);
		const { database } = run.spec(sites, "corner").names;
		await run.provider().ensureDatabase(run.spec(sites, "corner"));
		const fleet = run.fleet({ bakery: { resources: { database } } });
		const site = run.spec(fleet);
		await run.provider().deleteResources(site, ["otherStorage"]);
		const [other] = await run.provider().ensureOtherStorage(site, run.build);

		const result = await adopt(fleet, "bakery", options());

		expect(statuses(result.sites[0]!)).toEqual({ resources: "failed" });
		const message = result.sites[0]?.error?.message;
		expect(message).toContain(`the database ${site.names.database}`);
		expect(message).toContain(other!.name);
		expect(message).toContain("found by name, aren't the ones the site runs on");
	});

	it("adopts a site whose other storage the provider can't name, and says it didn't check it", async () => {
		await setUpSite(run.fleet());
		const neighbour = `bakery-${OTHER_STORAGE.toLowerCase()}`;
		const fleet = run.fleet({ bakery: {}, [neighbour]: {} });
		expect((await run.inspect(fleet, "bakery")).otherStorage).toBeUndefined();

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.status).toBe("done");
		const detail = result.sites[0]?.steps.find((step) => step.name === "resources")?.detail;
		expect(detail).toContain("the provider can't name the site's other storage");
		expect(detail).toContain("run `adopt` again before the first deploy");
	});

	it("doesn't adopt a site whose resources are missing", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(fleet);
		const elsewhere = run.fleet({
			corner: { url: run.platform.siteUrl("bakery") },
		});

		const result = await adopt(elsewhere, "corner", options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!)).toEqual({ resources: "failed" });
	});

	it.each([
		["fleet", (fleet: string) => ({ fleet: `${fleet}\n✓ health`, key: "bakery" })],
		["key", (fleet: string) => ({ fleet, key: "bakery\n✓ health" })],
	] as const)(
		"doesn't adopt a site whose marker holds a %s this version can't read",
		async (_, names) => {
			const fleet = run.fleet();
			await run.createSite(fleet);
			const db = await run.provider().connectDatabase(run.spec(fleet));
			try {
				await db.deleteFrom("options").where("name", "=", "emdash:fleet").execute();
				await db
					.insertInto("options")
					.values({
						name: "emdash:fleet",
						value: JSON.stringify({ ...names(fleet.name), origin: "provisioned" }),
					})
					.execute();
			} finally {
				await db.destroy();
			}

			const result = await adopt(fleet, "bakery", options());

			expect(statuses(result.sites[0]!)).toMatchObject({ marker: "failed" });
			expect(result.sites[0]?.error?.message).toContain(
				"the database holds a fleet marker this version can't read",
			);
		},
	);

	it("reports a request the platform refused under the provider's code", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		run.observed.failNext = "inspect";
		run.observed.failure = new FleetProviderError(
			"RATE_LIMITED",
			"The platform refused the request.",
		);

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.error).toEqual({
			code: "RATE_LIMITED",
			message: "The platform refused the request.",
		});
	});

	it("keeps a message in another script readable, and its control characters out", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		run.observed.failNext = "inspect";
		run.observed.failure = new Error("Bäckerei \u001b[31mnicht gefunden\u202e \u30d1\u30f3");

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.error?.message).toBe("Bäckerei nicht gefunden? \u30d1\u30f3");
	});
}
