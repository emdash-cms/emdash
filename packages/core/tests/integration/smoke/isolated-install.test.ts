import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CLOSE_CODES } from "../../../src/rooms/types.js";
import { openSocket, roomPath } from "../../hosts/helpers.js";
import { consumerEnvironment } from "../../utils/consumer-environment.js";
import { ensureBuilt } from "../server.js";

interface PackageManifest {
	name: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	packageManager?: string;
	overrides?: Record<string, string>;
}

interface WorkspacePackage {
	dir: string;
	manifest: PackageManifest;
}

type PackageManager = "pnpm" | "npm";

interface PlatformCase {
	id: "node" | "node-npm" | "cloudflare";
	name: string;
	templateDir: string;
	port: number;
	localPackageRoots: string[];
	packageManager: PackageManager;
	/** Builds the site with co-editing on and opens a room socket on the built server. */
	roomUpgrades: boolean;
}

const execAsync = promisify(execFile);
const WORKSPACE_ROOT = resolve(import.meta.dirname, "../../../../..");
const STARTUP_TIMEOUT_MS = 180_000;
const INSTALL_TIMEOUT_MS = 600_000;
const INJECTED_ROUTE_TIMEOUT_MS = 30_000;
const INJECTED_ROUTE_REQUEST_TIMEOUT_MS = 5_000;
const PAGE_REQUEST_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 300_000;
/** The install scripts npm runs, after installing without any: the Node case's `allowBuilds`. */
const NPM_BUILDS = ["esbuild", "sharp"];
const PLATFORM_CASES: PlatformCase[] = [
	{
		id: "node",
		name: "Node",
		templateDir: join(WORKSPACE_ROOT, "templates/starter"),
		port: 4623,
		localPackageRoots: ["emdash"],
		packageManager: "pnpm",
		roomUpgrades: true,
	},
	{
		id: "node-npm",
		name: "Node with npm",
		templateDir: join(WORKSPACE_ROOT, "templates/starter"),
		port: 4624,
		localPackageRoots: ["emdash"],
		packageManager: "npm",
		roomUpgrades: true,
	},
	{
		id: "cloudflare",
		name: "Cloudflare",
		templateDir: join(WORKSPACE_ROOT, "templates/starter-cloudflare"),
		port: 4622,
		localPackageRoots: ["emdash", "@emdash-cms/cloudflare"],
		packageManager: "pnpm",
		roomUpgrades: false,
	},
];
const LOCAL_PACKAGE_ROOTS = [
	...new Set(PLATFORM_CASES.flatMap(({ localPackageRoots }) => localPackageRoots)),
];
const LATE_MANIFEST_OPTIMIZATION =
	/(?:new )?dependenc(?:y|ies) (?:found|optimized):.*astro\/app\/manifest/;
const MISSING_SSR_DEPENDENCY = /file does not exist at .*node_modules[/\\]\.vite[/\\]deps_ssr/i;
const SMOKE_FONT_PROVIDER_PATH = resolve(import.meta.dirname, "smoke-font-provider.mjs");
const SMOKE_FONT_PATH = resolve(import.meta.dirname, "fixtures/codicon.ttf");
const SMOKE_ENCRYPTION_KEY = "emdash_enc_v1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const SMOKE_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);
/** Yjs warns with this when a process loads a second copy of it. */
const SECOND_YJS = "already imported";
const COPY_EXCLUDES = new Set([
	".astro",
	".cloudflare",
	".wrangler",
	"dist",
	"node_modules",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
]);

function readManifest(path: string): PackageManifest {
	return JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
}

function discoverWorkspacePackages(): Map<string, WorkspacePackage> {
	const packages = new Map<string, WorkspacePackage>();
	for (const parent of [
		join(WORKSPACE_ROOT, "packages"),
		join(WORKSPACE_ROOT, "packages/plugins"),
	]) {
		for (const entry of readdirSync(parent, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const dir = join(parent, entry.name);
			const manifestPath = join(dir, "package.json");
			if (!existsSync(manifestPath)) continue;
			const manifest = readManifest(manifestPath);
			packages.set(manifest.name, { dir, manifest });
		}
	}
	return packages;
}

function localPackageClosure(packages: Map<string, WorkspacePackage>): WorkspacePackage[] {
	const selected = new Map<string, WorkspacePackage>();
	const pending = [...LOCAL_PACKAGE_ROOTS];

	while (pending.length > 0) {
		const name = pending.pop();
		if (!name || selected.has(name)) continue;
		const workspacePackage = packages.get(name);
		if (!workspacePackage) throw new Error(`Missing workspace package ${name}`);
		selected.set(name, workspacePackage);

		for (const dependencies of [
			workspacePackage.manifest.dependencies,
			workspacePackage.manifest.optionalDependencies,
		]) {
			for (const [dependency, version] of Object.entries(dependencies ?? {})) {
				if (version.startsWith("workspace:") && packages.has(dependency)) {
					pending.push(dependency);
				}
			}
		}
	}

	return [...selected.values()];
}

function parseCatalog(): Map<string, string> {
	const catalog = new Map<string, string>();
	const workspaceConfig = readFileSync(join(WORKSPACE_ROOT, "pnpm-workspace.yaml"), "utf8");
	let inCatalog = false;
	for (const line of workspaceConfig.split(/\r?\n/)) {
		if (line === "catalog:") {
			inCatalog = true;
			continue;
		}
		if (inCatalog && /^\S/.test(line)) break;
		if (!inCatalog) continue;

		const match = line.match(/^\s{2}(?:"([^"]+)"|([^:]+)):\s+(.+)$/);
		if (!match) continue;
		const name = match[1] ?? match[2]?.trim();
		const version = match[3]?.trim().replace(/\s+#.*$/, "");
		if (name && version) catalog.set(name, version.replace(/^"|"$/g, ""));
	}
	return catalog;
}

function parseWorkspaceStringList(key: string): string[] {
	const workspaceConfig = readFileSync(join(WORKSPACE_ROOT, "pnpm-workspace.yaml"), "utf8");
	const values: string[] = [];
	let inList = false;
	for (const line of workspaceConfig.split(/\r?\n/)) {
		if (line === `${key}:`) {
			inList = true;
			continue;
		}
		if (inList && /^\S/.test(line)) break;
		if (!inList) continue;

		const match = line.match(/^\s{2}-\s+(.+)$/);
		if (!match) continue;
		const value = match[1]!.replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
		if (value) values.push(value);
	}
	return values;
}

function parseWorkspaceNumber(key: string): number {
	const workspaceConfig = readFileSync(join(WORKSPACE_ROOT, "pnpm-workspace.yaml"), "utf8");
	const match = workspaceConfig.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"));
	const value = Number(match?.[1]);
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new Error(`Missing numeric ${key} in pnpm-workspace.yaml`);
	}
	return value;
}

/** npm's `--before` for the workspace's `minimumReleaseAge`, which is in minutes. */
function npmReleaseCutoff(): string {
	return new Date(Date.now() - parseWorkspaceNumber("minimumReleaseAge") * 60_000).toISOString();
}

async function runPackageManager(
	packageManager: PackageManager,
	args: string[],
	cwd: string,
	timeout: number,
): Promise<string> {
	try {
		const { stdout } = await execAsync(packageManager, args, {
			cwd,
			timeout,
			maxBuffer: 10 * 1024 * 1024,
			env: consumerEnvironment({ CI: "true" }),
		});
		return stdout;
	} catch (error) {
		const stdout = error instanceof Error && "stdout" in error ? String(error.stdout) : "";
		const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
		throw new Error(`${packageManager} ${args.join(" ")} failed:\n${stderr || stdout}`, {
			cause: error,
		});
	}
}

async function packLocalPackages(
	packages: WorkspacePackage[],
	tarballDir: string,
): Promise<Map<string, string>> {
	const packed = await Promise.all(
		packages.map(async ({ dir, manifest }) => {
			const output = await runPackageManager(
				"pnpm",
				["pack", "--pack-destination", tarballDir, "--json"],
				dir,
				120_000,
			);
			const { filename } = JSON.parse(output) as { filename?: unknown };
			if (typeof filename !== "string") {
				throw new Error(`pnpm pack did not return a tarball for ${manifest.name}`);
			}
			const tarballPath = isAbsolute(filename) ? filename : resolve(tarballDir, filename);
			return [manifest.name, tarballPath] as const;
		}),
	);
	return new Map(packed);
}

function resolveStandaloneDependencies(
	dependencies: Record<string, string> | undefined,
	catalog: Map<string, string>,
	tarballs: Map<string, string>,
): Record<string, string> | undefined {
	if (!dependencies) return undefined;
	return Object.fromEntries(
		Object.entries(dependencies).map(([name, version]) => {
			const tarball = tarballs.get(name);
			if (tarball) return [name, pathToFileURL(tarball).href];
			if (version === "catalog:") {
				const catalogVersion = catalog.get(name);
				if (!catalogVersion) throw new Error(`Missing catalog version for ${name}`);
				return [name, catalogVersion];
			}
			if (version.startsWith("workspace:")) {
				throw new Error(`Missing local tarball for workspace dependency ${name}`);
			}
			return [name, version];
		}),
	);
}

function prepareStandaloneTemplate(
	platform: PlatformCase,
	projectDir: string,
	tarballs: Map<string, string>,
): void {
	cpSync(platform.templateDir, projectDir, {
		recursive: true,
		filter: (source) => !COPY_EXCLUDES.has(basename(source)),
	});

	const manifestPath = join(projectDir, "package.json");
	const manifest = readManifest(manifestPath);
	const catalog = parseCatalog();
	manifest.name = "emdash-isolated-install-smoke";
	manifest.dependencies = resolveStandaloneDependencies(manifest.dependencies, catalog, tarballs);
	manifest.devDependencies = resolveStandaloneDependencies(
		manifest.devDependencies,
		catalog,
		tarballs,
	);
	if (platform.roomUpgrades) enableCoEditing(projectDir);

	if (platform.packageManager === "npm") {
		delete manifest.packageManager;
		const directDependencies = new Set(Object.keys(manifest.dependencies ?? {}));
		manifest.overrides = Object.fromEntries(
			Array.from(tarballs.entries(), ([name, tarball]) => [
				name,
				directDependencies.has(name) ? `$${name}` : pathToFileURL(tarball).href,
			]),
		);
		writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
		copySmokeSupport(projectDir);
		return;
	}

	manifest.packageManager = readManifest(join(WORKSPACE_ROOT, "package.json")).packageManager;
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

	const overrides = Array.from(
		tarballs.entries(),
		([name, tarball]) =>
			`  ${JSON.stringify(name)}: ${JSON.stringify(pathToFileURL(tarball).href)}`,
	).join("\n");
	const allowBuilds =
		platform.id === "cloudflare"
			? "  esbuild: true\n  workerd: true\n  sharp: false"
			: "  esbuild: true\n  sharp: true\n  workerd: false";
	const releaseAgeExcludes = Array.from(
		new Set([...parseWorkspaceStringList("minimumReleaseAgeExclude"), "emdash", "@emdash-cms/*"]),
		(value) => `  - ${JSON.stringify(value)}`,
	).join("\n");
	const minimumReleaseAge = parseWorkspaceNumber("minimumReleaseAge");
	writeFileSync(
		join(projectDir, "pnpm-workspace.yaml"),
		`minimumReleaseAge: ${minimumReleaseAge}
minimumReleaseAgeExclude:
${releaseAgeExcludes}
blockExoticSubdeps: true
strictDepBuilds: true
overrides:
${overrides}
allowBuilds:
${allowBuilds}
`,
	);
	copySmokeSupport(projectDir);
}

/** Turns co-editing on explicitly, so the smoke doesn't depend on the option's default. */
function enableCoEditing(projectDir: string): void {
	const configPath = join(projectDir, "astro.config.mjs");
	const config = readFileSync(configPath, "utf8");
	const withCoEditing = config.replace("emdash({", "emdash({\n\t\t\tcoEditing: true,");
	if (withCoEditing === config) throw new Error(`No emdash() call in ${configPath}`);
	writeFileSync(configPath, withCoEditing);
}

function copySmokeSupport(projectDir: string): void {
	const smokeSupportDir = join(projectDir, ".emdash-smoke");
	mkdirSync(join(smokeSupportDir, "fixtures"), { recursive: true });
	cpSync(SMOKE_FONT_PROVIDER_PATH, join(smokeSupportDir, "smoke-font-provider.mjs"));
	cpSync(SMOKE_FONT_PATH, join(smokeSupportDir, "fixtures/codicon.ttf"));
}

function astroBinary(projectDir: string): string {
	return join(
		projectDir,
		"node_modules/.bin",
		process.platform === "win32" ? "astro.cmd" : "astro",
	);
}

function nodeOptionsWithSmokeFontProvider(projectDir: string): string {
	const providerImport = pathToFileURL(
		join(projectDir, ".emdash-smoke/smoke-font-provider.mjs"),
	).href;
	return [process.env.NODE_OPTIONS, `--import=${providerImport}`].filter(Boolean).join(" ");
}

async function waitForReady(
	serverProcess: ReturnType<typeof spawn>,
	readOutput: () => string,
): Promise<void> {
	const deadline = Date.now() + STARTUP_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) {
			throw new Error(
				`Isolated dev server exited before responding:\n${readOutput().slice(-5000)}`,
			);
		}
		if (/\bready in \d+ ms\b/.test(readOutput())) return;
		await new Promise((resolveSleep) => setTimeout(resolveSleep, 250));
	}
	throw new Error(
		`Isolated dev server was not ready within ${STARTUP_TIMEOUT_MS}ms:\n${readOutput().slice(-5000)}`,
	);
}

async function fetchWithServerOutput(url: string, readOutput: () => string): Promise<Response> {
	try {
		return await fetch(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(PAGE_REQUEST_TIMEOUT_MS),
		});
	} catch (error) {
		const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		throw new Error(`Request to ${url} failed (${reason}):\n${readOutput()}`, { cause: error });
	}
}

async function waitForInjectedRoute(
	url: string,
	readOutput: () => string,
	options: {
		timeoutMs?: number;
		requestTimeoutMs?: number;
		retryRequestTimeouts?: boolean;
	} = {},
): Promise<Response> {
	const {
		timeoutMs = INJECTED_ROUTE_TIMEOUT_MS,
		requestTimeoutMs = INJECTED_ROUTE_REQUEST_TIMEOUT_MS,
		retryRequestTimeouts = true,
	} = options;
	const deadline = Date.now() + timeoutMs;
	let lastBody = "";
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url, {
				redirect: "manual",
				signal: AbortSignal.timeout(Math.max(1, Math.min(requestTimeoutMs, deadline - Date.now()))),
			});
			if (response.status !== 404 && response.status < 500) return response;
			lastBody = await response.text();
			lastError = undefined;
		} catch (error) {
			const requestTimedOut =
				error instanceof DOMException &&
				(error.name === "AbortError" || error.name === "TimeoutError");
			const isTransient = error instanceof TypeError || requestTimedOut;
			if (!isTransient) throw error;
			lastError = error;
			if (requestTimedOut && !retryRequestTimeouts) break;
		}
		await new Promise((resolveSleep) => setTimeout(resolveSleep, 250));
	}
	const lastErrorMessage =
		lastError instanceof Error ? `${lastError.name}: ${lastError.message}` : "";
	throw new Error(
		`Injected route was not ready:\n${readOutput()}\n${lastBody}\n${lastErrorMessage}`,
	);
}

it("retries when an injected route request times out during startup", async () => {
	let requestCount = 0;
	const server = createServer((_request, response) => {
		requestCount++;
		if (requestCount === 1) return;
		response.writeHead(302, { location: "/" });
		response.end();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Test server did not bind to TCP");

	try {
		const response = await waitForInjectedRoute(
			`http://127.0.0.1:${address.port}/`,
			() => "test output",
			{ timeoutMs: 1000, requestTimeoutMs: 25 },
		);
		expect(response.status).toBe(302);
		expect(requestCount).toBe(2);
	} finally {
		const closed = once(server, "close");
		server.closeAllConnections();
		server.close();
		await closed;
	}
});

it("does not retry a timed-out state-changing request", async () => {
	let requestCount = 0;
	const server = createServer(() => {
		requestCount++;
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Test server did not bind to TCP");

	try {
		await expect(
			waitForInjectedRoute(`http://127.0.0.1:${address.port}/`, () => "test output", {
				timeoutMs: 1000,
				requestTimeoutMs: 25,
				retryRequestTimeouts: false,
			}),
		).rejects.toThrow("Injected route was not ready");
		expect(requestCount).toBe(1);
	} finally {
		const closed = once(server, "close");
		server.closeAllConnections();
		server.close();
		await closed;
	}
});

it("retries when an injected route returns a transient server error", async () => {
	let requestCount = 0;
	const server = createServer((_request, response) => {
		requestCount++;
		if (requestCount === 1) {
			response.writeHead(500);
			response.end("setup still in progress");
			return;
		}
		response.writeHead(302, { location: "/" });
		response.end();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Test server did not bind to TCP");

	try {
		const response = await waitForInjectedRoute(`http://127.0.0.1:${address.port}/`, () => "");
		expect(response.status).toBe(302);
		expect(requestCount).toBe(2);
	} finally {
		const closed = once(server, "close");
		server.closeAllConnections();
		server.close();
		await closed;
	}
});

async function stopServer(serverProcess: ReturnType<typeof spawn>): Promise<void> {
	if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) return;
	const exited = once(serverProcess, "exit");
	if (!serverProcess.kill("SIGTERM")) return;
	const stopped = await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })]);
	if (stopped) return;
	serverProcess.kill("SIGKILL");
	await Promise.race([exited, delay(1000, undefined, { ref: false })]);
}

describe.sequential("Isolated template installs", () => {
	let temporaryDirectory: string;
	const projectDirs = new Map<PlatformCase["id"], string>();

	beforeAll(async () => {
		await ensureBuilt();
		temporaryDirectory = mkdtempSync(join(tmpdir(), "emdash-isolated-install-"));
		const tarballDir = join(temporaryDirectory, "tarballs");
		const storeDir = join(temporaryDirectory, "pnpm-store");
		const npmCacheDir = join(temporaryDirectory, "npm-cache");
		mkdirSync(tarballDir);
		const tarballs = await packLocalPackages(
			localPackageClosure(discoverWorkspacePackages()),
			tarballDir,
		);
		await Promise.all(
			PLATFORM_CASES.map(async (platform) => {
				const projectDir = join(temporaryDirectory, platform.id);
				projectDirs.set(platform.id, projectDir);
				prepareStandaloneTemplate(platform, projectDir, tarballs);
				if (platform.packageManager === "npm") {
					await runPackageManager(
						"npm",
						[
							"install",
							"--no-audit",
							"--no-fund",
							"--ignore-scripts",
							`--before=${npmReleaseCutoff()}`,
							"--cache",
							npmCacheDir,
						],
						projectDir,
						INSTALL_TIMEOUT_MS,
					);
					await runPackageManager("npm", ["rebuild", ...NPM_BUILDS], projectDir, 120_000);
					return;
				}
				await runPackageManager(
					"pnpm",
					["install", "--no-frozen-lockfile", "--reporter=append-only", "--store-dir", storeDir],
					projectDir,
					INSTALL_TIMEOUT_MS,
				);
			}),
		);
	}, INSTALL_TIMEOUT_MS + 180_000);

	afterAll(() => {
		if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
	});

	it("inherits workspace release-age exclusions", () => {
		const expected = parseWorkspaceStringList("minimumReleaseAgeExclude");
		const expectedAge = parseWorkspaceNumber("minimumReleaseAge");
		for (const platform of PLATFORM_CASES) {
			if (platform.packageManager !== "pnpm") continue;
			const projectDir = projectDirs.get(platform.id);
			if (!projectDir) throw new Error(`Missing isolated ${platform.name} project`);
			const workspaceConfig = readFileSync(join(projectDir, "pnpm-workspace.yaml"), "utf8");
			expect(workspaceConfig).toContain(`minimumReleaseAge: ${expectedAge}`);
			for (const value of expected) {
				expect(workspaceConfig).toContain(`  - ${JSON.stringify(value)}`);
			}
		}
	});

	for (const platform of PLATFORM_CASES) {
		describe(platform.name, () => {
			it("installs packed EmDash packages outside the workspace", () => {
				const projectDir = projectDirs.get(platform.id);
				if (!projectDir) throw new Error(`Missing isolated ${platform.name} project`);
				const canonicalTemporaryDirectory = realpathSync(temporaryDirectory);
				for (const name of platform.localPackageRoots) {
					const installedPackage = realpathSync(join(projectDir, "node_modules", name));
					expect(installedPackage.startsWith(`${canonicalTemporaryDirectory}${sep}`)).toBe(true);
					expect(relative(WORKSPACE_ROOT, installedPackage).startsWith("..")).toBe(true);
				}
			});

			it(
				"cold-starts from the packed install",
				{ timeout: STARTUP_TIMEOUT_MS + 60_000 },
				async () => {
					const projectDir = projectDirs.get(platform.id);
					if (!projectDir) throw new Error(`Missing isolated ${platform.name} project`);
					const viteCache = join(projectDir, "node_modules/.vite");
					rmSync(viteCache, { recursive: true, force: true });
					const devLogPath = join(projectDir, ".astro/dev.log");
					rmSync(devLogPath, { force: true });

					const serverEnv = consumerEnvironment({
						CI: "true",
						ASTRO_TELEMETRY_DISABLED: "1",
						EMDASH_ENCRYPTION_KEY: SMOKE_ENCRYPTION_KEY,
						NODE_OPTIONS: nodeOptionsWithSmokeFontProvider(projectDir),
						WRANGLER_LOG_PATH: join(temporaryDirectory, "wrangler.log"),
					});
					delete serverEnv.CODEX_THREAD_ID;
					const serverProcess = spawn(
						astroBinary(projectDir),
						["dev", "--port", String(platform.port)],
						{
							cwd: projectDir,
							env: serverEnv,
							stdio: "pipe",
						},
					);
					let output = "";
					serverProcess.stdout?.on("data", (data: Buffer) => {
						output += data.toString();
					});
					serverProcess.stderr?.on("data", (data: Buffer) => {
						output += data.toString();
					});
					const readOutput = () =>
						stripVTControlCharacters(
							[output, existsSync(devLogPath) ? readFileSync(devLogPath, "utf8") : ""].join("\n"),
						);

					try {
						await waitForReady(serverProcess, readOutput);
						const setup = await waitForInjectedRoute(
							`http://localhost:${platform.port}/_emdash/api/setup/dev-bypass?redirect=/`,
							readOutput,
							{
								requestTimeoutMs: INJECTED_ROUTE_TIMEOUT_MS,
								retryRequestTimeouts: false,
							},
						);
						const setupBody = await setup.text();
						expect([200, 302, 307, 308], `${readOutput()}\n${setupBody}`).toContain(setup.status);

						const frontend = await fetchWithServerOutput(
							`http://localhost:${platform.port}/`,
							readOutput,
						);
						const frontendBody = await frontend.text();
						expect([200, 302, 307, 308], `${readOutput()}\n${frontendBody}`).toContain(
							frontend.status,
						);

						const admin = await fetchWithServerOutput(
							`http://localhost:${platform.port}/_emdash/admin/`,
							readOutput,
						);
						const adminBody = await admin.text();
						expect(admin.status, `${readOutput()}\n${adminBody}`).toBeLessThan(500);

						const observationDeadline = Date.now() + 5_000;
						while (Date.now() < observationDeadline) {
							const optimizerOutput = readOutput();
							if (platform.id === "cloudflare") {
								expect(optimizerOutput).not.toMatch(LATE_MANIFEST_OPTIMIZATION);
							}
							expect(optimizerOutput).not.toMatch(MISSING_SSR_DEPENDENCY);
							await new Promise((resolveSleep) => setTimeout(resolveSleep, 100));
						}
					} finally {
						await stopServer(serverProcess);
					}
				},
			);

			if (platform.roomUpgrades) {
				it(
					"serves /_image transforms and takes room upgrades on the built server",
					{ timeout: BUILD_TIMEOUT_MS + STARTUP_TIMEOUT_MS },
					async () => {
						const projectDir = projectDirs.get(platform.id);
						if (!projectDir) throw new Error(`Missing isolated ${platform.name} project`);
						const origin = `127.0.0.1:${platform.port}`;
						const uploadsDir = join(projectDir, "uploads");
						mkdirSync(uploadsDir, { recursive: true });
						writeFileSync(join(uploadsDir, "smoke.png"), SMOKE_PNG);
						const env = consumerEnvironment({
							CI: "true",
							ASTRO_TELEMETRY_DISABLED: "1",
							EMDASH_ENCRYPTION_KEY: SMOKE_ENCRYPTION_KEY,
							EMDASH_SITE_URL: `http://${origin}`,
							NODE_OPTIONS: nodeOptionsWithSmokeFontProvider(projectDir),
						});
						try {
							await execAsync(astroBinary(projectDir), ["build"], {
								cwd: projectDir,
								env,
								timeout: BUILD_TIMEOUT_MS,
								maxBuffer: 10 * 1024 * 1024,
							});
						} catch (error) {
							const stdout =
								error instanceof Error && "stdout" in error ? String(error.stdout) : "";
							const stderr =
								error instanceof Error && "stderr" in error ? String(error.stderr) : "";
							throw new Error(`astro build failed:\n${stderr}\n${stdout}`, { cause: error });
						}

						const serverProcess = spawn(
							process.execPath,
							[join(projectDir, "dist/server/entry.mjs")],
							{
								cwd: projectDir,
								env: { ...env, HOST: "127.0.0.1", PORT: String(platform.port) },
								stdio: "pipe",
							},
						);
						let output = "";
						serverProcess.stdout?.on("data", (data: Buffer) => {
							output += data.toString();
						});
						serverProcess.stderr?.on("data", (data: Buffer) => {
							output += data.toString();
						});
						const readOutput = () => stripVTControlCharacters(output);

						try {
							// The upgrade listener attaches on the first EmDash request.
							await waitForInjectedRoute(`http://${origin}/_emdash/api/manifest`, readOutput, {
								timeoutMs: STARTUP_TIMEOUT_MS,
							});
							const mediaHref = encodeURIComponent(
								`http://${origin}/_emdash/api/media/file/smoke.png`,
							);
							const transformed = await fetchWithServerOutput(
								`http://${origin}/_image?href=${mediaHref}&w=1&f=webp`,
								readOutput,
							);
							const transformedBytes = new Uint8Array(await transformed.arrayBuffer());
							expect(transformed.status, readOutput()).toBe(200);
							expect(transformed.headers.get("content-type")).toBe("image/webp");
							expect(transformedBytes.byteLength).toBeGreaterThan(0);

							const socket = await openSocket(
								`ws://${origin}${roomPath("", "posts", "x", "forged")}`,
							);
							expect(socket.status, readOutput()).toBe(101);
							expect((await socket.closed).code, readOutput()).toBe(CLOSE_CODES.busy);
						} finally {
							await stopServer(serverProcess);
						}
						expect(readOutput()).not.toContain(SECOND_YJS);
					},
				);
			}
		});
	}
});
