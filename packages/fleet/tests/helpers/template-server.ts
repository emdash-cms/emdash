import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { LocalGitHost, localGit } from "../../src/conformance/local-repository-host.js";

const TARBALL_PATTERN = /^\/repos\/([^/]+\/[^/]+)\/tarball\/([0-9a-f]{40})$/;

export interface TemplateServer {
	/** The Git host the template repositories are on, to commit to them and tag them. */
	git: LocalGitHost;
	/**
	 * What a process needs in its environment so that giget reaches this server,
	 * and Git the server's repositories, where they would reach GitHub.
	 */
	env: Record<string, string>;
	/** The path of every request, in order. */
	paths: string[];
	/** The commit a branch or tag of a template repository names. */
	commit(repository: string, ref: string): Promise<string>;
	tag(repository: string, name: string): Promise<void>;
	close(): Promise<void>;
}

/**
 * Stands in for github.com as giget and Git use it for a template: the tarball
 * of one commit as GitHub's API serves it, and the repositories themselves for
 * `git ls-remote`. They are bare Git repositories in `root`, and Git reads
 * them from disk: the tool gives Git plain HTTP only for a remote that is an
 * `http` address, and a template's address is an `https` one.
 */
export async function serveTemplates(
	root: string,
	options: { token?: string } = {},
): Promise<TemplateServer> {
	// GitHub's API answers a private repository's tarball only with its token, and with 404 without.
	const bearer = options.token ? `Bearer ${options.token}` : undefined;
	const git = new LocalGitHost(root);
	const repositories = join(root, "repositories");
	const paths: string[] = [];

	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		paths.push(url.pathname);
		const tarball = TARBALL_PATTERN.exec(url.pathname);
		if (tarball && bearer && request.headers.authorization !== bearer) {
			response.writeHead(404);
			response.end();
			return;
		}
		if (tarball) {
			const [, repository = "", sha = ""] = tarball;
			const archive = spawn("git", [
				"--git-dir",
				git.directory(repository),
				"archive",
				"--format=tar.gz",
				`--prefix=${repository.replace("/", "-")}-${sha.slice(0, 7)}/`,
				sha,
			]);
			response.writeHead(200, { "Content-Type": "application/x-gzip" });
			archive.stdout.pipe(response);
			return;
		}
		response.writeHead(404);
		response.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address is an AddressInfo
	const { port } = server.address() as AddressInfo;
	const origin = `http://127.0.0.1:${port}`;
	const gitConfig = join(root, "gitconfig");
	await mkdir(root, { recursive: true });
	await writeFile(
		gitConfig,
		`[url "${pathToFileURL(repositories).href}/"]\n\tinsteadOf = https://github.com/\n`,
	);

	return {
		git,
		env: {
			GIGET_GITHUB_URL: origin,
			GIT_CONFIG_GLOBAL: gitConfig,
			XDG_CACHE_HOME: join(root, "cache"),
		},
		paths,
		commit: (repository, ref) =>
			localGit(["--git-dir", git.directory(repository), "rev-parse", `${ref}^{commit}`]),
		async tag(repository, name) {
			await localGit(["--git-dir", git.directory(repository), "tag", name, "refs/heads/main"]);
		},
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
