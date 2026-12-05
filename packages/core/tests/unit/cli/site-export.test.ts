import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { downloadExport } from "../../../src/cli/site/export.js";
import type { TransferRuntime } from "../../../src/cli/site/shared.js";
import type { EmDashClient, TransferOperation } from "../../../src/client/index.js";
import { canonicalJson } from "../../../src/transfer/format/canonical.js";
import { packageDigest, sha256Hex } from "../../../src/transfer/format/digest.js";
import { buildGoldenPackage } from "../../utils/transfer/golden-package.js";
import { createMemoryStorage } from "../../utils/transfer/memory-storage.js";

const encoder = new TextEncoder();

const runtime: TransferRuntime = {
	reporter: { info: () => {}, warn: () => {} },
	retry: { attempts: 1, baseDelayMs: 1 },
	sleep: async () => {},
};

describe("downloadExport", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-export-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("refuses an export that lists the same file content under several paths", async () => {
		const golden = await buildGoldenPackage(createMemoryStorage());
		const chunk = encoder.encode("x".repeat(1024));
		const chunkDigest = await sha256Hex(chunk);
		const paths = Array.from(
			{ length: 50 },
			(_, seq) => `records/entry/${String(seq).padStart(6, "0")}.ndjson`,
		);
		const index = encoder.encode(
			paths
				.map(
					(path) =>
						`${canonicalJson({ path, bytes: chunk.byteLength, sha256: chunkDigest, records: 1 })}\n`,
				)
				.join(""),
		);
		const manifest = {
			...golden.manifest,
			records: { entry: { count: paths.length, chunks: paths.length } },
			media: { count: 0, totalBytes: 0 },
			files: { count: paths.length, totalBytes: chunk.byteLength * paths.length },
			index: [
				{
					path: "index/000000.ndjson",
					bytes: index.byteLength,
					sha256: await sha256Hex(index),
					entries: paths.length,
				},
			],
		};
		const manifestBytes = encoder.encode(canonicalJson(manifest));
		const operation = {
			id: "op",
			packageDigest: await packageDigest(manifest),
		} as TransferOperation;
		const client = {
			transferExportManifest: async () => manifestBytes,
			transferExportFile: async (_id: string, path: string) => {
				const bytes = path.startsWith("index/") ? index : chunk;
				return { body: new Response(bytes).body!, bytes: bytes.byteLength, sha256: null };
			},
		} as unknown as EmDashClient;

		const output = join(dir, "site.emdash");
		await expect(downloadExport(client, operation, output, runtime)).rejects.toMatchObject({
			code: "TRANSFER_MANIFEST_INVALID",
		});
		expect(existsSync(output)).toBe(false);
	});
});
