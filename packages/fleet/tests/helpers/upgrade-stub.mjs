#!/usr/bin/env node
// A stand-in for the `upgrade-emdash` command line. It takes the same options
// and prints the same plan, and reads the "npm registry" from a JSON file:
//
//   { "tags": { "latest": "1.6.0" }, "packages": ["emdash"], "plans": ["1.6.0", "1.6.1"],
//     "failApply": "message", "installs": "1.6.1", "ranges": ["emdash"] }
//
// `plans`: the versions that successive plans resolve `latest` to, for a
// release that comes out in the middle of a run. `installs`: the version an
// apply installs, whatever the plan said. `ranges`: packages whose range in
// package.json the update changes although the release is installed already.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const [registryFile, ...args] = process.argv.slice(2);
const options = { cwd: process.cwd(), tag: "latest", json: false, yes: false, dryRun: false };
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	if (arg === "--cwd") options.cwd = args[++index];
	else if (arg === "--to") options.tag = args[++index];
	else if (arg === "--json") options.json = options.dryRun = true;
	else if (arg === "--dry-run") options.dryRun = true;
	else if (arg === "--yes") options.yes = true;
	else fail(`Unknown option: ${arg}`);
}

function fail(message) {
	process.stdout.write(`\u001B[31m■\u001B[39m  ${message}\n`);
	process.exit(1);
}

const registry = JSON.parse(readFileSync(registryFile, "utf8"));
appendFileSync(
	join(dirname(registryFile), "upgrade-calls.jsonl"),
	`${JSON.stringify({ mode: options.yes ? "apply" : "plan", cwd: options.cwd, env: process.env })}\n`,
);

const root = resolve(options.cwd);
const manifestPath = join(root, "package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const names = registry.packages ?? ["emdash"];

function installed(name) {
	for (let directory = root; ; directory = dirname(directory)) {
		const path = join(directory, "node_modules", name, "package.json");
		if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")).version;
		if (dirname(directory) === directory)
			fail(
				`Install the project's dependencies before running upgrade-emdash (${name} is missing).`,
			);
	}
}

function target() {
	if (!options.yes && registry.plans?.length > 0) {
		const [next, ...rest] = registry.plans;
		writeFileSync(registryFile, JSON.stringify({ ...registry, plans: rest }));
		return next;
	}
	const version = registry.tags?.[options.tag];
	if (!version) fail(`emdash has no ${options.tag} release.`);
	return version;
}

const version = target();
const current = installed("emdash");
const dependencies = Object.keys(manifest.dependencies ?? {})
	.filter(
		(name) =>
			names.includes(name) &&
			(installed(name) !== version || (registry.ranges ?? []).includes(name)),
	)
	.map((name) => ({
		name,
		section: "dependencies",
		from: manifest.dependencies[name],
		to: manifest.dependencies[name],
		fromVersion: installed(name),
		toVersion: version,
	}));
const guidePath = join(root, ".emdash", "UPGRADE.md");
const plan = {
	projectRoot: root,
	packageManager: "npm",
	tag: options.tag,
	dependencies,
	changelog: [],
	migrations: {
		currentVersion: current,
		current: [],
		targetVersion: names.includes("emdash") ? version : current,
	},
	guidePath,
	commands: { install: "npm install", build: "npm run build" },
};

if (options.json) {
	process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
	process.exit(0);
}
if (!options.yes) fail("Re-run with --yes to apply this plan in a non-interactive shell.");
if (registry.failApply) fail(registry.failApply);

const lockPath = join(root, "package-lock.json");
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
for (const change of dependencies) {
	const vendored = join(root, "vendor", change.name, "package.json");
	const next = registry.installs ?? change.toVersion;
	writeFileSync(vendored, `${JSON.stringify({ name: change.name, version: next }, null, "\t")}\n`);
	lock.packages[`vendor/${change.name}`].version = next;
}
writeFileSync(lockPath, `${JSON.stringify(lock, null, "\t")}\n`);
mkdirSync(dirname(guidePath), { recursive: true });
writeFileSync(
	guidePath,
	`# EmDash upgrade work order\n\nThis file is the handoff for upgrading the project at \`${root}\` to the npm \`${options.tag}\` release.\n\n${dependencies.map((change) => `- ${change.name} ${change.fromVersion} -> ${change.toVersion}`).join("\n")}\n`,
);
const skill = join(root, ".agents", "skills", "emdash", "SKILL.md");
mkdirSync(dirname(skill), { recursive: true });
writeFileSync(skill, `---\nname: emdash\n---\n\nBuilt for EmDash ${version}.\n`);
writeFileSync(join(dirname(skill), "reference.md"), `Reference for EmDash ${version}.\n`);
process.stdout.write(`Upgrade prepared. Give an agent this work order: ${guidePath}\n`);
