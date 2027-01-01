import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const docsDirectory = resolve(import.meta.dirname, "..");
const workerDirectory = resolve(docsDirectory, ".cloudflare/output/v1/workers/default");
const workerConfigPath = resolve(workerDirectory, "worker.config.json");
const workerConfig = JSON.parse(readFileSync(workerConfigPath, "utf8"));

const mainModule = workerConfig.manifest?.mainModule;
if (
	typeof mainModule !== "string" ||
	mainModule.length === 0 ||
	!existsSync(resolve(workerDirectory, "bundle", mainModule))
) {
	throw new Error("The generated Cloudflare deployment does not contain a Worker entrypoint.");
}

const assetsDirectory = resolve(workerDirectory, "assets");
if (workerConfig.env?.ASSETS?.type !== "assets" || !existsSync(assetsDirectory)) {
	throw new Error("The generated Cloudflare Worker does not contain the static asset binding.");
}

if (workerConfig.env?.AI_SEARCH?.type !== "ai-search") {
	throw new Error("The generated Cloudflare Worker does not contain the docs search binding.");
}

console.log("Generated Cloudflare deployment contains the docs Worker and static assets.");
