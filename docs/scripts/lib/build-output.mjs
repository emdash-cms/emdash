import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const LINE_BREAK = /\r?\n/;
const WHITESPACE = /\s+/;
const REDIRECT_STATUS = /^30[12378]!?$/;

function resolveAssetsDirectory(docsDirectory) {
	const cfWorkerDir = resolve(docsDirectory, ".cloudflare/output/v1/workers/default");
	const cfWorkerConfigPath = resolve(cfWorkerDir, "worker.config.json");
	if (existsSync(cfWorkerConfigPath)) {
		const workerConfig = JSON.parse(readFileSync(cfWorkerConfigPath, "utf8"));
		return workerConfig.env?.ASSETS?.type === "assets" ? resolve(cfWorkerDir, "assets") : undefined;
	}

	const deployConfigPath = resolve(docsDirectory, ".wrangler/deploy/config.json");
	if (existsSync(deployConfigPath)) {
		const deployConfig = JSON.parse(readFileSync(deployConfigPath, "utf8"));
		const workerConfigPath = resolve(dirname(deployConfigPath), deployConfig.configPath);
		const workerConfig = JSON.parse(readFileSync(workerConfigPath, "utf8"));
		const workerDirectory = dirname(workerConfigPath);
		return typeof workerConfig.assets?.directory === "string"
			? resolve(workerDirectory, workerConfig.assets.directory)
			: undefined;
	}

	throw new Error(
		`No Cloudflare build output found at ${cfWorkerConfigPath} or ${deployConfigPath}`,
	);
}

export function readDocsBuildOutput(docsDirectory = resolve(import.meta.dirname, "../..")) {
	const assetsDirectory = resolveAssetsDirectory(docsDirectory);
	const redirects = {};
	const redirectsPath = assetsDirectory && resolve(assetsDirectory, "_redirects");
	if (redirectsPath && existsSync(redirectsPath)) {
		for (const line of readFileSync(redirectsPath, "utf8").split(LINE_BREAK)) {
			const [from, destination, status] = line.trim().split(WHITESPACE);
			if (
				!from?.startsWith("/") ||
				from.includes("*") ||
				from.includes(":") ||
				!destination ||
				!REDIRECT_STATUS.test(status ?? "302")
			)
				continue;
			redirects[from] ??= destination;
		}
	}
	return { assetsDirectory, redirects };
}
