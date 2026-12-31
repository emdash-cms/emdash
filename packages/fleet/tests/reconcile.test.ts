import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { useCommands } from "../src/conformance/commands.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import type { FleetProvider, ProviderContext } from "../src/provider.js";
import { provision } from "../src/provision.js";
import { reconcile } from "../src/reconcile.js";
import { localHarness } from "./helpers/local-platform.js";

/** Wraps a provider whose deployments are bound to no database. */
function boundToNoDatabase(provider: FleetProvider): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => boundToNoDatabase(target.withContext(context));
			}
			if (property === "boundDatabase") return async () => null;
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

describe("reconcile", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);

	const unboundFleet = () =>
		resolveFleetConfig(
			{
				name: "conformance",
				provider: boundToNoDatabase(run.platform.provider),
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(run.root, "fleet.config.ts"),
		);

	const options = () => ({
		select: { all: true },
		env: run.platform.env,
		dependencies: commands.dependencies,
	});

	it("fails a provisioned site whose deployment is bound to no database", async () => {
		await provision(run.fleet(), "bakery", commands.options());

		const result = await reconcile(unboundFleet(), options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "STORAGE_NOT_BOUND", message: "emdash-bakery is bound to no database" },
		});
	});

	it("fails an adopted site whose deployment is bound to no database", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();
		} finally {
			await db.destroy();
		}

		const result = await reconcile(unboundFleet(), options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "STORAGE_NOT_BOUND", message: "emdash-bakery is bound to no database" },
		});
	});

	it("gives a complete site whose Worker lost its encryption key a new one", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const path = join(run.root, "platform.json");
		const platform = JSON.parse(await readFile(path, "utf8"));
		platform.deployments[run.spec(fleet).names.deployment].secrets = [];
		await writeFile(path, JSON.stringify(platform));

		const result = await reconcile(fleet, options());

		expect(result.sites[0]?.steps.find((step) => step.name === "deploy")?.status).toBe("done");
		expect(await run.provider().listSecretNames(run.spec(fleet))).toEqual([
			"EMDASH_ENCRYPTION_KEY",
		]);
	});

	it("finishes the setup of a site that has its Admin and everything else", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db.deleteFrom("options").where("name", "=", "emdash:setup_complete").execute();

			const result = await reconcile(fleet, options());

			expect(result.sites[0]?.steps.find((step) => step.name === "setup")?.status).toBe("done");
			expect(
				await db
					.selectFrom("options")
					.select("value")
					.where("name", "=", "emdash:setup_complete")
					.executeTakeFirst(),
			).toEqual({ value: "true" });
		} finally {
			await db.destroy();
		}
	});
});
