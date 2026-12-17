import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { MIGRATION_NAMES } from "emdash/db";

/** The `emdash` version the fixture project's build reports. */
export const FIXTURE_VERSION = "1.6.0-conformance";

/**
 * Writes what the fleet commands read from a built project: its manifest of
 * core migrations. The project has no seed file, so setup applies the default
 * seed. A provider's harness adds its own build output.
 */
export async function writeProjectFixture(projectDir: string): Promise<void> {
	await mkdir(join(projectDir, ".emdash"), { recursive: true });
	await writeFile(
		join(projectDir, "package.json"),
		JSON.stringify({ name: "fleet-conformance-site", private: true, type: "module" }),
	);
	await writeFile(
		join(projectDir, ".emdash", "migrations.json"),
		JSON.stringify({
			schemaVersion: 1,
			emdashVersion: FIXTURE_VERSION,
			migrationSet: { names: MIGRATION_NAMES, fingerprint: "0".repeat(64) },
			i18n: null,
			database: { type: "sqlite", executorEntrypoint: "fixture", executorConfig: {} },
		}),
	);
}
