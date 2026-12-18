import { expect, it } from "vitest";

import { adopt } from "../adopt.js";
import { FleetProviderError } from "../provider.js";
import type { SiteResult } from "../result.js";
import type { ConformanceRun } from "./harness.js";

function statuses(site: SiteResult): Record<string, string> {
	return Object.fromEntries(site.steps.map((step) => [step.name, step.status]));
}

/** `adopt` for a `shared` site. */
export function adoptTests(run: ConformanceRun): void {
	const options = () => ({
		env: run.platform.env,
		fetch: run.platform.fetchSite,
	});

	it("adopts a site whose resources and database match, and changes nothing", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);

		const result = await adopt(fleet, "bakery", options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(statuses(result.sites[0]!)).toEqual({
			health: "done",
			resources: "done",
			database: "done",
			marker: "done",
		});
		expect(run.observed.calls.toSorted()).toEqual(["boundDatabase", "connectDatabase", "inspect"]);
	});

	it("doesn't adopt a URL that isn't an EmDash site", async () => {
		const result = await adopt(run.fleet(), "bakery", options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!)).toEqual({ health: "failed" });
		expect(run.observed.calls).toEqual([]);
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
	});

	it("doesn't adopt a site whose resources are missing", async () => {
		const fleet = run.fleet({ bakery: {}, corner: {} });
		await run.createSite(fleet);
		const elsewhere = run.fleet({
			corner: { url: run.platform.siteUrl("bakery") },
		});

		const result = await adopt(elsewhere, "corner", options());

		expect(result.sites[0]?.status).toBe("failed");
		expect(statuses(result.sites[0]!)).toEqual({ health: "done", resources: "failed" });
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

		expect(result.sites[0]?.error?.message).toBe("Bäckerei ?[31mnicht gefunden? \u30d1\u30f3");
	});
}
