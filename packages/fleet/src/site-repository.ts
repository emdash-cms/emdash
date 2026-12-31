import { join } from "node:path";

import { COMMIT_TRAILER, pushCommit, TREE_TRAILER } from "./checkout.js";
import type { GitRemote, GitRunner } from "./git.js";

/** The branch `provision` pushes a commit to when the site's own branch refuses it. */
export const PROVISION_BRANCH = "emdash-provision";
/** The trailer on a site's first commit: the template it was made from, at one commit. */
export const TEMPLATE_TRAILER = "Emdash-Fleet-Template";

const LEADING_LINE_BREAK_PATTERN = /^\n/;
/** More commits than the tool makes for one site before its setup is complete. */
const OWN_COMMIT_LIMIT = 200;

export interface BranchHead {
	sha: string;
	tree: string;
}

/** A site's repository on disk, with the branch the site's commits go to. */
export interface SiteCheckout {
	workDir: string;
	gitDir: string;
	remote: GitRemote;
	branch: string;
	/** What the branch holds. `undefined`: the repository has no commit yet. */
	head?: BranchHead;
}

function local(checkout: SiteCheckout, env?: Record<string, string>) {
	return { gitDir: checkout.gitDir, workTree: checkout.workDir, env };
}

function trailerValues(trailers: string): string[] {
	return trailers.split("\x1e").map((value) => value.trim());
}

/** Starts a Git repository in a directory that holds a template's files, for a repository without commits. */
export async function startRepository(
	git: GitRunner,
	options: { remote: GitRemote; workDir: string; branch: string },
): Promise<SiteCheckout> {
	await git.run(["init", "--quiet", options.workDir]);
	return {
		workDir: options.workDir,
		gitDir: join(options.workDir, ".git"),
		remote: options.remote,
		branch: options.branch,
	};
}

/**
 * Fetches every branch and tag of a repository into a new directory and
 * checks out `branch`. The checkout has no `head` when the repository has no
 * such branch. Runs before any of the repository's own code does.
 */
export async function cloneRepository(
	git: GitRunner,
	options: { remote: GitRemote; workDir: string; branch: string },
): Promise<SiteCheckout> {
	const checkout = await startRepository(git, options);
	const head = await fetchRefs(git, checkout);
	if (!head) return checkout;
	await git.run(["checkout", "--quiet", "--detach", head.sha], local(checkout));
	checkout.head = head;
	return checkout;
}

/**
 * Fetches every branch and tag of a repository into a Git directory in
 * `storeDir` and puts none of its files on disk. `workDir` exists and stays
 * as it is, and a commit made from it builds on `branch`.
 */
export async function fetchRepository(
	git: GitRunner,
	options: { remote: GitRemote; workDir: string; branch: string; storeDir: string },
): Promise<SiteCheckout> {
	const store = await startRepository(git, { ...options, workDir: options.storeDir });
	const checkout: SiteCheckout = { ...store, workDir: options.workDir };
	const head = await fetchRefs(git, checkout);
	if (head) checkout.head = head;
	return checkout;
}

async function fetchRefs(git: GitRunner, checkout: SiteCheckout): Promise<BranchHead | undefined> {
	await git.run(
		[
			"fetch",
			"--quiet",
			"--no-tags",
			"--",
			checkout.remote.url,
			"+refs/heads/*:refs/remotes/origin/*",
			"+refs/tags/*:refs/tags/*",
		],
		{ gitDir: checkout.gitDir, remote: checkout.remote },
	);
	return readHead(git, checkout, `refs/remotes/origin/${checkout.branch}`);
}

async function readHead(
	git: GitRunner,
	checkout: SiteCheckout,
	ref: string,
): Promise<BranchHead | undefined> {
	const found = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
		...local(checkout),
		allowExitCodes: [1],
	});
	if (found.code !== 0) return undefined;
	const sha = found.stdout.trim();
	return { sha, tree: await git.read(["rev-parse", "--verify", `${sha}^{tree}`], local(checkout)) };
}

/**
 * The branches and tags a repository has right now, read from the server
 * without a local repository. Empty: the repository has no commit anyone
 * could build on.
 */
export async function remoteRefs(git: GitRunner, remote: GitRemote): Promise<string[]> {
	const listed = await git.read(["ls-remote", "--heads", "--tags", "--", remote.url], { remote });
	return listed
		.split("\n")
		.map((line) => line.split("\t")[1] ?? "")
		.filter((name) => name !== "" && !name.endsWith("^{}"));
}

/**
 * The first commit in `revisions` that the tool didn't make for this site: one
 * without the site's trailer, or one whose content changed after the tool
 * made it. Without `revisions` it looks at every branch and tag, and a tag
 * that names something other than a commit counts as someone's too.
 * `undefined`: every commit is the tool's.
 */
export async function foreignCommit(
	git: GitRunner,
	checkout: SiteCheckout,
	key: string,
	revisions?: string[],
): Promise<{ sha: string; subject: string } | undefined> {
	if (!revisions) {
		const refs = await git.read(
			["for-each-ref", "--format=%(objectname)%1f%(objecttype)%1f%(*objecttype)%1f%(refname)"],
			local(checkout),
		);
		for (const line of refs.split("\n")) {
			const [sha = "", type = "", peeled = "", name = ""] = line.split("\x1f");
			if (sha !== "" && (peeled || type) !== "commit") return { sha, subject: name };
		}
	}
	const log = await git.read(
		[
			"log",
			`--max-count=${OWN_COMMIT_LIMIT + 1}`,
			`--format=%H%x1f%T%x1f%s%x1f%(trailers:key=${COMMIT_TRAILER},valueonly=true,separator=%x1e)%x1f%(trailers:key=${TREE_TRAILER},valueonly=true,separator=%x1e)%x00`,
			...(revisions ?? ["--all"]),
			"--",
		],
		local(checkout),
	);
	const records = log.split("\0").filter((record) => record.trim() !== "");
	for (const [index, record] of records.entries()) {
		const [sha = "", tree = "", subject = "", keys = "", trees = ""] = record
			.replace(LEADING_LINE_BREAK_PATTERN, "")
			.split("\x1f");
		if (
			index >= OWN_COMMIT_LIMIT ||
			!trailerValues(keys).includes(key) ||
			!trailerValues(trees).includes(tree)
		) {
			return { sha, subject };
		}
	}
	return undefined;
}

/**
 * The work tree's files as a Git tree, with the files its ignore rules name
 * left out. It starts from nothing, so the tree holds no file that only the
 * branch has, and goes through an index file of its own, so the checkout's
 * index stays as it was.
 */
export async function snapshotFiles(
	git: GitRunner,
	checkout: SiteCheckout,
	indexFile: string,
): Promise<string> {
	const env = { GIT_INDEX_FILE: indexFile };
	await git.run(["read-tree", "--empty"], local(checkout, env));
	await git.run(
		["add", "--all", "--", ".", ":(exclude,glob)**/node_modules/**"],
		local(checkout, env),
	);
	return git.read(["write-tree"], local(checkout, env));
}

/** Adds one file of the work tree to a tree, whatever the ignore rules say. */
export async function withFile(
	git: GitRunner,
	checkout: SiteCheckout,
	indexFile: string,
	tree: string,
	path: string,
): Promise<string> {
	const env = { GIT_INDEX_FILE: indexFile };
	await git.run(["read-tree", tree], local(checkout, env));
	await git.run(["add", "--force", "--", path], local(checkout, env));
	return git.read(["write-tree"], local(checkout, env));
}

export async function treeHas(
	git: GitRunner,
	checkout: SiteCheckout,
	tree: string,
	path: string,
): Promise<boolean> {
	return (await git.read(["ls-tree", "--name-only", tree, "--", path], local(checkout))) !== "";
}

/** Commits a tree on top of the branch's head, with the tool's two trailers. `trailers` come first. */
export async function commitTree(
	git: GitRunner,
	checkout: SiteCheckout,
	commit: { tree: string; key: string; subject: string; body?: string; trailers?: string[] },
): Promise<BranchHead> {
	const message = [
		commit.subject,
		"",
		...(commit.body ? [commit.body, ""] : []),
		...(commit.trailers ?? []),
		`${COMMIT_TRAILER}: ${commit.key}`,
		`${TREE_TRAILER}: ${commit.tree}`,
		"",
	].join("\n");
	const sha = await git.read(
		["commit-tree", commit.tree, ...(checkout.head ? ["-p", checkout.head.sha] : [])],
		{ ...local(checkout), input: message },
	);
	return { sha, tree: commit.tree };
}

/** A branch as the server holds it right now. */
export interface FetchedBranch {
	head: BranchHead;
	/** A repository that holds the branch's commits and nothing of the checkout. */
	repository: SiteCheckout;
}

/**
 * What a branch of the repository holds right now. The commands that talk to
 * the server run in a repository made for them in `into`, a directory that
 * didn't exist until now: the repository's own code may have run in the
 * checkout, and its Git configuration must not see the credentials. The
 * commits are then copied into the checkout, so a commit can build on them.
 */
export async function remoteBranch(
	git: GitRunner,
	checkout: SiteCheckout,
	branch: string,
	into: string,
): Promise<FetchedBranch | undefined> {
	const ref = `refs/heads/${branch}`;
	const { remote } = checkout;
	const listed = await git.read(["ls-remote", "--heads", "--", remote.url, ref], { remote });
	if (listed === "") return undefined;
	const tracking = `refs/remotes/origin/${branch}`;
	await git.run(["init", "--quiet", "--bare", into]);
	await git.run(["fetch", "--quiet", "--no-tags", "--", remote.url, `+${ref}:${tracking}`], {
		gitDir: into,
		remote,
	});
	const repository: SiteCheckout = { workDir: into, gitDir: into, remote, branch };
	const head = await readHead(git, repository, tracking);
	if (!head) return undefined;
	await git.run(["fetch", "--quiet", "--no-tags", "--", into, `+${tracking}:${tracking}`], {
		gitDir: checkout.gitDir,
	});
	return { head, repository };
}

/** Puts the work tree's tracked files back to what `commit` holds. */
export async function restoreFiles(
	git: GitRunner,
	checkout: SiteCheckout,
	commit: BranchHead,
): Promise<void> {
	await git.run(["checkout", "--quiet", commit.sha, "--", "."], local(checkout));
}

/**
 * Pushes a commit to a branch, which moves only while it still is at
 * `expected`, or doesn't exist when `expected` is left out. Never forces a
 * branch that someone else moved.
 */
export function pushBranch(
	git: GitRunner,
	checkout: SiteCheckout,
	push: { sha: string; branch: string; expected?: string },
): Promise<{ hint?: string }> {
	return pushCommit(git, checkout, {
		sha: push.sha,
		ref: `refs/heads/${push.branch}`,
		expected: push.expected,
	});
}
