import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { isSecureOrigin } from "./site-http.js";

export const CONFIG_FILE_NAME = "fleet.config.ts";

const SITE_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".mts", ".cts"]);
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type SiteLayout = "shared" | "repo";

export interface SiteEntry {
	url: string;
	/** From the entry or `defaults`; every site needs one. */
	layout?: SiteLayout;
	groups?: string[];
	/** Name of the environment variable that holds this site's EmDash API token. */
	tokenEnv?: string;
}

export interface FleetConfig {
	/** Identifies the fleet. */
	name: string;
	/** Only the fields that can apply to every site. */
	defaults?: Pick<SiteEntry, "layout" | "groups">;
	/** Keyed by site key: `^[a-z][a-z0-9-]{0,39}$`. */
	sites: Record<string, SiteEntry>;
}

/** A site entry with `defaults` applied. */
export interface FleetSite {
	key: string;
	url: string;
	layout: SiteLayout;
	groups: string[];
	tokenEnv?: string;
}

export interface LoadedFleet {
	name: string;
	/** Absolute path of the config file. */
	configPath: string;
	/** Sites in the order the config lists them. */
	sites: FleetSite[];
	/** The config's default export as written, including fields this version doesn't read. */
	config: FleetConfig;
}

export type FleetConfigErrorCode =
	| "CONFIG_NOT_FOUND"
	| "CONFIG_LOAD_FAILED"
	| "CONFIG_INVALID"
	| "TYPESCRIPT_UNSUPPORTED";

export class FleetConfigError extends Error {
	override readonly name = "FleetConfigError";

	constructor(
		readonly code: FleetConfigErrorCode,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
	}
}

/** Types a fleet config. The config is validated when a command loads it. */
export function defineFleet(config: FleetConfig): FleetConfig {
	return config;
}

function isHttpUrl(value: string): boolean {
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

// As a site's `tokenEnv`, one of these would be sent to that site as its EmDash token.
const OTHER_CREDENTIAL_VARIABLES = new Set([
	"CLOUDFLARE_API_TOKEN",
	"GITHUB_TOKEN",
	"EMDASH_ENCRYPTION_KEY",
]);

function siteUrlProblem(value: string): string | undefined {
	if (!isHttpUrl(value)) return "must be an http or https URL";
	const url = new URL(value);
	if (url.username !== "" || url.password !== "") return "must not hold a user name or a password";
	if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
		return "must end after the host name: the tool asks a site at its origin, and can't manage one that runs under a path";
	}
	return isSecureOrigin(url)
		? undefined
		: "must be an https address, or http on this machine (localhost, 127.0.0.1 or [::1]): over plain http, the site's token and stored headers can be read on their way to another machine";
}

const layoutSchema = z.enum(["shared", "repo"]);
const groupsSchema = z.array(z.string().min(1, "must not be empty"));

// Loose objects keep fields that later versions of the config add, so a config
// written for a newer command still loads here.
const siteEntrySchema = z.looseObject({
	url: z.string().superRefine((value, context) => {
		const problem = siteUrlProblem(value);
		if (problem) context.addIssue({ code: "custom", message: problem });
	}),
	layout: layoutSchema.optional(),
	groups: groupsSchema.optional(),
	tokenEnv: z
		.string()
		.regex(ENV_NAME_PATTERN, "must be the name of an environment variable")
		.refine(
			(name) => !OTHER_CREDENTIAL_VARIABLES.has(name.toUpperCase()),
			"names the variable of another credential, which would go to the site as its token; give the site's token a variable of its own",
		)
		.optional(),
});

const defaultsSchema = z.looseObject({
	layout: layoutSchema.optional(),
	groups: groupsSchema.optional(),
	tokenEnv: z.undefined("belongs in a site's entry: each site has its own token").optional(),
});

const fleetConfigSchema = z.looseObject({
	name: z.string().min(1, "must not be empty"),
	defaults: defaultsSchema.optional(),
	sites: z.record(
		z
			.string()
			.regex(
				SITE_KEY_PATTERN,
				"isn't a valid site key: use up to 40 lower-case letters, digits and hyphens, starting with a letter",
			),
		siteEntrySchema,
	),
});

function formatPath(path: readonly PropertyKey[]): string {
	let formatted = "";
	for (const segment of path) {
		if (typeof segment === "number") formatted += `[${segment}]`;
		else formatted += formatted ? `.${String(segment)}` : String(segment);
	}
	return formatted || "(config)";
}

function firstIssue(error: z.ZodError): { path: string; message: string } {
	const issue = error.issues[0];
	if (!issue) return { path: "(config)", message: "is invalid" };
	const nested = issue.code === "invalid_key" ? issue.issues[0]?.message : undefined;
	return { path: formatPath(issue.path), message: nested ?? issue.message };
}

/**
 * Validates a config's default export and applies `defaults` to every site.
 * Throws `CONFIG_INVALID` naming the path of the first wrong value it finds.
 */
export function resolveFleetConfig(value: unknown, configPath: string): LoadedFleet {
	const parsed = fleetConfigSchema.safeParse(value);
	if (!parsed.success) {
		const issue = firstIssue(parsed.error);
		throw new FleetConfigError("CONFIG_INVALID", `${configPath}: ${issue.path}: ${issue.message}`);
	}

	const { name, defaults, sites } = parsed.data;
	const resolved: FleetSite[] = [];
	const tokenEnvOwners = new Map<string, string>();
	for (const [key, entry] of Object.entries(sites)) {
		const layout = entry.layout ?? defaults?.layout;
		if (!layout) {
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${configPath}: sites.${key}.layout: is missing; set it in the entry or in defaults`,
			);
		}
		const site: FleetSite = {
			key,
			url: entry.url,
			layout,
			groups: entry.groups ?? defaults?.groups ?? [],
		};
		if (entry.tokenEnv) {
			const owner = tokenEnvOwners.get(entry.tokenEnv);
			if (owner) {
				throw new FleetConfigError(
					"CONFIG_INVALID",
					`${configPath}: sites.${key}.tokenEnv: ${entry.tokenEnv} is already the token variable of sites.${owner}; each site needs its own`,
				);
			}
			tokenEnvOwners.set(entry.tokenEnv, key);
			site.tokenEnv = entry.tokenEnv;
		}
		resolved.push(site);
	}

	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- validated above; loose objects keep later fields
	return { name, configPath, sites: resolved, config: value as FleetConfig };
}

export interface LoadFleetConfigOptions {
	/** Path of the config file, relative to `cwd`. Default: `fleet.config.ts` in `cwd`. */
	config?: string;
	/** Default: `process.cwd()`. */
	cwd?: string;
}

/**
 * Finds, imports and validates the fleet config. Node.js caches the import, so a
 * second call for the same path returns the first result even if the file changed.
 */
export async function loadFleetConfig(options: LoadFleetConfigOptions = {}): Promise<LoadedFleet> {
	const cwd = options.cwd ?? process.cwd();
	const configPath = resolve(cwd, options.config ?? CONFIG_FILE_NAME);

	if (!existsSync(configPath)) {
		throw new FleetConfigError(
			"CONFIG_NOT_FOUND",
			options.config
				? `${configPath} doesn't exist.`
				: `No ${CONFIG_FILE_NAME} in ${cwd}. Run the command in the directory that holds it, or pass --config <path>.`,
		);
	}

	if (TYPESCRIPT_EXTENSIONS.has(extname(configPath)) && !process.features.typescript) {
		throw new FleetConfigError(
			"TYPESCRIPT_UNSUPPORTED",
			`${configPath} is TypeScript, and Node.js ${process.version} isn't stripping types. Use Node.js 22.18 or later, and leave type stripping on.`,
		);
	}

	let module: { default?: unknown };
	try {
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- a module namespace object
		module = (await import(pathToFileURL(configPath).href)) as { default?: unknown };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new FleetConfigError("CONFIG_LOAD_FAILED", `Couldn't load ${configPath}: ${reason}`, {
			cause: error,
		});
	}

	if (module.default === undefined) {
		throw new FleetConfigError(
			"CONFIG_INVALID",
			`${configPath} has no default export. Export the config with \`export default defineFleet({ ... })\`.`,
		);
	}

	return resolveFleetConfig(module.default, configPath);
}
