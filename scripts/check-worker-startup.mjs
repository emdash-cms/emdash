#!/usr/bin/env node

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultCfConfig = resolve(
	repoRoot,
	"templates/starter-cloudflare/.cloudflare/output/v1/workers/default/worker.config.json",
);
const defaultWranglerConfig = resolve(
	repoRoot,
	"templates/starter-cloudflare/dist/server/wrangler.json",
);
const configPath = process.argv[2]
	? resolve(process.argv[2])
	: existsSync(defaultCfConfig) || !existsSync(defaultWranglerConfig)
		? defaultCfConfig
		: defaultWranglerConfig;
const maxModules = 30;
const maxBytes = 2_000_000;
const staticImportPattern = /\b(?:import|export)\s+(?:[^"'()]*?\s+from\s*)?["']([^"']+)["']/g;
const sourceRegionPattern =
	/^(?:\/\/#region (.+)|\/\/ ((?:\.\.\/|packages\/|node_modules\/).+))$/gm;
const forbiddenSources = [
	{ label: "WordPress WXR importer", pattern: /(?:parse5|cli\/wxr|import\/wxr)/i },
	{ label: "Tiptap or ProseMirror", pattern: /(?:@tiptap|prosemirror)/i },
	{
		label: "plugin registry",
		pattern: /(?:registry-client|registry-moderation|registry-verification)/i,
	},
	{ label: "content media-usage refresh", pattern: /media\/usage\/content-refresh/i },
	{
		label: "media-usage maintenance",
		pattern: /media\/usage\/(?:activation|reconciliation|work)/i,
	},
	{
		label: "admin locale UI barrel or server/email/catalog modules",
		pattern:
			/(?:packages\/admin|@emdash-cms\/admin)\/(?:(?:src|dist)\/locales\/(?:(?:index|server|emails)\.[jt]s|[^/]+\/(?:server-)?messages\.mjs)|dist\/(?:(?:server-)?messages|load(?:Server)?Messages)-[^/]+\.js)|LocaleDirectionProvider/i,
	},
];

if (!existsSync(configPath)) {
	throw new Error(
		`Worker config not found at ${configPath}. Build the Cloudflare starter template first.`,
	);
}

const config = JSON.parse(readFileSync(configPath, "utf8"));
let buildRoot;
let entry;
if (typeof config.manifest?.mainModule === "string" && config.manifest.mainModule.length > 0) {
	buildRoot = resolve(dirname(configPath), "bundle");
	entry = resolve(buildRoot, config.manifest.mainModule);
} else if (typeof config.main === "string" && config.main.length > 0) {
	buildRoot = dirname(configPath);
	entry = isAbsolute(config.main) ? config.main : resolve(buildRoot, config.main);
} else {
	throw new Error(`${configPath} does not define a Worker main module.`);
}
if (!existsSync(entry)) {
	throw new Error(`Worker entrypoint not found at ${entry}.`);
}
const modules = new Set();
const pending = [entry];

while (pending.length > 0) {
	const file = pending.pop();
	if (!file || modules.has(file) || !existsSync(file)) continue;
	modules.add(file);

	const source = readFileSync(file, "utf8");
	staticImportPattern.lastIndex = 0;
	for (const match of source.matchAll(staticImportPattern)) {
		const specifier = match[1];
		if (!specifier?.startsWith(".")) continue;
		const dependency = resolve(dirname(file), specifier);
		if (dependency.startsWith(buildRoot)) pending.push(dependency);
	}
}

const eagerFiles = [...modules];
const eagerBytes = eagerFiles.reduce((total, file) => total + statSync(file).size, 0);
const sourceRegions = [];
for (const file of eagerFiles) {
	const source = readFileSync(file, "utf8");
	sourceRegionPattern.lastIndex = 0;
	for (const match of source.matchAll(sourceRegionPattern)) {
		const region = match[1] || match[2];
		if (region) sourceRegions.push(region);
	}
}

const forbidden = forbiddenSources.flatMap(({ label, pattern }) => {
	const matches = sourceRegions.filter((source) => pattern.test(source));
	return matches.length > 0 ? [{ label, matches: [...new Set(matches)] }] : [];
});

console.log(`Worker startup closure: ${eagerFiles.length} modules, ${eagerBytes} bytes`);
console.log(`Entry: ${relative(repoRoot, entry)}`);

const failures = [];
if (eagerFiles.length > maxModules) {
	failures.push(`${eagerFiles.length} eager modules exceeds the ${maxModules}-module limit`);
}
if (eagerBytes > maxBytes) {
	failures.push(`${eagerBytes} eager bytes exceeds the ${maxBytes}-byte limit`);
}
for (const group of forbidden) {
	failures.push(
		`${group.label} is statically reachable:\n${group.matches.map((item) => `  ${item}`).join("\n")}`,
	);
}

if (failures.length > 0) {
	console.error(`Worker startup closure check failed:\n${failures.join("\n")}`);
	process.exitCode = 1;
}
