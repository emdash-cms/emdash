import { describe } from "vitest";

import { adoptTests } from "./adopt.js";
import { useCommands } from "./commands.js";
import { providerContractTests } from "./contract.js";
import { deployTests } from "./deploy.js";
import { useConformancePlatform, type ConformanceHarness } from "./harness.js";
import { provisionTests } from "./provision.js";
import { reconcileTests } from "./reconcile.js";
import { removeTests, restoreTests } from "./remove.js";

/**
 * The tests a fleet provider has to pass. Call it from a test file with a
 * harness that creates an empty platform for each test.
 */
export function describeProviderConformance(name: string, harness: ConformanceHarness): void {
	describe(`fleet provider conformance: ${name}`, () => {
		const run = useConformancePlatform(harness);
		const commands = useCommands(run);

		describe("the contract", () => providerContractTests(run));
		describe("adopt", () => adoptTests(run));
		describe("provision", () => provisionTests(run, commands));
		describe("reconcile", () => reconcileTests(run, commands));
		describe("deploy", () => deployTests(run, commands));
		describe("remove", () => removeTests(run, commands));
		describe("reconcile --restore", () => restoreTests(run, commands));
	});
}
