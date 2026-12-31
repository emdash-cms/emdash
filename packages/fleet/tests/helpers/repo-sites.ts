import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { resolveFleetConfig, type LoadedFleet, type SiteEntry } from "../../src/config.js";
import {
	connectionMigrator,
	localProvider,
	localSiteFetch,
	templateFixtureFiles,
} from "../../src/conformance/index.js";
import {
	LocalGitHost,
	localRepositoryHost,
	type LocalRepositoryHostOptions,
} from "../../src/conformance/local-repository-host.js";
import { TEMPLATE_FIXTURE_COMMIT } from "../../src/conformance/project.js";
import type { FleetProvider } from "../../src/provider.js";
import type { CommandDependencies, ProvisionOptions } from "../../src/provision.js";
import type { GitCredentials, RepositoryHost } from "../../src/repository-host.js";
import type { PinnedTemplate, TemplateRef, TemplateSource } from "../../src/template.js";

export const PLATFORM_TOKEN = "local-platform-token-5f1c0d9e7a";
export const HOST_TOKEN = "local-host-token-93c1e07a55";
export const ADMIN = "owner@example.com";
export const TEMPLATE = "github:agency/templates/site";
export const TEMPLATE_COMMIT = TEMPLATE_FIXTURE_COMMIT;

export interface TemplateOptions {
	/** Where the template's install and build write what they saw of their environment. */
	recordFile: string;
	/** While this file exists, the template's build fails. */
	failBuildFile?: string;
	/** Leave `packageManager` out of the template's package.json. */
	packageManager?: false;
	files?: Record<string, string>;
}

/**
 * The files of a template that installs with npm without the network and
 * "builds" by writing the migration manifest a real build writes.
 */
export function templateFiles(options: TemplateOptions): Record<string, string> {
	const record = (step: string) =>
		`appendFileSync(${JSON.stringify(options.recordFile)}, JSON.stringify({ step: ${JSON.stringify(step)}, env: process.env }) + "\\n");\n`;
	return {
		...templateFixtureFiles(),
		"package.json": `${JSON.stringify(
			{
				name: "template-site",
				version: "1.0.0",
				private: true,
				type: "module",
				...(options.packageManager === false ? {} : { packageManager: "npm@10.9.0" }),
				scripts: { build: "node build.mjs", postinstall: "node postinstall.mjs" },
			},
			null,
			"\t",
		)}\n`,
		"postinstall.mjs": `import { appendFileSync } from "node:fs";\n${record("install")}`,
		"build.mjs": [
			'import { appendFileSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";',
			record("build"),
			options.failBuildFile
				? `if (existsSync(${JSON.stringify(options.failBuildFile)})) { console.error("the build broke"); process.exit(1); }`
				: "",
			'mkdirSync(".emdash", { recursive: true });',
			'copyFileSync("migrations.fixture.json", ".emdash/migrations.json");',
			'mkdirSync("dist", { recursive: true });',
			'writeFileSync("dist/built.txt", "built\\n");',
			'writeFileSync("generated-by-the-build.d.ts", "export {};\\n");',
			"",
		].join("\n"),
		...options.files,
	};
}

export interface TestTemplates extends TemplateSource {
	/** The templates asked for so far. */
	resolved: TemplateRef[];
	downloaded: PinnedTemplate[];
	/** The credentials each call got, a resolve and a download in turn. */
	credentials: (GitCredentials | undefined)[];
	/** Fails the next download, once. */
	failNext?: boolean;
	commit: string;
}

/** A template source that writes files from memory, where giget would download them. */
export function testTemplates(files: Record<string, string>): TestTemplates {
	const templates: TestTemplates = {
		resolved: [],
		downloaded: [],
		credentials: [],
		commit: TEMPLATE_COMMIT,
		async resolve(template, credentials) {
			templates.resolved.push(template);
			templates.credentials.push(credentials);
			return templates.commit;
		},
		async download(template, directory, credentials) {
			templates.downloaded.push(template);
			templates.credentials.push(credentials);
			if (templates.failNext) {
				templates.failNext = false;
				throw new Error("the download was interrupted");
			}
			for (const [path, content] of Object.entries(files)) {
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await mkdir(dirname(join(directory, path)), { recursive: true });
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await writeFile(join(directory, path), content);
			}
		},
	};
	return templates;
}

export interface Faults {
	/** The provider or host operation that fails next, once. */
	failNext?: string;
	/** How many calls of that operation succeed before the one that fails. Default: none. */
	succeedFirst?: number;
	/** What that operation throws. Default: a plain error. */
	error?: Error;
	/** What each operation was called with, in order. */
	calls: string[];
}

/** Wraps a provider or a repository host so a test can make one of its operations fail once. */
export function faulty<Target extends { withContext(context: never): Target }>(
	target: Target,
	faults: Faults,
): Target {
	return new Proxy(target, {
		get(inner, property) {
			const value: unknown = Reflect.get(inner, property, inner);
			if (typeof value !== "function") return value;
			if (property === "withContext") {
				return (context: never) => faulty(inner.withContext(context), faults);
			}
			return (...args: unknown[]) => {
				faults.calls.push(String(property));
				if (faults.failNext === property && faults.succeedFirst) {
					faults.succeedFirst -= 1;
				} else if (faults.failNext === property) {
					faults.failNext = undefined;
					throw faults.error ?? new Error(`injected failure in ${String(property)}`);
				}
				return Reflect.apply(value, inner, args);
			};
		},
	});
}

export interface RepoTest {
	git: LocalGitHost;
	/** The directory that stands in for the platform. */
	platformRoot: string;
	recordFile: string;
	failBuildFile: string;
	templates: TestTemplates;
	provider: Faults;
	host: Faults;
	env: Record<string, string>;
	/** A fleet of `repo` sites: each gets `agency/<key>` on the local Git host and the test template. */
	fleet(sites?: Record<string, Partial<SiteEntry>>, config?: Record<string, unknown>): LoadedFleet;
	options(extra?: Partial<ProvisionOptions>): ProvisionOptions;
	dependencies: CommandDependencies;
	/** The environment the template's install and build ran in, in order. */
	records(): Promise<{ step: string; env: Record<string, string> }[]>;
	/** The local platform's state file. */
	platform(): Promise<{
		databases: Record<string, string>;
		deployments: Record<string, { id: string }>;
		domains: Record<string, string>;
		otherStorage: Record<string, string>;
	}>;
}

/** A local platform, a local Git host and a template, in `root`. */
export function repoTest(
	root: string,
	options: {
		host?: Partial<LocalRepositoryHostOptions>;
		template?: Partial<TemplateOptions>;
		/** The package the provider says it comes from. */
		providerPackage?: { name: string; version: string };
		/** The bindings of the other storage a site's project has. Default: `CACHE`. */
		otherStorage?: string[];
	} = {},
): RepoTest {
	const platformRoot = join(root, "platform");
	const hostRoot = join(root, "git-host");
	const recordFile = join(root, "template-records.jsonl");
	const failBuildFile = join(root, "fail-the-build");
	const git = new LocalGitHost(hostRoot);
	const providerFaults: Faults = { calls: [] };
	const hostFaults: Faults = { calls: [] };
	const plainProvider = localProvider({
		root: platformRoot,
		credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
		otherStorage: options.otherStorage ?? ["CACHE"],
		...(options.providerPackage ? { package: options.providerPackage } : {}),
	});
	const provider: FleetProvider = faulty(plainProvider, providerFaults);
	const host: RepositoryHost = faulty(
		localRepositoryHost({ root: hostRoot, credentialEnv: ["LOCAL_HOST_TOKEN"], ...options.host }),
		hostFaults,
	);
	const env = { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN, LOCAL_HOST_TOKEN: HOST_TOKEN };
	const templates = testTemplates(
		templateFiles({ recordFile, failBuildFile, ...options.template }),
	);
	const bound = plainProvider.withContext({
		env,
		fleetDir: root,
		processEnv: {},
		dryRun: false,
		log: () => {},
	});
	const dependencies: CommandDependencies = {
		fetch: localSiteFetch(platformRoot),
		migrator: connectionMigrator((site) => bound.connectDatabase(site)),
		sleep: async () => {},
		templates,
	};
	return {
		git,
		platformRoot,
		recordFile,
		failBuildFile,
		templates,
		provider: providerFaults,
		host: hostFaults,
		env,
		dependencies,
		fleet: (sites = { harbour: {} }, config = {}) =>
			resolveFleetConfig(
				{
					name: "agency",
					provider,
					commitAuthor: { name: "Fleet", email: "fleet@example.com" },
					...config,
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test's own hosts
					repositoryHosts: [host, ...((config.repositoryHosts as RepositoryHost[]) ?? [])],
					sites: Object.fromEntries(
						Object.entries(sites).map(([key, entry]) => [
							key,
							{
								layout: "repo",
								url: `https://${key}.example.com`,
								repository: git.url(`agency/${key}`),
								template: TEMPLATE,
								...entry,
							},
						]),
					),
				},
				join(root, "fleet.config.ts"),
			),
		options: (extra = {}) => ({
			admin: ADMIN,
			title: "Harbour Cafe",
			signInLink: true,
			healthTimeoutMs: 1000,
			env,
			dependencies,
			...extra,
		}),
		async records() {
			const text = await readFile(recordFile, "utf8").catch(() => "");
			return text
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => JSON.parse(line));
		},
		async platform() {
			const text = await readFile(join(platformRoot, "platform.json"), "utf8").catch(
				() => '{"databases":{},"deployments":{},"domains":{},"otherStorage":{}}',
			);
			return JSON.parse(text);
		},
	};
}
