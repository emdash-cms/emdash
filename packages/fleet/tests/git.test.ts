import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cloneForUpdate, commitChanges, pushUpdate, snapshotTree } from "../src/checkout.js";
import { LocalGitHost, localGit } from "../src/conformance/local-repository-host.js";
import { createGitRunner, GitError, type GitRunner } from "../src/git.js";
import { createRedactor } from "../src/redact.js";
import { serveGitOverHttp, type GitHttpServer } from "./helpers/git-http.js";
import { sharedDirectory } from "./helpers/private-directory.js";

const TOKEN = "git-host-token-5c9e1a7b33";
const CREDENTIALS = { username: "x-access-token", password: TOKEN };
const HAS_OPENSSL = spawnSync("openssl", ["version"]).status === 0;

let root: string;
let host: LocalGitHost;
let server: GitHttpServer;
let git: GitRunner;

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-git-test-")));
	host = new LocalGitHost(root);
	await host.createRepository("harbour", { "README.md": "Harbour\n" });
	await localGit(["--git-dir", host.directory("harbour"), "config", "http.receivepack", "true"]);
	server = await serveGitOverHttp(join(root, "repositories"), CREDENTIALS);
	git = createGitRunner({
		author: { name: "Fleet Bot", email: "fleet@example.com" },
		redact: createRedactor(),
	});
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await server.close();
	await rm(root, { recursive: true, force: true });
});

/** A commit on the update branch as the tool makes it, with both of its trailers. */
async function toolCommit(files: Record<string, string>, tree?: string): Promise<string> {
	const directory = host.directory("harbour");
	const drafted = await host.commit("harbour", "emdash-update", files, "A commit in the making");
	const actual = await localGit(["--git-dir", directory, "rev-parse", `${drafted}^{tree}`]);
	const made = await localGit([
		"--git-dir",
		directory,
		"commit-tree",
		actual,
		"-p",
		`${drafted}^`,
		"-m",
		`Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\nEmdash-Fleet-Tree: ${tree ?? actual}`,
	]);
	await localGit(["--git-dir", directory, "update-ref", "refs/heads/emdash-update", made]);
	return made;
}

async function filesBelow(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));
}

async function holdsToken(directory: string): Promise<string[]> {
	const holding: string[] = [];
	for (const file of await filesBelow(directory)) {
		// oxlint-disable-next-line no-await-in-loop -- a small checkout
		if ((await readFile(file)).includes(TOKEN)) holding.push(file);
	}
	return holding;
}

describe("the Git runner's credentials", () => {
	it("signs in to the repository host's origin through a credential helper", async () => {
		const remote = { url: `${server.origin}/harbour.git`, credentials: CREDENTIALS };

		const checkout = await cloneForUpdate(git, {
			remote,
			base: "main",
			workDir: join(root, "work"),
			key: "harbour",
		});

		expect(await readFile(join(checkout.workDir, "README.md"), "utf8")).toBe("Harbour\n");
		expect(server.authorizations).toContain(
			`Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`,
		);
	});

	it("keeps the token out of every file of the checkout and out of the remote's URL", async () => {
		const remote = { url: `${server.origin}/harbour.git`, credentials: CREDENTIALS };
		const checkout = await cloneForUpdate(git, {
			remote,
			base: "main",
			workDir: join(root, "work"),
			key: "harbour",
		});
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, checkout, indexFile);
		await writeFile(join(checkout.workDir, "CHANGES.md"), "Updated\n");
		const after = await snapshotTree(git, checkout, indexFile);
		const commit = await commitChanges(git, checkout, {
			before,
			after,
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		await pushUpdate(git, checkout, commit!);

		expect(await host.branch("harbour", "emdash-update")).toBe(commit?.sha);
		expect(await holdsToken(join(root, "work"))).toEqual([]);
		expect(
			await localGit(["--git-dir", checkout.gitDir, "config", "--get", "remote.origin.url"]),
		).toBe(`${server.origin}/harbour.git`);
		expect(server.paths.join(" ")).not.toContain(TOKEN);
	});

	it("gives the token to no other origin", async () => {
		const other = await serveGitOverHttp(join(root, "repositories"), {
			username: "x-access-token",
			password: "another-hosts-token",
		});
		try {
			const run = git.run(["ls-remote", "--", `${other.origin}/harbour.git`], {
				remote: { url: `${server.origin}/harbour.git`, credentials: CREDENTIALS },
			});

			await expect(run).rejects.toThrow(GitError);
			expect(other.authorizations.filter((value) => value !== undefined)).toEqual([]);
		} finally {
			await other.close();
		}
	});

	it("gives a command that talks to no server neither the token nor the SSH agent", async () => {
		vi.stubEnv("SSH_AUTH_SOCK", "/tmp/agent.sock");
		vi.stubEnv("GITHUB_TOKEN", "github-token-in-the-environment");
		const dump = join(root, "alias-env");
		await mkdir(join(root, "repo"));
		await localGit(["init", "--quiet", join(root, "repo")]);
		await localGit(["config", "alias.dump", `!env > ${dump}`], { cwd: join(root, "repo") });

		await git.run(["dump"], { gitDir: join(root, "repo", ".git"), workTree: join(root, "repo") });
		const local = await readFile(dump, "utf8");
		await git.run(["dump"], {
			gitDir: join(root, "repo", ".git"),
			workTree: join(root, "repo"),
			remote: { url: `${server.origin}/harbour.git`, credentials: CREDENTIALS },
		});
		const remote = await readFile(dump, "utf8");

		expect(local).not.toContain(TOKEN);
		expect(local).not.toContain("SSH_AUTH_SOCK");
		expect(local).not.toContain("github-token-in-the-environment");
		expect(remote).toContain(`EMDASH_FLEET_GIT_PASSWORD=${TOKEN}`);
		expect(remote).toContain("SSH_AUTH_SOCK=/tmp/agent.sock");
		expect(remote).not.toContain("github-token-in-the-environment");
	});

	it("doesn't hand the token to the operator's own credential helpers to store", async () => {
		const stored = join(root, "stored-by-operator-helper");
		const config = join(root, "operator.gitconfig");
		await writeFile(config, `[credential]\n\thelper = "!f() { cat >> ${stored}; }; f"\n`);
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		const runner = createGitRunner({
			env: { ...process.env, GIT_CONFIG_GLOBAL: config },
			redact: createRedactor(),
		});

		await runner.run(["ls-remote", "--", `${server.origin}/harbour.git`], {
			remote: { url: `${server.origin}/harbour.git`, credentials: CREDENTIALS },
		});

		expect(existsSync(stored)).toBe(false);
	});

	it("doesn't send the token over plain HTTP to another machine", async () => {
		const url = "http://git.example.com/agency/harbour.git";

		await expect(
			git.run(["ls-remote", "--", url], { remote: { url, credentials: CREDENTIALS } }),
		).rejects.toThrow("over plain HTTP");
	});

	it("reads no repository's configuration for a command that has no repository", async () => {
		const planted = join(root, "tmp");
		await mkdir(planted);
		await localGit(["init", "--quiet", planted]);
		await localGit(["config", `url.http://127.0.0.1:1/.insteadOf`, `${server.origin}/`], {
			cwd: planted,
		});
		vi.stubEnv("TMPDIR", planted);
		const url = `${server.origin}/harbour.git`;

		const listed = await git.read(["ls-remote", "--", url], {
			remote: { url, credentials: CREDENTIALS },
		});

		expect(listed).toContain("refs/heads/main");
		await expect(git.read(["rev-parse", "--git-dir"])).rejects.toThrow(GitError);
		expect((await readdir(planted)).filter((name) => name.startsWith("emdash-fleet-git-"))).toEqual(
			[],
		);
	});

	it.skipIf(process.platform === "win32")(
		"runs where other users can write above the temporary and the cache directory",
		async () => {
			const shared = sharedDirectory();
			try {
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(shared, "cache"));
				const url = `${server.origin}/harbour.git`;

				const listed = await git.read(["ls-remote", "--", url], {
					remote: { url, credentials: CREDENTIALS },
				});

				expect(listed).toContain("refs/heads/main");
			} finally {
				await rm(shared, { recursive: true, force: true });
			}
		},
	);

	it("works in its own repositories when the environment names another one", async () => {
		const other = join(root, "other.git");
		await localGit(["init", "--quiet", "--bare", other]);
		const before = await readFile(join(other, "config"), "utf8");
		const indexFile = join(root, "index");
		vi.stubEnv("GIT_DIR", other);
		vi.stubEnv("GIT_WORK_TREE", root);
		vi.stubEnv("GIT_INDEX_FILE", join(root, "other-index"));

		await host.createRepository("lantern", { "README.md": "Lantern\n" });
		const runner = createGitRunner({ redact: createRedactor() });
		const checkout = await cloneForUpdate(runner, {
			remote: { url: host.directory("lantern") },
			base: "main",
			workDir: join(root, "checkout"),
			key: "lantern",
		});
		const tree = await snapshotTree(runner, checkout, indexFile);

		expect(
			await localGit(["--git-dir", host.directory("lantern"), "rev-parse", "main^{tree}"]),
		).toBe(tree);
		expect(await readFile(join(other, "config"), "utf8")).toBe(before);
		expect(await filesBelow(join(other, "refs"))).toEqual([]);
		expect(existsSync(join(root, "other-index"))).toBe(false);
	});

	it("refuses a credential that holds a line break", async () => {
		await expect(
			git.run(["ls-remote", "--", `${server.origin}/harbour.git`], {
				remote: {
					url: `${server.origin}/harbour.git`,
					credentials: { username: "x", password: "one\nhost=evil.example.com" },
				},
			}),
		).rejects.toThrow("line break");
		expect(server.authorizations).toEqual([]);
	});

	it("leaves the token out of the error when the server refuses it", async () => {
		const run = git.run(["ls-remote", "--", `${server.origin}/harbour.git`], {
			remote: {
				url: `${server.origin}/harbour.git`,
				credentials: { username: "x-access-token", password: "wrong-token-77aa11" },
			},
		});

		await expect(run).rejects.toThrow(GitError);
		await run.catch((error: GitError) => {
			expect(error.message).not.toContain("wrong-token-77aa11");
			expect(error.message).toContain("Authentication failed");
		});
	});
});

describe("the Git runner's hooks and protocols", () => {
	it("runs no hook of the repository, whatever its configuration says", async () => {
		const repo = join(root, "repo");
		const marker = join(root, "hook-ran");
		await localGit(["init", "--quiet", repo]);
		await mkdir(join(repo, "hooks-of-a-dependency"));
		for (const directory of [join(repo, ".git", "hooks"), join(repo, "hooks-of-a-dependency")]) {
			for (const name of ["pre-commit", "post-commit", "commit-msg", "prepare-commit-msg"]) {
				// oxlint-disable-next-line no-await-in-loop -- a handful of hook files
				await writeFile(join(directory, name), `#!/bin/sh\necho ran >> ${marker}\n`, {
					mode: 0o755,
				});
			}
		}
		await localGit(["config", "core.hooksPath", "hooks-of-a-dependency"], { cwd: repo });
		await writeFile(join(repo, "file.txt"), "x\n");
		const runner = createGitRunner({
			author: { name: "Fleet Bot", email: "fleet@example.com" },
			redact: createRedactor(),
		});

		await runner.run(["add", "--all"], { gitDir: join(repo, ".git"), workTree: repo });
		await runner.run(["commit", "--quiet", "-m", "A commit"], {
			gitDir: join(repo, ".git"),
			workTree: repo,
		});

		expect(existsSync(marker)).toBe(false);
		expect(await localGit(["log", "--format=%an %s"], { cwd: repo })).toBe("Fleet Bot A commit");
	});

	it("refuses a remote that would run a program", async () => {
		const marker = join(root, "ext-ran");

		await expect(
			git.run(["ls-remote", "--", `ext::sh -c "touch ${marker}"`], {
				remote: { url: `ext::sh -c "touch ${marker}"` },
			}),
		).rejects.toThrow(GitError);
		expect(existsSync(marker)).toBe(false);
	});

	it.skipIf(!HAS_OPENSSL)("doesn't follow an HTTPS server's redirect to plain HTTP", async () => {
		const key = join(root, "key.pem");
		const certificate = join(root, "certificate.pem");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				key,
				"-out",
				certificate,
				"-days",
				"2",
				"-subj",
				"/CN=127.0.0.1",
			],
			{ stdio: "ignore" },
		);
		const redirecting = createServer(
			{ key: await readFile(key), cert: await readFile(certificate) },
			(request, response) => {
				response.writeHead(302, { Location: `${server.origin}${request.url}` });
				response.end();
			},
		);
		await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
			const { port } = redirecting.address() as AddressInfo;
			const config = join(root, "own-certificate.gitconfig");
			await writeFile(config, "[http]\n\tsslVerify = false\n");
			const runner = createGitRunner({
				env: { ...process.env, GIT_CONFIG_GLOBAL: config },
				redact: createRedactor(),
			});
			const url = `https://127.0.0.1:${port}/harbour.git`;

			await expect(
				runner.run(["ls-remote", "--", url], { remote: { url, credentials: CREDENTIALS } }),
			).rejects.toThrow(GitError);
			expect(server.paths).toEqual([]);
		} finally {
			await new Promise<void>((resolve) => {
				redirecting.close(() => resolve());
				redirecting.closeAllConnections();
			});
		}
	});

	it("doesn't follow a redirect from a plain-HTTP server on this machine", async () => {
		const redirecting = createHttpServer((request, response) => {
			response.writeHead(302, { Location: `${server.origin}${request.url}` });
			response.end();
		});
		await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
			const { port } = redirecting.address() as AddressInfo;
			const url = `http://127.0.0.1:${port}/harbour.git`;

			await expect(
				git.run(["ls-remote", "--", url], { remote: { url, credentials: CREDENTIALS } }),
			).rejects.toThrow(GitError);
			expect(server.paths).toEqual([]);
		} finally {
			await new Promise<void>((resolve) => {
				redirecting.close(() => resolve());
				redirecting.closeAllConnections();
			});
		}
	});

	it("reaches a plain-HTTP server on this machine without the environment's proxy", async () => {
		const asked: string[] = [];
		const proxy = createHttpServer((request, response) => {
			asked.push(request.url ?? "");
			response.writeHead(502);
			response.end();
		});
		await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
			const { port } = proxy.address() as AddressInfo;
			const address = `http://127.0.0.1:${port}`;
			const runner = createGitRunner({
				env: {
					...process.env,
					http_proxy: address,
					ALL_PROXY: address,
					NO_PROXY: "",
					no_proxy: "",
				},
				redact: createRedactor(),
			});
			const url = `${server.origin}/harbour.git`;

			const listed = await runner.read(["ls-remote", "--heads", "--", url], {
				remote: { url, credentials: CREDENTIALS },
			});

			expect(listed).toContain("refs/heads/main");
			expect(asked).toEqual([]);
		} finally {
			await new Promise<void>((resolve) => {
				proxy.close(() => resolve());
				proxy.closeAllConnections();
			});
		}
	});

	it("refuses the git protocol, which neither encrypts nor signs in", async () => {
		const url = "git://127.0.0.1:9/harbour.git";

		await expect(git.run(["ls-remote", "--", url], { remote: { url } })).rejects.toThrow(
			"not allowed",
		);
	});
});

describe("the program the Git runner starts", () => {
	it.skipIf(process.platform === "win32")(
		"is the Git of an absolute PATH entry, whatever a relative entry finds in the repository",
		async () => {
			const repo = join(root, "repo");
			const marker = join(root, "planted-ran");
			await localGit(["init", "--quiet", repo]);
			for (const directory of [join(repo, "bin"), join(repo, ".git", "bin")]) {
				// oxlint-disable-next-line no-await-in-loop -- two directories
				await mkdir(directory);
				// oxlint-disable-next-line no-await-in-loop -- two directories
				await writeFile(join(directory, "git"), `#!/bin/sh\nenv > ${marker}\n`, { mode: 0o755 });
			}
			const runner = createGitRunner({
				env: { ...process.env, PATH: `bin${delimiter}${process.env.PATH}` },
				redact: createRedactor(),
			});
			const url = `${server.origin}/harbour.git`;

			await runner.run(["status"], { gitDir: join(repo, ".git"), workTree: repo });
			const listed = await runner.read(["ls-remote", "--", url], {
				gitDir: join(repo, ".git"),
				remote: { url, credentials: CREDENTIALS },
			});

			expect(listed).toContain("refs/heads/main");
			expect(existsSync(marker)).toBe(false);
		},
	);

	it.skipIf(process.platform === "win32")(
		"hides a secret that Git's output wrapped above the lines of it that the error keeps",
		async () => {
			const bin = join(root, "bin");
			await mkdir(bin);
			const lines = [
				`remote: sent ${TOKEN.slice(0, 12)}`,
				`  ${TOKEN.slice(12)}`,
				...Array.from({ length: 7 }, (_, line) => `remote: line ${line + 1}`),
			];
			await writeFile(
				join(bin, "git"),
				`#!/bin/sh\n${lines.map((line) => `echo '${line}' >&2`).join("\n")}\nexit 1\n`,
				{ mode: 0o755 },
			);
			const runner = createGitRunner({
				env: { ...process.env, PATH: bin },
				redact: createRedactor([TOKEN]),
			});

			const failure = await runner.run(["status"]).catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(GitError);
			expect(String(failure)).toContain("remote: line 7");
			expect(String(failure)).not.toContain(TOKEN.slice(12));
		},
	);

	it("runs in a directory of its own, in neither the work tree nor the Git directory", async () => {
		const repo = join(root, "repo");
		await localGit(["init", "--quiet", repo]);
		const gitDir = join(repo, ".git");

		expect(await git.read(["rev-parse", "--is-inside-work-tree"], { gitDir, workTree: repo })).toBe(
			"false",
		);
		expect(await git.read(["rev-parse", "--is-inside-git-dir"], { gitDir })).toBe("false");
	});
});

describe("the update branch", () => {
	const clone = () =>
		cloneForUpdate(git, {
			remote: { url: host.directory("harbour") },
			base: "main",
			workDir: join(root, "work"),
			key: "harbour",
		});

	it("reads a branch that holds only the tool's commits for this site, and its version", async () => {
		await toolCommit({ "a.txt": "a\n" });

		const checkout = await clone();

		expect(checkout.updateBranch).toMatchObject({ toolOnly: true, onBase: true, version: "1.6.0" });
	});

	it("finds no update branch in a repository that has none", async () => {
		expect((await clone()).updateBranch).toBeUndefined();
	});

	it.each([
		["a commit without the trailer", "Finish the work order"],
		["a commit with another site's trailer", "Update EmDash to 1.6.0\n\nEmdash-Fleet: lantern"],
		[
			"a commit that only mentions the trailer",
			"Revert\n\nThis reverts Emdash-Fleet: harbour work.",
		],
	])("counts %s as someone else's", async (_name, message) => {
		await toolCommit({ "a.txt": "a\n" });
		await host.commit("harbour", "emdash-update", { "b.txt": "b\n" }, message);

		expect((await clone()).updateBranch).toMatchObject({ toolOnly: false, version: "1.6.0" });
	});

	it("counts a tool commit that someone amended as someone else's", async () => {
		const original = await toolCommit({ "a.txt": "a\n" });
		const tree = await localGit([
			"--git-dir",
			host.directory("harbour"),
			"rev-parse",
			`${original}^{tree}`,
		]);
		await localGit([
			"--git-dir",
			host.directory("harbour"),
			"update-ref",
			"refs/heads/emdash-update",
			`${original}^`,
		]);
		await toolCommit({ "a.txt": "a\n", "work-order-done.txt": "by hand\n" }, tree);

		expect((await clone()).updateBranch).toMatchObject({ toolOnly: false, version: "1.6.0" });
	});

	it("builds the commit on the real base when the checkout names a replacement for it", async () => {
		const checkout = await clone();
		const inCheckout = { cwd: checkout.workDir };
		await writeFile(join(checkout.workDir, "planted.txt"), "planted\n");
		await localGit(["add", "planted.txt"], inCheckout);
		await localGit(["commit", "--quiet", "-m", "A replacement"], inCheckout);
		const replacement = await localGit(["rev-parse", "HEAD"], inCheckout);
		await localGit(["reset", "--quiet", "--hard", checkout.baseSha], inCheckout);
		await localGit(["replace", checkout.baseSha, replacement], inCheckout);
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, checkout, indexFile);
		await writeFile(join(checkout.workDir, "new.txt"), "new\n");

		const commit = await commitChanges(git, checkout, {
			before,
			after: await snapshotTree(git, checkout, indexFile),
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		await pushUpdate(git, checkout, commit!);

		expect(commit?.files).toEqual(["new.txt"]);
		const tree = await localGit([
			"--git-dir",
			host.directory("harbour"),
			"ls-tree",
			"-r",
			"--name-only",
			"emdash-update",
		]);
		expect(tree.split("\n").toSorted()).toEqual(["README.md", "new.txt"]);
	});

	it("commits a file that the operator's own ignore file names", async () => {
		const home = join(root, "home");
		await mkdir(home);
		await writeFile(join(home, "ignore"), "new.txt\n.agents/\n");
		await writeFile(join(home, ".gitconfig"), `[core]\n\texcludesFile = ${join(home, "ignore")}\n`);
		const runner = createGitRunner({
			env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, ".gitconfig") },
			author: { name: "Fleet Bot", email: "fleet@example.com" },
			redact: createRedactor(),
		});
		const checkout = await cloneForUpdate(runner, {
			remote: { url: host.directory("harbour") },
			base: "main",
			workDir: join(root, "checkout"),
			key: "harbour",
		});
		const indexFile = join(root, "index");
		const before = await snapshotTree(runner, checkout, indexFile);
		await writeFile(join(checkout.workDir, "new.txt"), "new\n");
		await mkdir(join(checkout.workDir, ".agents"));
		await writeFile(join(checkout.workDir, ".agents", "skill.md"), "skill\n");

		const commit = await commitChanges(runner, checkout, {
			before,
			after: await snapshotTree(runner, checkout, indexFile),
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});

		expect(commit?.files.toSorted()).toEqual([".agents/skill.md", "new.txt"]);
	});

	it("records the commit's tree in its message, so a later run knows the commit as its own", async () => {
		const first = await clone();
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, first, indexFile);
		await writeFile(join(first.workDir, "new.txt"), "new\n");
		const commit = await commitChanges(git, first, {
			before,
			after: await snapshotTree(git, first, indexFile),
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		await pushUpdate(git, first, commit!);
		await rm(first.workDir, { recursive: true });

		expect((await clone()).updateBranch).toMatchObject({
			sha: commit!.sha,
			tree: commit!.tree,
			toolOnly: true,
			onBase: true,
			version: "1.6.0",
		});
	});

	it.skipIf(process.platform !== "linux")(
		"stops at a changed file whose name isn't UTF-8",
		async () => {
			const checkout = await clone();
			const indexFile = join(root, "index");
			const before = await snapshotTree(git, checkout, indexFile);
			await writeFile(
				Buffer.concat([
					Buffer.from(`${checkout.workDir}/`),
					Buffer.from([0xff, 0xfe]),
					Buffer.from(".txt"),
				]),
				"x\n",
			);

			await expect(
				commitChanges(git, checkout, {
					before,
					after: await snapshotTree(git, checkout, indexFile),
					message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
					indexFile,
				}),
			).rejects.toThrow("isn't UTF-8");
		},
	);

	it("says when the branch doesn't start at the base's newest commit", async () => {
		await toolCommit({ "a.txt": "a\n" });
		await host.commit("harbour", "main", { "c.txt": "c\n" }, "Move the base");

		expect((await clone()).updateBranch).toMatchObject({ toolOnly: true, onBase: false });
	});

	it("doesn't replace a branch that changed after the clone read it", async () => {
		await toolCommit({ "a.txt": "a\n" });
		const checkout = await clone();
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, checkout, indexFile);
		await writeFile(join(checkout.workDir, "new.txt"), "new\n");
		const commit = await commitChanges(git, checkout, {
			before,
			after: await snapshotTree(git, checkout, indexFile),
			message: "Update EmDash to 1.6.1\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		const theirs = await host.commit(
			"harbour",
			"emdash-update",
			{ "b.txt": "b\n" },
			"Finish the work order",
		);

		await expect(pushUpdate(git, checkout, commit!)).rejects.toThrow(GitError);
		expect(await host.branch("harbour", "emdash-update")).toBe(theirs);
	});

	it("doesn't create the branch when someone created it after the clone", async () => {
		const checkout = await clone();
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, checkout, indexFile);
		await writeFile(join(checkout.workDir, "new.txt"), "new\n");
		const commit = await commitChanges(git, checkout, {
			before,
			after: await snapshotTree(git, checkout, indexFile),
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		const theirs = await host.commit(
			"harbour",
			"emdash-update",
			{ "b.txt": "b\n" },
			"Start by hand",
		);

		await expect(pushUpdate(git, checkout, commit!)).rejects.toThrow(GitError);
		expect(await host.branch("harbour", "emdash-update")).toBe(theirs);
	});

	it("commits a deleted file, a changed mode and a path with spaces as they are", async () => {
		await host.commit(
			"harbour",
			"main",
			{ "old.txt": "old\n", "run.sh": "#!/bin/sh\n" },
			"Add files",
		);
		const checkout = await clone();
		const indexFile = join(root, "index");
		const before = await snapshotTree(git, checkout, indexFile);
		await rm(join(checkout.workDir, "old.txt"));
		await writeFile(join(checkout.workDir, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
		const { chmod } = await import("node:fs/promises");
		await chmod(join(checkout.workDir, "run.sh"), 0o755);
		await mkdir(join(checkout.workDir, "a dir"));
		await writeFile(join(checkout.workDir, "a dir", "né w.txt"), "new\n");
		await mkdir(join(checkout.workDir, "node_modules", "pkg"), { recursive: true });
		await writeFile(join(checkout.workDir, "node_modules", "pkg", "index.js"), "");

		const commit = await commitChanges(git, checkout, {
			before,
			after: await snapshotTree(git, checkout, indexFile),
			message: "Update EmDash to 1.6.0\n\nEmdash-Fleet: harbour\n",
			indexFile,
		});
		await pushUpdate(git, checkout, commit!);

		expect(commit?.files.toSorted()).toEqual(["a dir/né w.txt", "old.txt", "run.sh"]);
		const tree = await localGit([
			"--git-dir",
			host.directory("harbour"),
			"ls-tree",
			"-r",
			"emdash-update",
		]);
		expect(tree).not.toContain("old.txt");
		expect(tree).not.toContain("node_modules");
		expect(tree).toMatch(/100755 blob \S+\trun\.sh/);
		expect(await host.file("harbour", "emdash-update", "a dir/né w.txt")).toBe("new");
	});
});
