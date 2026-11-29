import { describe } from "vitest";

import { adoptTests } from "./adopt.js";
import { providerContractTests } from "./contract.js";
import { useConformancePlatform, type ConformanceHarness } from "./harness.js";

/**
 * The tests a fleet provider has to pass. Call it from a test file with a
 * harness that creates an empty platform for each test.
 */
export function describeProviderConformance(name: string, harness: ConformanceHarness): void {
	describe(`fleet provider conformance: ${name}`, () => {
		const run = useConformancePlatform(harness);

		describe("the contract", () => providerContractTests(run));
		describe("adopt", () => adoptTests(run));
	});
}
