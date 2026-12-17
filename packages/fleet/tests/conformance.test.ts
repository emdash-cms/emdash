import { runMigrations } from "emdash/db";
import { describe, expect, it } from "vitest";

import { providerContractTests } from "../src/conformance/contract.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { describeProviderConformance } from "../src/conformance/index.js";
import { localHarness } from "./helpers/local-platform.js";

describeProviderConformance("local test provider", localHarness());

describeProviderConformance(
	"local test provider without a session store or schedules",
	localHarness({ schedule: false, sessionStore: false }),
);

describe("the contract, with a provider that names no credential", () => {
	providerContractTests(useConformancePlatform(localHarness({ credentialEnv: [] })));
});

describe("the local test provider's database connections", () => {
	const run = useConformancePlatform(localHarness());

	it("refuse a write to a locked database without waiting for the lock", async () => {
		const site = run.spec(run.fleet());
		const provider = run.provider();
		await provider.ensureDatabase(site);
		const holder = await provider.connectDatabase(site);
		const other = await provider.connectDatabase(site);
		await runMigrations(holder);
		const option = (name: string) => ({ name, value: JSON.stringify(true) });

		let waited = 0;
		const refused: unknown = await holder.transaction().execute(async (trx) => {
			await trx.insertInto("options").values(option("conformance:held")).execute();
			const started = performance.now();
			try {
				await other.insertInto("options").values(option("conformance:refused")).execute();
				return undefined;
			} catch (error) {
				return error;
			} finally {
				waited = performance.now() - started;
			}
		});
		await holder.destroy();
		await other.destroy();

		expect(refused).toMatchObject({ message: expect.stringContaining("locked") });
		expect(waited).toBeLessThan(1000);
	});
});
