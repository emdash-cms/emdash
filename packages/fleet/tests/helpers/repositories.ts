import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveFleetConfig, type LoadedFleet, type SiteEntry } from "../../src/config.js";
import { LocalGitHost, localRepositoryHost } from "../../src/conformance/local-repository-host.js";
import type { RepositoryHost } from "../../src/repository-host.js";
import { cliUpgrader, type Upgrader } from "../../src/upgrade.js";

const STUB = fileURLToPath(new URL("./upgrade-stub.mjs", import.meta.url));

export const HOST_TOKEN = "local-host-token-93c1e07a55";

export interface SiteRepositoryOptions {
	/** The `emdash` version the repository has installed. Default: 1.5.0. */
	version?: string;
	/** Other EmDash packages the project depends on, at the same version. */
	packages?: string[];
	/** Leave the lockfile out. */
	lockfile?: boolean;
	/** The project's `postinstall` script, as the body of a Node.js module. */
	postinstall?: string;
	/** Put the Astro project in this directory of the repository. */
	project?: string;
	packageManager?: string;
	/** More files, by path. */
	files?: Record<string, string>;
}

/** The files of a site's repository that installs with `npm ci` without the network. */
export function siteFiles(options: SiteRepositoryOptions = {}): Record<string, string> {
	const version = options.version ?? "1.5.0";
	const names = ["emdash", ...(options.packages ?? [])];
	const prefix = options.project ? `${options.project}/` : "";
	const manifest = {
		name: "site",
		version: "1.0.0",
		private: true,
		...(options.packageManager ? { packageManager: options.packageManager } : {}),
		...(options.postinstall ? { scripts: { postinstall: "node postinstall.mjs" } } : {}),
		dependencies: Object.fromEntries(names.map((name) => [name, `file:vendor/${name}`])),
	};
	const lock = {
		name: "site",
		version: "1.0.0",
		lockfileVersion: 3,
		requires: true,
		packages: {
			"": { name: "site", version: "1.0.0", dependencies: manifest.dependencies },
			...Object.fromEntries(
				names.flatMap((name) => [
					[`node_modules/${name}`, { resolved: `vendor/${name}`, link: true }],
					[`vendor/${name}`, { version }],
				]),
			),
		},
	};
	const files: Record<string, string> = {
		".gitignore": "node_modules\n",
		[`${prefix}.npmrc`]: "audit=false\nfund=false\nupdate-notifier=false\noffline=true\n",
		[`${prefix}package.json`]: `${JSON.stringify(manifest, null, "\t")}\n`,
		[`${prefix}src/pages/index.astro`]: "<h1>Harbour</h1>\n",
		...Object.fromEntries(
			names.map((name) => [
				`${prefix}vendor/${name}/package.json`,
				`${JSON.stringify({ name, version }, null, "\t")}\n`,
			]),
		),
		...options.files,
	};
	if (options.lockfile !== false) {
		files[`${prefix}package-lock.json`] = `${JSON.stringify(lock, null, "\t")}\n`;
	}
	if (options.postinstall) files[`${prefix}postinstall.mjs`] = options.postinstall;
	return files;
}

export interface TestRegistry {
	/** What `latest` resolves to. */
	release(version: string, tag?: string): Promise<void>;
	set(values: Record<string, unknown>): Promise<void>;
	/** The stand-in's calls so far: plan or apply, with the environment each got. */
	calls(): Promise<{ mode: "plan" | "apply"; cwd: string; env: Record<string, string> }[]>;
	upgrader: Upgrader;
}

/** The "npm registry" the stand-in for `upgrade-emdash` reads, in `root`. */
export async function testRegistry(root: string, latest = "1.6.0"): Promise<TestRegistry> {
	const file = join(root, "registry.json");
	let state: Record<string, unknown> = { tags: { latest } };
	const save = () => writeFile(file, JSON.stringify(state));
	await save();
	return {
		async release(version, tag = "latest") {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this file's own state
			state = { ...state, tags: { ...(state.tags as Record<string, string>), [tag]: version } };
			await save();
		},
		async set(values) {
			state = { ...state, ...values };
			await save();
		},
		async calls() {
			const text = await readFile(join(root, "upgrade-calls.jsonl"), "utf8").catch(() => "");
			return text
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => JSON.parse(line));
		},
		upgrader: cliUpgrader([process.execPath, STUB, file]),
	};
}

export interface TestFleet {
	fleet: LoadedFleet;
	git: LocalGitHost;
	host: RepositoryHost;
	/** The version each site reports; a site without one doesn't answer. `"merged"`: what its base branch holds. */
	running: Map<string, string>;
	fetch: typeof globalThis.fetch;
	env: Record<string, string>;
}

/**
 * A fleet whose `repo` sites have their repositories on a local Git host in
 * `root`. A site named in `sites` without a `repository` gets
 * `agency/<key>`.
 */
export function testFleet(
	root: string,
	sites: Record<string, Partial<SiteEntry>>,
	options: { pullRequests?: boolean; config?: Record<string, unknown> } = {},
): TestFleet {
	const git = new LocalGitHost(root);
	const host = localRepositoryHost({
		root,
		credentialEnv: ["LOCAL_HOST_TOKEN"],
		pullRequests: options.pullRequests,
	});
	const fleet = resolveFleetConfig(
		{
			name: "agency",
			repositoryHosts: [host],
			commitAuthor: { name: "Fleet Bot", email: "fleet@example.com" },
			...options.config,
			sites: Object.fromEntries(
				Object.entries(sites).map(([key, entry]) => [
					key,
					{
						layout: "repo",
						url: `https://${key}.example.com`,
						...(entry.layout === "shared" ? {} : { repository: git.url(`agency/${key}`) }),
						...entry,
					},
				]),
			),
		},
		join(root, "fleet.config.ts"),
	);
	const running = new Map<string, string>();
	const fetch: typeof globalThis.fetch = async (input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		const key = url.hostname.split(".")[0]!;
		let version = running.get(key);
		if (version === "merged") {
			const site = fleet.sites.find((candidate) => candidate.key === key)!;
			const prefix = site.project ? `${site.project}/` : "";
			version = JSON.parse(
				await git.file(`agency/${key}`, site.ref ?? "main", `${prefix}vendor/emdash/package.json`),
			).version;
		}
		if (!version || url.pathname !== "/_emdash/api/health") {
			throw new TypeError("fetch failed", {
				cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
			});
		}
		return Response.json({ success: true, data: { product: "emdash", version } });
	};
	return { fleet, git, host, running, fetch, env: { LOCAL_HOST_TOKEN: HOST_TOKEN } };
}
