import type { Kysely } from "kysely";

import {
	handleImportAnalyze,
	handleImportCreate,
	handleImportFileUpload,
	handleImportMissing,
} from "../../../src/api/handlers/transfer.js";
import type { Database } from "../../../src/database/types.js";
import { analysisTargetContext } from "../../../src/transfer/analyze/target.js";
import type { Sha256Digest } from "../../../src/transfer/format/digest.js";
import { MANIFEST_PATH } from "../../../src/transfer/format/paths.js";
import { buildGoldenPackage } from "./golden-package.js";
import { createMemoryStorage, type MemoryStorage } from "./memory-storage.js";

const GOLDEN_PREFIX = "transfers/fixtures/golden/";
const TARGET = analysisTargetContext({
	i18n: { defaultLocale: "en", locales: ["en", "fr"] },
	maxUploadSize: 50 * 1024 * 1024,
});

export interface PlannedImport {
	id: string;
	packageDigest: Sha256Digest;
	planDigest: Sha256Digest;
}

function unwrap<T>(result: { success: true; data: T } | { success: false; error: unknown }): T {
	if (!result.success) throw new Error(JSON.stringify(result.error));
	return result.data;
}

/** The golden package uploaded and analyzed through the transfer API, ready to execute. */
export async function plannedGoldenImport(
	db: Kysely<Database>,
	storage: MemoryStorage,
	userId: string,
): Promise<PlannedImport> {
	const source = createMemoryStorage();
	await buildGoldenPackage(source, { prefix: GOLDEN_PREFIX });
	const packageFiles = new Map(
		Array.from(source.files, ([key, file]) => [key.slice(GOLDEN_PREFIX.length), file.body]),
	);
	const created = unwrap(
		await handleImportCreate(db, storage, { userId, manifest: packageFiles.get(MANIFEST_PATH)! }),
	);
	const id = created.operation.id;
	for (;;) {
		const missing = unwrap(await handleImportMissing(db, id, { limit: 100 }));
		if (missing.items.length === 0) break;
		for (const file of missing.items) {
			const bytes = packageFiles.get(file.path)!;
			unwrap(
				await handleImportFileUpload(db, storage, {
					operationId: id,
					path: file.path,
					contentLength: bytes.byteLength,
					body: new Response(bytes).body,
					maxBlobBytes: 50 * 1024 * 1024,
				}),
			);
		}
	}
	for (;;) {
		const step = unwrap(
			await handleImportAnalyze(db, storage, { operationId: id, target: TARGET }),
		);
		if (step.nextRequestInMs === null) {
			return { id, packageDigest: step.operation.packageDigest!, planDigest: step.planDigest! };
		}
	}
}
