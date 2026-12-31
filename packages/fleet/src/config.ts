import { existsSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { resourceNames, type FleetProvider } from "./provider.js";
import type { RepositoryHost } from "./repository-host.js";
import { isSecureOrigin, LOOPBACK_HOSTS } from "./site-http.js";
import { templateProblem } from "./template.js";

export const CONFIG_FILE_NAME = "fleet.config.ts";

export const SITE_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
// `<prefix>-<key>-session`, the longest name every site has, has to fit the 63
// characters a resource name can have.
const NAME_PREFIX_PATTERN = /^[a-z](?:[a-z0-9-]{0,12}[a-z0-9])?$/;
// Each site's database records the fleet's name, and a record whose name holds
// a control character isn't read back as the fleet's.
export const FLEET_NAME_PATTERN = /^\P{Cc}+$/u;
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".mts", ".cts"]);
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SITE_KEY_SECRET = "EMDASH_ENCRYPTION_KEY";
/** A branch name the tool passes to Git and to a Git host as it is. */
export const BRANCH_NAME_PATTERN = /^(?![-/.])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/-]+(?<![/.])$/;
// An address with a scheme and a server, as against `git@host:path` and a local path.
const URL_ADDRESS_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
/** The protocols the tool lets Git fetch and push over. */
export const GIT_PROTOCOLS = ["file", "http", "https", "ssh"] as const;
/** Git's other names for the scheme of an SSH URL. */
export const SSH_SCHEME_ALIASES = ["git+ssh:", "ssh+git:"] as const;
const REPOSITORY_SCHEMES = new Set<string>([
	...GIT_PROTOCOLS.map((protocol) => `${protocol}:`),
	...SSH_SCHEME_ALIASES,
]);
// Other schemes that someone means as a protocol, and Git without `//` reads as a server's name.
const MISTAKEN_SCHEMES = new Set(["git:", "ftp:", "ftps:", "ws:", "wss:"]);
// Git reads `<transport>::<address>` as a program to run.
const REMOTE_HELPER_PATTERN = /^[A-Za-z0-9+.-]+::/;
// oxlint-disable-next-line no-control-regex -- a repository address holds no control character
const REPOSITORY_UNSAFE_PATTERN = /[\u0000-\u0020\u007f]/;

export type SiteLayout = "shared" | "repo";

/** The names of an adopted site's resources, where they aren't the derived ones. */
export interface SiteResources {
	worker?: string;
	database?: string;
	mediaStorage?: string;
	sessionStore?: string;
	/** Binding name to resource name. */
	otherStorage?: Record<string, string>;
}

export interface CommitAuthor {
	name: string;
	email: string;
}

export interface SiteEntry {
	url: string;
	/** From the entry or `defaults`; every site needs one. */
	layout?: SiteLayout;
	groups?: string[];
	/** Name of the environment variable that holds this site's EmDash API token. */
	tokenEnv?: string;
	/** Name of the environment variable that holds the encryption key `provision` gives a new site. Without it, the tool generates the key. */
	encryptionKeyEnv?: string;
	/** Path of the Astro project: relative to the fleet config for `shared`, inside the site's repository for `repo` (default: its root). */
	project?: string;
	/** `repo` layout: URL of the site's repository. */
	repository?: string;
	/** `repo` layout: the branch the site's commits go to and update pull requests target (default: the repository's default branch). */
	ref?: string;
	/**
	 * `repo` layout: the template `provision` fills an empty repository from,
	 * as giget names it: `github:<owner>/<repo>/<directory>#<ref>`. Without
	 * `#<ref>` it is the template repository's `main`.
	 */
	template?: string;
	/** Storage bindings every site shares; every other binding gets a per-site resource. */
	sharedBindings?: string[];
	/** An adopted site whose resources don't have derived names. */
	resources?: SiteResources;
}

export interface FleetConfig {
	/** Stored in each site's marker; never changes once sites exist. */
	name: string;
	/** `list`, `status` and `update` run without one, and so does `adopt` for a `repo` site. */
	provider?: FleetProvider;
	/** The Git hosts of `repo` sites. A site's repository URL picks its host. */
	repositoryHosts?: RepositoryHost[];
	/** Author of the tool's commits (default: Git's configured identity). */
	commitAuthor?: CommitAuthor;
	/** Replaces `emdash` in derived resource names: up to 14 lower-case letters, digits and hyphens. */
	namePrefix?: string;
	/** Only the fields that can apply to every site. `project` applies to `shared` sites. */
	defaults?: Pick<
		SiteEntry,
		"layout" | "groups" | "project" | "ref" | "template" | "sharedBindings"
	>;
	/**
	 * Keyed by site key: `^[a-z][a-z0-9-]{0,39}$`. A site's resources are
	 * named after its key, so a key never changes and never names another site.
	 */
	sites: Record<string, SiteEntry>;
}

/** A site entry with `defaults` applied. */
export interface FleetSite {
	key: string;
	url: string;
	layout: SiteLayout;
	groups: string[];
	tokenEnv?: string;
	encryptionKeyEnv?: string;
	project?: string;
	repository?: string;
	ref?: string;
	template?: string;
	sharedBindings: string[];
	resources: SiteResources;
}

export interface LoadedFleet {
	name: string;
	/** Absolute path of the config file. */
	configPath: string;
	provider?: FleetProvider;
	/** The config's repository hosts, in its order; empty when it lists none. */
	repositoryHosts: RepositoryHost[];
	commitAuthor?: CommitAuthor;
	namePrefix?: string;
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

function isProvider(value: unknown): value is FleetProvider {
	if (typeof value !== "object" || value === null) return false;
	const name: unknown = Reflect.get(value, "name");
	const credentialEnv: unknown = Reflect.get(value, "credentialEnv");
	return (
		typeof name === "string" &&
		name !== "" &&
		Array.isArray(credentialEnv) &&
		credentialEnv.every((item) => typeof item === "string" && ENV_NAME_PATTERN.test(item)) &&
		typeof Reflect.get(value, "withContext") === "function"
	);
}

function isRepositoryHost(value: unknown): value is RepositoryHost {
	if (typeof value !== "object" || value === null) return false;
	const name: unknown = Reflect.get(value, "name");
	const origin: unknown = Reflect.get(value, "origin");
	const credentialEnv: unknown = Reflect.get(value, "credentialEnv");
	return (
		typeof name === "string" &&
		name !== "" &&
		(origin === null || (typeof origin === "string" && isHttpUrl(origin))) &&
		Array.isArray(credentialEnv) &&
		credentialEnv.every((item) => typeof item === "string" && ENV_NAME_PATTERN.test(item)) &&
		typeof Reflect.get(value, "withContext") === "function" &&
		typeof Reflect.get(value, "findRepository") === "function"
	);
}

function repositoryProblem(value: string): string | undefined {
	if (value.startsWith("-") || REPOSITORY_UNSAFE_PATTERN.test(value)) {
		return "must be the URL of a Git repository";
	}
	if (REMOTE_HELPER_PATTERN.test(value)) {
		return "must be the URL of a Git repository, not a remote helper";
	}
	if (!value.includes(":") && !isAbsolute(value)) {
		return "must be a URL or an absolute path: a relative path has nothing to start from";
	}
	try {
		const url = new URL(value);
		if (
			(REPOSITORY_SCHEMES.has(url.protocol) || MISTAKEN_SCHEMES.has(url.protocol)) &&
			!URL_ADDRESS_PATTERN.test(value)
		) {
			return "must have `//` after its scheme: without it, Git reads the scheme as the name of a server";
		}
		const overHttp = url.protocol === "https:" || url.protocol === "http:";
		// Over SSH the user name is part of the address; a password never is.
		if (url.password !== "" || (overHttp && url.username !== "")) {
			return "must not hold a user name or a token: the repository host reads its token from its own variable";
		}
		if (
			url.protocol === "git:" ||
			(url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname))
		) {
			return "must be an https or ssh address: over git:// or plain http, the code that the tool installs and runs can be changed on its way from another machine";
		}
		if (URL_ADDRESS_PATTERN.test(value)) {
			if (!REPOSITORY_SCHEMES.has(url.protocol)) {
				return "must be an https or ssh address, or a path on this machine: the tool runs Git over no other protocol";
			}
			if (url.protocol !== "file:" && value.includes("\\")) {
				return "must not hold a backslash: Git reads another server from such an address than this tool does";
			}
			if (url.search !== "" || url.hash !== "") {
				return "must not hold a query or a fragment: a repository's address ends with its path";
			}
			if (url.pathname.includes("//")) {
				return "must not hold an empty path segment: write one slash between two names";
			}
		}
	} catch {
		// Not every Git address is a URL: `git@host:path` and a local path are fine.
	}
	return undefined;
}

// As a site's `tokenEnv` or `encryptionKeyEnv`, one of these would go to that
// site as its EmDash token or its encryption key.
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
const repositorySchema = z
	.string()
	.min(1, "must not be empty")
	.superRefine((value, context) => {
		const problem = repositoryProblem(value);
		if (problem) context.addIssue({ code: "custom", message: problem });
	});
const refSchema = z.string().regex(BRANCH_NAME_PATTERN, "must be the name of a branch");
const templateSchema = z.string().superRefine((value, context) => {
	const problem = templateProblem(value);
	if (problem) context.addIssue({ code: "custom", message: problem });
});
const groupsSchema = z.array(z.string().min(1, "must not be empty"));
const envNameSchema = z
	.string()
	.regex(ENV_NAME_PATTERN, "must be the name of an environment variable");
const projectSchema = z.string().min(1, "must not be empty");
const sharedBindingsSchema = z.array(
	z.string().regex(ENV_NAME_PATTERN, "must be the name of a binding"),
);
const resourceNameSchema = z.string().min(1, "must not be empty");

// Loose objects keep fields that later versions of the config add, so a config
// written for a newer command still loads here.
const siteEntrySchema = z.looseObject({
	url: z.string().superRefine((value, context) => {
		const problem = siteUrlProblem(value);
		if (problem) context.addIssue({ code: "custom", message: problem });
	}),
	layout: layoutSchema.optional(),
	groups: groupsSchema.optional(),
	tokenEnv: envNameSchema
		.refine(
			(name) => !OTHER_CREDENTIAL_VARIABLES.has(name.toUpperCase()),
			"names the variable of another credential, which would go to the site as its token; give the site's token a variable of its own",
		)
		.optional(),
	encryptionKeyEnv: envNameSchema
		.refine(
			(name) => variableKey(name) !== SITE_KEY_SECRET,
			`must not be ${SITE_KEY_SECRET}, which a build of the project reads itself: name a variable of the site's own`,
		)
		.refine(
			(name) => !OTHER_CREDENTIAL_VARIABLES.has(name.toUpperCase()),
			"names the variable of another credential, which would go to the site as its encryption key; give the site's key a variable of its own",
		)
		.optional(),
	project: projectSchema.optional(),
	repository: repositorySchema.optional(),
	ref: refSchema.optional(),
	template: templateSchema.optional(),
	sharedBindings: sharedBindingsSchema.optional(),
	resources: z
		.looseObject({
			worker: resourceNameSchema.optional(),
			database: resourceNameSchema.optional(),
			mediaStorage: resourceNameSchema.optional(),
			sessionStore: resourceNameSchema.optional(),
			otherStorage: z.record(z.string(), resourceNameSchema).optional(),
		})
		.optional(),
});

const defaultsSchema = z.looseObject({
	layout: layoutSchema.optional(),
	groups: groupsSchema.optional(),
	project: projectSchema.optional(),
	ref: refSchema.optional(),
	template: templateSchema.optional(),
	sharedBindings: sharedBindingsSchema.optional(),
	repository: z.undefined("belongs in a site's entry: each site has its own repository").optional(),
	url: z.undefined("belongs in a site's entry: each site has its own URL").optional(),
	tokenEnv: z.undefined("belongs in a site's entry: each site has its own token").optional(),
	encryptionKeyEnv: z
		.undefined("belongs in a site's entry: each site has its own encryption key")
		.optional(),
	resources: z.undefined("belongs in a site's entry: each site has its own resources").optional(),
});

const fleetConfigSchema = z.looseObject({
	name: z
		.string()
		.min(1, "must not be empty")
		.regex(FLEET_NAME_PATTERN, "must not hold a control character"),
	provider: z
		.custom<FleetProvider>(
			isProvider,
			"must be a fleet provider, such as cloudflare() from @emdash-cms/cloudflare/fleet",
		)
		.optional(),
	repositoryHosts: z
		.array(
			z.custom<RepositoryHost>(
				isRepositoryHost,
				"must be a repository host, such as github() or git() from @emdash-cms/fleet",
			),
		)
		.optional(),
	commitAuthor: z
		.looseObject({
			name: z.string().regex(/^[^<>\n\r]+$/, "must be a name without <, > or a line break"),
			email: z.string().regex(/^[^<>\s]+@[^<>\s]+$/, "must be an email address"),
		})
		.optional(),
	namePrefix: z
		.string()
		.regex(
			NAME_PREFIX_PATTERN,
			"must be up to 14 lower-case letters, digits and hyphens, starting with a letter and not ending in a hyphen",
		)
		.optional(),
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

const OWN_RESOURCES = [
	{ field: "worker", kind: "deployment", label: "Worker" },
	{ field: "database", kind: "database", label: "database" },
	{ field: "mediaStorage", kind: "mediaStorage", label: "media storage" },
	{ field: "sessionStore", kind: "sessionStore", label: "session store" },
] as const;

/** Stops when two sites resolve to the same Worker, database, media storage or session store. */
function requireOwnResources(fleet: LoadedFleet): void {
	for (const { field, kind, label } of OWN_RESOURCES) {
		const owners = new Map<string, FleetSite>();
		for (const site of fleet.sites) {
			const name = resourceNames(fleet, site)[kind];
			const owner = owners.get(name);
			if (!owner) {
				owners.set(name, site);
				continue;
			}
			const [named, other] = site.resources[field] === undefined ? [owner, site] : [site, owner];
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${fleet.configPath}: sites.${named.key}.resources.${field}: ${name} is also the ${label} of sites.${other.key}; each site needs its own`,
			);
		}
	}
}

// Windows reads a variable whatever the case of its name, so names that differ
// only in case are one variable.
function variableKey(name: string): string {
	return name.toUpperCase();
}

function namesVariable(names: readonly string[], variable: string): boolean {
	const key = variableKey(variable);
	return names.some((name) => variableKey(name) === key);
}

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

	const { name, provider, repositoryHosts, commitAuthor, namePrefix, defaults, sites } =
		parsed.data;
	const plainHosts = (repositoryHosts ?? []).filter((host) => host.origin === null);
	if (plainHosts.length > 1) {
		throw new FleetConfigError(
			"CONFIG_INVALID",
			`${configPath}: repositoryHosts: lists ${plainHosts.length} hosts for any other Git server; one handles every URL the others don't claim`,
		);
	}
	const origins = new Set<string>();
	for (const [index, host] of (repositoryHosts ?? []).entries()) {
		if (host.origin === null) continue;
		if (origins.has(host.origin)) {
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${configPath}: repositoryHosts[${index}]: ${host.origin} already has a repository host`,
			);
		}
		origins.add(host.origin);
	}
	const resolved: FleetSite[] = [];
	const variableOwners = new Map<string, { key: string; holds: string }>();
	const claim = (variable: string, key: string, field: "tokenEnv" | "encryptionKeyEnv") => {
		if (provider && namesVariable(provider.credentialEnv, variable)) {
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${configPath}: sites.${key}.${field}: ${variable} is the credential of the provider "${provider.name}"; name a variable of the site's own`,
			);
		}
		const host = repositoryHosts?.find((candidate) =>
			namesVariable(candidate.credentialEnv, variable),
		);
		if (host) {
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${configPath}: sites.${key}.${field}: ${variable} is the credential of the repository host "${host.name}"; name a variable of the site's own`,
			);
		}
		const owner = variableOwners.get(variableKey(variable));
		if (owner) {
			throw new FleetConfigError(
				"CONFIG_INVALID",
				`${configPath}: sites.${key}.${field}: ${variable} is already the ${owner.holds} variable of sites.${owner.key}; ${owner.key === key ? "name another variable" : "each site needs its own"}`,
			);
		}
		variableOwners.set(variableKey(variable), {
			key,
			holds: field === "tokenEnv" ? "token" : "encryption key",
		});
	};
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
			sharedBindings: entry.sharedBindings ?? defaults?.sharedBindings ?? [],
			resources: entry.resources ?? {},
		};
		// A `repo` site's project is a path inside its own repository, which the shared project's path can't name.
		const project = entry.project ?? (layout === "shared" ? defaults?.project : undefined);
		if (project) site.project = project;
		if (entry.repository) site.repository = entry.repository;
		const ref = entry.ref ?? defaults?.ref;
		if (ref) site.ref = ref;
		const template = entry.template ?? defaults?.template;
		if (template) site.template = template;
		if (entry.tokenEnv) {
			claim(entry.tokenEnv, key, "tokenEnv");
			site.tokenEnv = entry.tokenEnv;
		}
		if (entry.encryptionKeyEnv) {
			claim(entry.encryptionKeyEnv, key, "encryptionKeyEnv");
			site.encryptionKeyEnv = entry.encryptionKeyEnv;
		}
		resolved.push(site);
	}

	const fleet: LoadedFleet = {
		name,
		configPath,
		repositoryHosts: repositoryHosts ?? [],
		sites: resolved,
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- validated above; loose objects keep later fields
		config: value as FleetConfig,
	};
	if (provider) fleet.provider = provider;
	if (commitAuthor) fleet.commitAuthor = { name: commitAuthor.name, email: commitAuthor.email };
	if (namePrefix) fleet.namePrefix = namePrefix;
	requireOwnResources(fleet);
	return fleet;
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
