import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Writes what `@astrojs/cloudflare` 15 builds for a project like the starter:
 * `cloudflare.config.ts` and Cloudflare's Build Output in `.cloudflare/output/v1/`.
 * `worker` replaces fields of the Worker config, and its `env` adds bindings.
 */
export async function writeBuildOutput(
	projectDir: string,
	worker: Record<string, unknown> & { env?: Record<string, unknown> } = {},
	root: Record<string, unknown> = {},
): Promise<string> {
	await writeFile(
		join(projectDir, "cloudflare.config.ts"),
		'import { defineConfig } from "cf/config";\n\nexport default defineConfig({ worker: { name: "shared-project" } });\n',
	);
	const dir = join(projectDir, ".cloudflare", "output", "v1");
	const workerDir = join(dir, "workers", "default");
	await mkdir(join(workerDir, "bundle", "chunks"), { recursive: true });
	await mkdir(join(workerDir, "assets"), { recursive: true });
	await writeFile(join(workerDir, "bundle", "entry.mjs"), "export default {};\n");
	await writeFile(join(workerDir, "bundle", "chunks", "page.mjs"), "export const page = 1;\n");
	await writeFile(join(workerDir, "assets", "index.html"), "<!doctype html>\n");
	await writeFile(
		join(dir, "config.json"),
		JSON.stringify({
			producer: { name: "@cloudflare/vite-plugin", version: "2.0.3" },
			buildContext: { isPreview: false, mode: "production" },
			...root,
		}),
	);
	const { env, ...fields } = worker;
	await writeFile(
		join(workerDir, "worker.config.json"),
		JSON.stringify({
			name: "shared-project",
			compatibilityDate: "2026-02-24",
			compatibilityFlags: ["nodejs_compat"],
			triggers: [{ type: "scheduled", schedule: "* * * * *" }],
			env: {
				DB: { type: "d1", name: "shared-project" },
				MEDIA: { type: "r2", name: "shared-project-media" },
				EMDASH_ROOMS: {
					type: "durable-object",
					worker: "shared-project",
					exportName: "EmDashRoom",
				},
				SESSION: { type: "kv" },
				IMAGES: { type: "images" },
				ASSETS: { type: "assets" },
				...env,
			},
			exports: { EmDashRoom: { type: "durable-object", storage: "sqlite" } },
			manifest: { type: "partial", mainModule: "entry.mjs", modules: {} },
			...fields,
		}),
	);
	return workerDir;
}
