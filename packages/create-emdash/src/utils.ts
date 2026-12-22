import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import pc from "picocolors";

import type { PackageManager } from "./flags.js";

export const PROJECT_NAME_PATTERN = /^[a-z0-9-]+$/;
const INVALID_PKG_NAME_CHARS = /[^a-z0-9-]/g;
const LEADING_TRAILING_HYPHENS = /^-+|-+$/g;

export function runCommand(command: string, args: string[], cwd: string): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(command, args, {
			cwd,
			stdio: "inherit",
			shell: process.platform === "win32",
		});
		child.once("error", reject);
		child.once("close", (code, signal) => {
			if (code === 0) {
				resolvePromise();
				return;
			}
			const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
			reject(new Error(`${command} ${args.join(" ")} exited with ${reason}`));
		});
	});
}

/**
 * Generate a fresh `EMDASH_ENCRYPTION_KEY` value.
 *
 * Format mirrors `packages/core/src/config/secrets.ts` (`emdash_enc_v1_`
 * followed by 32 random bytes encoded as unpadded base64url, 43 chars).
 *
 * Vendored here rather than imported from `emdash` so create-emdash stays
 * a small standalone package — the core package is not yet installed at
 * scaffold time.
 */
export function generateEncryptionKey(): string {
	const body = randomBytes(32).toString("base64url");
	return `emdash_enc_v1_${body}`;
}

/** Matches a populated entry — `KEY=<at least one char>`. */
const POPULATED_KEY_LINE_PATTERN = /^EMDASH_ENCRYPTION_KEY=.+$/m;
/** Matches any entry (including `KEY=` empty value), for in-place replace. */
const ANY_KEY_LINE_PATTERN = /^EMDASH_ENCRYPTION_KEY=.*$/m;

/**
 * Write `EMDASH_ENCRYPTION_KEY=...` into a dotenv-style local-secrets file
 * (`.env` — read by Node and, in local dev, by Wrangler / the Cloudflare
 * Vite plugin).
 *
 * Idempotent: if the entry exists with a populated value, leaves it alone.
 * An entry with an empty value (`EMDASH_ENCRYPTION_KEY=`, e.g. a placeholder
 * copied from `.env.example`) is treated as not-set and gets replaced.
 *
 * Returns `"wrote"` if a new entry was added or an empty placeholder was
 * filled in, `"skipped"` if an existing populated entry was found.
 *
 * Mirrors `writeEncryptionKeyToFile` in `packages/core/src/cli/commands/secrets.ts`.
 * Vendored for the same reason as `generateEncryptionKey` — create-emdash
 * doesn't depend on the emdash core package.
 */
export function writeEncryptionKey(projectDir: string, fileName: string): "wrote" | "skipped" {
	const target = resolve(projectDir, fileName);
	const existing = existsSync(target) ? readFileSync(target, "utf-8") : "";
	if (POPULATED_KEY_LINE_PATTERN.test(existing)) {
		return "skipped";
	}
	const value = generateEncryptionKey();
	const newLine = `EMDASH_ENCRYPTION_KEY=${value}`;
	let next: string;
	if (ANY_KEY_LINE_PATTERN.test(existing)) {
		next = existing.replace(ANY_KEY_LINE_PATTERN, newLine);
		if (!next.endsWith("\n")) next += "\n";
	} else {
		const sep = existing.length === 0 ? "" : existing.endsWith("\n") ? "" : "\n";
		next = `${existing}${sep}${newLine}\n`;
	}
	writeFileSync(target, next);
	return "wrote";
}

/** Sanitise a directory basename into a valid npm package name */
export function sanitizePackageName(name: string): string {
	return (
		name.toLowerCase().replace(INVALID_PKG_NAME_CHARS, "-").replace(LEADING_TRAILING_HYPHENS, "") ||
		"my-site"
	);
}

/** Check whether a directory exists and contains files */
export function isDirNonEmpty(dir: string): boolean {
	try {
		return readdirSync(dir).length > 0;
	} catch {
		return false;
	}
}

/**
 * Parse the first positional argument (not a flag) from an argv array.
 * Returns undefined if no positional argument is found.
 */
export function parseTargetArg(argv: string[]): string | undefined {
	return argv.slice(2).find((a) => !a.startsWith("-"));
}

const WORKER_LOADER_LINE = `"worker_loaders": [{ "binding": "LOADER" }],`;
const CF_CONFIG_LOADER_LINE = "LOADER: bindings.workerLoader(),";
const WORKER_LOADER_COMMENT =
	"Sandboxed plugins require Worker Loader, available on Workers paid plans.";
const WORKER_LOADER_DECL = /^(\s*)(?:\/\/\s*)?"worker_loaders"\s*:/;
const CF_CONFIG_LOADER_DECL =
	/^(\s*)(?:\/\/\s*)?LOADER\s*:\s*bindings\.workerLoader\(\)\s*,?\s*(?:\/\/.*)?$/;
const WORKER_LOADER_OWN_COMMENT = /^\s*\/\/.*worker loader/i;
const NEWLINE_SPLIT = /\r?\n/;

function updateWorkerLoaderInFile(
	target: string,
	enabled: boolean,
	declPattern: RegExp,
	canonicalLine: string,
	multiLineTerminator?: string,
): boolean {
	if (!existsSync(target)) return false;

	const original = readFileSync(target, "utf-8");
	const newline = original.includes("\r\n") ? "\r\n" : "\n";
	const lines = original.split(NEWLINE_SPLIT);
	const declarationIndex = lines.findIndex((line) => declPattern.test(line));
	if (declarationIndex === -1) return false;

	let endIndex = declarationIndex;
	if (multiLineTerminator && !lines[declarationIndex].includes(multiLineTerminator)) {
		while (endIndex < lines.length - 1 && !lines[endIndex].trim().startsWith(multiLineTerminator)) {
			endIndex++;
		}
	}

	let startIndex = declarationIndex;
	if (declarationIndex > 0 && WORKER_LOADER_OWN_COMMENT.test(lines[declarationIndex - 1])) {
		startIndex = declarationIndex - 1;
	}

	const indent = declPattern.exec(lines[declarationIndex])?.[1] ?? "\t";
	const replacement = enabled
		? [`${indent}// ${WORKER_LOADER_COMMENT}`, `${indent}${canonicalLine}`]
		: [`${indent}// ${WORKER_LOADER_COMMENT} Uncomment to enable:`, `${indent}// ${canonicalLine}`];

	lines.splice(startIndex, endIndex - startIndex + 1, ...replacement);
	writeFileSync(target, lines.join(newline));
	return true;
}

export interface SetWorkerLoaderResult {
	status: "enabled" | "disabled" | "absent";
	updatedFiles: ("cloudflare.config.ts" | "wrangler.jsonc")[];
}

export function setWorkerLoaderDetailed(
	projectDir: string,
	enabled: boolean,
): SetWorkerLoaderResult {
	const updatedFiles: ("cloudflare.config.ts" | "wrangler.jsonc")[] = [];
	const cfConfigPath = resolve(projectDir, "cloudflare.config.ts");
	if (existsSync(cfConfigPath)) {
		if (
			updateWorkerLoaderInFile(cfConfigPath, enabled, CF_CONFIG_LOADER_DECL, CF_CONFIG_LOADER_LINE)
		) {
			updatedFiles.push("cloudflare.config.ts");
		}
	} else if (
		updateWorkerLoaderInFile(
			resolve(projectDir, "wrangler.jsonc"),
			enabled,
			WORKER_LOADER_DECL,
			WORKER_LOADER_LINE,
			"]",
		)
	) {
		updatedFiles.push("wrangler.jsonc");
	}

	return {
		status: updatedFiles.length === 0 ? "absent" : enabled ? "enabled" : "disabled",
		updatedFiles,
	};
}

export function formatWorkerLoaderMessage(
	loaderResult: SetWorkerLoaderResult,
	enableSandboxedPlugins: boolean,
	hasCfConfig: boolean,
): { level: "info" | "warn"; text: string } | undefined {
	const updatedCfConfig = loaderResult.updatedFiles.includes("cloudflare.config.ts");

	if (hasCfConfig && !updatedCfConfig) {
		if (enableSandboxedPlugins) {
			return {
				level: "warn",
				text: `Could not find ${pc.cyan("LOADER: bindings.workerLoader()")} in ${pc.cyan("cloudflare.config.ts")}. Add it manually under ${pc.cyan("worker.env")} to enable sandboxed plugins.`,
			};
		}
		return {
			level: "warn",
			text: `Could not update ${pc.cyan("LOADER: bindings.workerLoader()")} in ${pc.cyan("cloudflare.config.ts")}. Remove or comment it out manually under ${pc.cyan("worker.env")} if it is enabled.`,
		};
	}

	if (loaderResult.status === "enabled") {
		const loaderBinding = updatedCfConfig ? "LOADER" : "worker_loaders";
		const loaderFile = updatedCfConfig ? "cloudflare.config.ts" : "wrangler.jsonc";
		return {
			level: "info",
			text: `Enabled sandboxed plugins (${pc.cyan(loaderBinding)} in ${pc.cyan(loaderFile)}; requires a Workers paid plan).`,
		};
	}

	if (loaderResult.status === "disabled") {
		const loaderBinding = updatedCfConfig ? "LOADER" : "worker_loaders";
		const loaderFile = updatedCfConfig ? "cloudflare.config.ts" : "wrangler.jsonc";
		return {
			level: "info",
			text: `Sandboxed plugins are disabled. Uncomment ${pc.cyan(loaderBinding)} in ${pc.cyan(loaderFile)} to enable them later on a Workers paid plan.`,
		};
	}

	return undefined;
}

const PNPM_COMMAND = /\bpnpm ([a-z][\w:-]*)/g;
// Every package manager has these commands under the same name.
const SHARED_COMMANDS = new Set(["install", "run"]);
// `bun <name>` runs Bun's own command for these instead of the package.json script.
const BUN_BUILT_IN_COMMANDS = new Set(["build", "deploy"]);

function toPackageManagerCommand(
	pm: PackageManager,
	command: string,
	scripts: readonly string[],
): string {
	if (SHARED_COMMANDS.has(command)) return `${pm} ${command}`;
	if (pm === "npm" && scripts.includes(command)) return `npm run ${command}`;
	// `pnpm <name>` also runs installed binaries such as `wrangler`, which npm needs npx for.
	if (pm === "npm") return `npx ${command}`;
	if (pm === "bun" && BUN_BUILT_IN_COMMANDS.has(command)) return `bun run ${command}`;
	return `${pm} ${command}`;
}

/** Rewrites the pnpm commands in a template doc for the chosen package manager. */
export function replacePackageManagerCommands(
	content: string,
	pm: PackageManager,
	scripts: readonly string[],
): string {
	if (pm === "pnpm") return content;
	return content.replace(PNPM_COMMAND, (_match, command: string) =>
		toPackageManagerCommand(pm, command, scripts),
	);
}
