import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { downloadExport } from "../../../src/cli/site/export.js";
import type { TransferRuntime } from "../../../src/cli/site/shared.js";
import type { EmDashClient, TransferOperation } from "../../../src/client/index.js";
import { readSitePackageArchive } from "../../../src/transfer/container/tar.js";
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

/** An export whose index lists `paths`, every one holding `chunk`. */
async function exportOf(
	paths: string[],
	chunk: Uint8Array,
): Promise<{ client: EmDashClient; operation: TransferOperation }> {
	const golden = await buildGoldenPackage(createMemoryStorage());
	const digest = await sha256Hex(chunk);
	const recordPaths = paths.filter((path) => path.startsWith("records/"));
	const mediaPaths = paths.filter((path) => path.startsWith("media/"));
	const index = encoder.encode(
		paths
			.map((path) =>
				canonicalJson({
					path,
					bytes: chunk.byteLength,
					sha256: digest,
					...(path.startsWith("records/") ? { records: 1 } : {}),
				}),
			)
			.map((line) => `${line}\n`)
			.join(""),
	);
	const manifest = {
		...golden.manifest,
		records: { entry: { count: recordPaths.length, chunks: recordPaths.length } },
		media: { count: mediaPaths.length, totalBytes: chunk.byteLength * mediaPaths.length },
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
	const operation = { id: "op", packageDigest: await packageDigest(manifest) } as TransferOperation;
	const client = {
		transferExportManifest: async () => manifestBytes,
		transferExportFile: async (_id: string, path: string) => {
			const bytes = path.startsWith("index/") ? index : chunk;
			return { body: new Response(bytes).body!, bytes: bytes.byteLength, sha256: null };
		},
	} as unknown as EmDashClient;
	return { client, operation };
}

describe("downloadExport", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-export-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("refuses an export that lists the same record chunk content under several paths", async () => {
		const chunk = encoder.encode("x".repeat(1024));
		const paths = Array.from(
			{ length: 50 },
			(_, seq) => `records/entry/${String(seq).padStart(6, "0")}.ndjson`,
		);
		const { client, operation } = await exportOf(paths, chunk);

		const output = join(dir, "site.emdash");
		await expect(downloadExport(client, operation, output, runtime)).rejects.toMatchObject({
			code: "TRANSFER_MANIFEST_INVALID",
		});
		expect(existsSync(output)).toBe(false);
	});

	it("writes a media file that matches a record chunk under both paths", async () => {
		const chunk = encoder.encode('{"id":"a","kind":"entry"}\n');
		const mediaPath = `media/${await sha256Hex(chunk)}`;
		const recordPath = "records/entry/000000.ndjson";
		const { client, operation } = await exportOf([mediaPath, recordPath], chunk);

		const output = join(dir, "site.emdash");
		await downloadExport(client, operation, output, runtime);
		const files = await readSitePackageArchive(readFileSync(output));
		expect(files.get(mediaPath)).toEqual(chunk);
		expect(files.get(recordPath)).toEqual(chunk);
	});
});
