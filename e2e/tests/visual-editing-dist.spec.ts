import { type ChildProcess, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

test.setTimeout(180_000);
test.skip(
	process.env.EMDASH_E2E_TARGET === "cloudflare",
	"This suite starts its own Node fixture.",
);

type PackageLinks = Record<string, string>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STARTER = join(ROOT, "templates/starter");

async function linkDependencies(from: string, to: string, overrides: PackageLinks = {}) {
	await mkdir(to, { recursive: true });
	for (const name of await readdir(from)) {
		if (name.startsWith(".")) continue;
		const scope = name.startsWith("@");
		const packageNames = scope ? await readdir(join(from, name)) : [name];
		for (const packageName of packageNames) {
			const fullName = scope ? `${name}/${packageName}` : name;
			const source =
				overrides[fullName] ?? (scope ? join(from, name, packageName) : join(from, name));
			const destination = join(to, fullName);
			await mkdir(dirname(destination), { recursive: true });
			await rm(destination, { recursive: true, force: true });
			await symlink(await realpath(source), destination, "dir");
		}
	}
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolvePromise, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolvePromise());
	});
	const address = server.address();
	if (typeof address !== "object" || address === null) throw new Error("No server address");
	const port = address.port;
	await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
	return port;
}

async function waitForServer(url: string): Promise<void> {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(`${url}/_emdash/api/setup/status`, {
				signal: AbortSignal.timeout(5000),
			});
			if (response.ok) return;
		} catch {
			// The Astro process may still be starting.
		}
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
	}
	throw new Error("Timed out waiting for the isolated Astro server");
}

// Copy the packages into node_modules: workspace symlinks bypass Vite's optimizer,
// and an in-repo project uses the admin source alias instead of the shipped dist.
async function makeFixture(workDir: string): Promise<void> {
	await cp(join(STARTER, "src"), join(workDir, "src"), { recursive: true });
	await cp(join(STARTER, "seed"), join(workDir, "seed"), { recursive: true });
	await cp(join(STARTER, "package.json"), join(workDir, "package.json"));
	await writeFile(
		join(workDir, "astro.config.mjs"),
		`import node from "@astrojs/node";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import emdash, { local } from "emdash/astro";
import { sqlite } from "emdash/db";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [react(), emdash({ database: sqlite({ url: "file:./data.db" }), storage: local({ directory: "./uploads", baseUrl: "/_emdash/api/media/file" }) })],
  devToolbar: { enabled: false },
  vite: { server: { fs: { strict: false } } },
});
`,
	);

	const rootModules = join(workDir, "node_modules");
	await linkDependencies(join(STARTER, "node_modules"), rootModules);
	await rm(join(rootModules, "emdash"), { recursive: true, force: true });

	const core = join(workDir, "node_modules/emdash");
	await mkdir(core, { recursive: true });
	for (const entry of ["dist", "src", "package.json", "locals.d.ts"]) {
		await cp(join(ROOT, "packages/core", entry), join(core, entry), { recursive: true });
	}
	const admin = join(workDir, "node_modules/@emdash-cms/admin");
	await rm(admin, { recursive: true, force: true });
	await mkdir(admin, { recursive: true });
	for (const entry of ["dist", "package.json"]) {
		await cp(join(ROOT, "packages/admin", entry), join(admin, entry), { recursive: true });
	}

	await linkDependencies(join(ROOT, "packages/core/node_modules"), join(core, "node_modules"), {
		"@emdash-cms/admin": admin,
	});
	await linkDependencies(join(ROOT, "packages/admin/node_modules"), join(admin, "node_modules"));
}

test("loads visual editing with installed admin dist dependencies", async ({ page }, testInfo) => {
	const workDir = await mkdtemp(join(tmpdir(), "emdash-visual-editing-"));
	const port = await freePort();
	const serverUrl = `http://127.0.0.1:${port}`;
	const output: Buffer[] = [];
	let astro: ChildProcess | undefined;
	const pageErrors: Error[] = [];
	page.on("pageerror", (error) => pageErrors.push(error));
	try {
		await makeFixture(workDir);
		astro = spawn(
			process.execPath,
			[
				await realpath(join(STARTER, "node_modules/astro/bin/astro.mjs")),
				"dev",
				"--host",
				"127.0.0.1",
				"--port",
				String(port),
			],
			{
				cwd: workDir,
				env: { ...process.env, ASTRO_DEV_BACKGROUND: "1" },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		astro.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
		astro.stderr?.on("data", (chunk: Buffer) => output.push(chunk));
		await waitForServer(serverUrl);
		await page.goto(`${serverUrl}/_emdash/api/setup/dev-bypass?redirect=/`);
		await page.waitForLoadState("networkidle");
		await page
			.context()
			.addCookies([{ name: "emdash-edit-mode", value: "true", url: `${serverUrl}/` }]);

		const checkEditor = async (path: string, text: string) => {
			await page.goto(`${serverUrl}${path}`);
			const editor = page.locator(".emdash-inline-editor");
			await expect(editor).toBeVisible({ timeout: 30_000 });
			await expect(
				page.getByRole("textbox", { name: "Rich text editor", exact: true }),
			).toBeEditable();
			await expect(editor).toContainText(text);
		};
		await checkEditor("/posts/welcome", "This is a starter post.");
		await page.reload();
		await expect(page.getByRole("textbox", { name: "Rich text editor", exact: true })).toBeEditable(
			{ timeout: 30_000 },
		);
		await expect(page.locator(".emdash-inline-editor")).toContainText("This is a starter post.");
		await checkEditor("/about", "This is the about page.");
		expect(pageErrors.filter((error) => /keyed plugin|prosemirror/i.test(error.message))).toEqual(
			[],
		);
	} catch (error) {
		await testInfo.attach("page-errors", {
			body: pageErrors.map(String).join("\n"),
			contentType: "text/plain",
		});
		await testInfo.attach("isolated-astro-server.log", {
			body: Buffer.concat(output),
			contentType: "text/plain",
		});
		throw error;
	} finally {
		if (astro && astro.exitCode === null) {
			const stopped = new Promise<void>((resolvePromise) =>
				astro?.once("exit", () => resolvePromise()),
			);
			astro.kill("SIGTERM");
			const forceStop = setTimeout(() => astro?.kill("SIGKILL"), 5000);
			await stopped;
			clearTimeout(forceStop);
		}
		await rm(workDir, { recursive: true, force: true });
	}
});
