import { resolve } from "node:path";

import { build } from "vite";
import { beforeAll, describe, expect, it } from "vitest";

const CORE_ROOT = resolve(import.meta.dirname, "../../..");

const EXTERNAL_MODULES = [
	/^node:/,
	/^astro:/,
	/^cloudflare:/,
	/^virtual:emdash\//,
	"emdash",
	"emdash/plugin",
	"@libsql/kysely-libsql",
	"pg",
	/^@aws-sdk\//,
];

let staticModules: string[] = [];
let allModules: string[] = [];

beforeAll(async () => {
	const output = await build({
		configFile: false,
		logLevel: "silent",
		root: CORE_ROOT,
		ssr: {
			noExternal: true,
			external: EXTERNAL_MODULES,
		},
		build: {
			write: false,
			ssr: true,
			minify: false,
			rollupOptions: {
				input: resolve(CORE_ROOT, "src/astro/middleware.ts"),
				external: EXTERNAL_MODULES,
			},
		},
	});

	const items = (Array.isArray(output) ? output : [output]).flatMap((result) =>
		"output" in result ? result.output : [],
	);
	const chunks = items.filter((item) => item.type === "chunk");
	const chunkByFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
	const entry = chunks.find((chunk) => chunk.isEntry);
	if (!entry) {
		throw new Error("Expected SSR build to emit a middleware entry chunk");
	}

	const staticChunkFiles = new Set<string>();
	const queue = [entry.fileName];
	while (queue.length > 0) {
		const fileName = queue.pop()!;
		if (staticChunkFiles.has(fileName)) continue;
		staticChunkFiles.add(fileName);
		const chunk = chunkByFile.get(fileName);
		if (!chunk) continue;
		for (const imported of chunk.imports) {
			queue.push(imported);
		}
	}

	staticModules = [...staticChunkFiles]
		.flatMap((fileName) => Object.keys(chunkByFile.get(fileName)?.modules ?? {}))
		.map((id) => id.replaceAll("\\", "/"));
	allModules = chunks
		.flatMap((chunk) => Object.keys(chunk.modules))
		.map((id) => id.replaceAll("\\", "/"));
}, 60_000);

describe("middleware cold-start bundle closure", () => {
	it("keeps the migration runner and SQL migration modules out of the static closure", () => {
		expect(allModules.some((id) => id.endsWith("/src/database/migrations/runner.ts"))).toBe(true);
		expect(
			staticModules.filter(
				(id) =>
					id.endsWith("/src/database/migrations/runner.ts") ||
					/\/src\/database\/migrations\/\d{3}_/.test(id),
			),
		).toEqual([]);
	});

	it("keeps htmlparser2 and entities out of the static closure", () => {
		expect(allModules.some((id) => id.includes("/htmlparser2/"))).toBe(true);
		expect(
			staticModules.filter((id) => id.includes("/htmlparser2/") || id.includes("/entities/")),
		).toEqual([]);
	});
});
