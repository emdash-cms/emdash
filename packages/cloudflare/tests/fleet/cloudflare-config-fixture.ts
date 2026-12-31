import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const CONFIG_IMPORT_PATTERN = /(["'])cf\/config\1/g;

/** The URL of the file that `cf/config` is, for a config that sits outside any project. */
export function configModule(): string {
	const manifest = createRequire(import.meta.url).resolve("cf/package.json");
	const { exports } = JSON.parse(readFileSync(manifest, "utf8"));
	return pathToFileURL(join(dirname(manifest), exports["./config"].import)).href;
}

/**
 * Runs a `cloudflare.config.ts` that holds no TypeScript syntax with the real
 * `cf/config`, and returns the config it exports.
 */
export async function evaluateCloudflareConfig(
	text: string,
	dir: string,
): Promise<{ worker: Record<string, any> } & Record<string, unknown>> {
	const file = join(dir, `cloudflare.config.${randomUUID()}.mjs`);
	await writeFile(file, text.replace(CONFIG_IMPORT_PATTERN, JSON.stringify(configModule())));
	const module = await import(/* @vite-ignore */ pathToFileURL(file).href);
	return module.default;
}
