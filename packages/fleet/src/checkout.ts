import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { FleetUsageError } from "./errors.js";
import { GitError, type GitRemote, type GitRunner } from "./git.js";
import { ProcessStartError } from "./process.js";
import { makeTemporaryDirectory, removeTree } from "./remove-tree.js";

/** The one branch `update` pushes to in a site's repository. */
export const UPDATE_BRANCH = "emdash-update";
/** The trailer on every commit the tool makes, with the site's key as its value. */
export const COMMIT_TRAILER = "Emdash-Fleet";
/**
 * The trailer that holds the tree of the commit as the tool made it. A commit
 * that someone amended keeps the trailers and gets another tree.
 */
export const TREE_TRAILER = "Emdash-Fleet-Tree";

const UPDATE_REF = `refs/heads/${UPDATE_BRANCH}`;
const TRACKING_REF = `refs/remotes/origin/${UPDATE_BRANCH}`;
const SUBJECT_PATTERN = /^Update EmDash to (\S+)$/;
const ZERO_MODE = "000000";
const LEADING_LINE_BREAK_PATTERN = /^\n/;
const REMOTE_HINT_PATTERN = /^remote:.*?(https?:\/\/[^\s<>"']+)/m;

/**
 * Stops before a run starts when Git isn't installed, or when the config
 * names no author and Git can't name an author and a committer:
 * `git commit-tree` would fail in the middle of the run.
 */
export async function requireGit(
	git: GitRunner,
	fleet: { configPath: string; commitAuthor?: unknown },
	commits: string,
): Promise<void> {
	try {
		if (fleet.commitAuthor) {
			await git.read(["--version"]);
			return;
		}
		await git.read(["var", "GIT_AUTHOR_IDENT"]);
		await git.read(["var", "GIT_COMMITTER_IDENT"]);
	} catch (error) {
		if (error instanceof ProcessStartError) {
			throw new FleetUsageError(
				"GIT_MISSING",
				`${error.message} The tool needs Git for ${commits}.`,
			);
		}
		if (fleet.commitAuthor || !(error instanceof GitError)) throw error;
		throw new FleetUsageError(
			"COMMIT_AUTHOR_MISSING",
			`Git has no name and email for ${commits}. Set \`commitAuthor\` in ${fleet.configPath}, or user.name and user.email in Git's configuration.`,
		);
	}
}

export function updateSubject(version: string): string {
	return `Update EmDash to ${version}`;
}

/** The version an update commit or pull request is for, read from its subject or title. */
export function subjectVersion(subject: string): string | undefined {
	return SUBJECT_PATTERN.exec(subject.trim())?.[1];
}

/** The update branch as the repository holds it. */
export interface UpdateBranch {
	sha: string;
	tree: string;
	/**
	 * Every commit on it that the base doesn't have is one the tool made for
	 * this site, and nobody changed its content since.
	 */
	toolOnly: boolean;
	/** The branch starts at the base's newest commit. */
	onBase: boolean;
	/** The version of the newest update commit of the tool on it. */
	version?: string;
}

export interface Checkout {
	workDir: string;
	gitDir: string;
	remote: GitRemote;
	/** The branch the update targets. */
	base: string;
	baseSha: string;
	updateBranch?: UpdateBranch;
}

function local(checkout: Checkout, env?: Record<string, string>) {
	return { gitDir: checkout.gitDir, workTree: checkout.workDir, env };
}

function trailerValues(trailers: string): string[] {
	return trailers.split("\x1e").map((value) => value.trim());
}

async function readUpdateBranch(
	git: GitRunner,
	checkout: Checkout,
	key: string,
): Promise<UpdateBranch | undefined> {
	const listed = await git.read(["ls-remote", "--heads", "--", checkout.remote.url, UPDATE_REF], {
		gitDir: checkout.gitDir,
		remote: checkout.remote,
	});
	if (listed === "") return undefined;

	await git.run(
		["fetch", "--quiet", "--no-tags", "--", checkout.remote.url, `+${UPDATE_REF}:${TRACKING_REF}`],
		{ gitDir: checkout.gitDir, remote: checkout.remote },
	);
	const sha = await git.read(["rev-parse", "--verify", TRACKING_REF], local(checkout));
	const tree = await git.read(["rev-parse", "--verify", `${TRACKING_REF}^{tree}`], local(checkout));
	const log = await git.read(
		[
			"log",
			`--format=%T%x1f%s%x1f%(trailers:key=${COMMIT_TRAILER},valueonly=true,separator=%x1e)%x1f%(trailers:key=${TREE_TRAILER},valueonly=true,separator=%x1e)%x00`,
			`${checkout.baseSha}..${sha}`,
		],
		local(checkout),
	);
	const commits = log
		.split("\0")
		.map((record) => record.replace(LEADING_LINE_BREAK_PATTERN, ""))
		.filter((record) => record !== "")
		.map((record) => {
			const [commitTree = "", subject = "", keys = "", trees = ""] = record.split("\x1f");
			const keyed = trailerValues(keys).includes(key);
			return { subject, keyed, ours: keyed && trailerValues(trees).includes(commitTree) };
		});
	const ancestor = await git.run(["merge-base", "--is-ancestor", checkout.baseSha, sha], {
		...local(checkout),
		allowExitCodes: [1],
	});
	const version = commits
		.filter((commit) => commit.keyed)
		.map((commit) => subjectVersion(commit.subject))
		.find((found) => found !== undefined);
	return {
		sha,
		tree,
		toolOnly: commits.every((commit) => commit.ours),
		onBase: ancestor.code === 0,
		...(version ? { version } : {}),
	};
}

/**
 * Clones one branch of a repository into `workDir` and reads the update
 * branch as the repository holds it. Runs before any of the repository's own
 * code does.
 */
export async function cloneForUpdate(
	git: GitRunner,
	options: { remote: GitRemote; base: string; workDir: string; key: string },
): Promise<Checkout> {
	await git.run(
		[
			"clone",
			"--quiet",
			"--no-tags",
			"--single-branch",
			"--branch",
			options.base,
			"--",
			options.remote.url,
			options.workDir,
		],
		{ remote: options.remote },
	);
	const checkout: Checkout = {
		workDir: options.workDir,
		gitDir: join(options.workDir, ".git"),
		remote: options.remote,
		base: options.base,
		baseSha: "",
	};
	// `git clone --branch` takes a tag of that name when no branch has it.
	const head = await git.run(["symbolic-ref", "--quiet", "HEAD"], {
		...local(checkout),
		allowExitCodes: [1],
	});
	if (head.stdout.trim() !== `refs/heads/${options.base}`) {
		throw new Error(
			`the repository has no branch ${options.base}, only a tag of that name. Name a branch in the entry's \`ref\``,
		);
	}
	checkout.baseSha = await git.read(["rev-parse", "--verify", "HEAD"], local(checkout));
	const updateBranch = await readUpdateBranch(git, checkout, options.key);
	if (updateBranch) checkout.updateBranch = updateBranch;
	return checkout;
}

/** The symbolic links in the commit the checkout started from, as paths in the repository. */
export async function trackedLinks(git: GitRunner, checkout: Checkout): Promise<string[]> {
	const tree = await git.run(["ls-tree", "-r", "-z", checkout.baseSha], local(checkout));
	return tree.stdout
		.split("\0")
		.filter((entry) => entry.startsWith("120000 "))
		.map((entry) => entry.slice(entry.indexOf("\t") + 1));
}

/**
 * The work tree's files as a Git tree. Ignored files are left out, except those
 * named in `always`. It goes through an index file of its own, so the checkout's
 * index stays as it was.
 */
export async function snapshotTree(
	git: GitRunner,
	checkout: Checkout,
	indexFile: string,
	always: string[] = [],
): Promise<string> {
	const env = { GIT_INDEX_FILE: indexFile };
	await git.run(["read-tree", checkout.baseSha], local(checkout, env));
	await git.run(
		["add", "--all", "--", ".", ":(exclude,glob)**/node_modules/**"],
		local(checkout, env),
	);
	if (always.length > 0) {
		await git.run(["add", "--force", "--", ...always], local(checkout, env));
	}
	return git.read(["write-tree"], local(checkout, env));
}

export interface UpdateCommit {
	sha: string;
	tree: string;
	/** The paths the commit changes, in the repository. */
	files: string[];
}

/**
 * Commits what changed between two snapshots onto the base, and nothing
 * else: a file the install touched before the first snapshot stays out.
 * Returns `undefined` when the snapshots are equal.
 */
export async function commitChanges(
	git: GitRunner,
	checkout: Checkout,
	options: { before: string; after: string; message: string; indexFile: string },
): Promise<UpdateCommit | undefined> {
	const raw = await git.read(
		["diff-tree", "-r", "--no-renames", "-z", options.before, options.after],
		local(checkout),
	);
	if (raw === "") return undefined;

	const fields = raw.split("\0").filter((field) => field !== "");
	const files: string[] = [];
	let indexInfo = "";
	for (let position = 0; position + 1 < fields.length; position += 2) {
		const [, mode = "", , sha = ""] = fields[position]!.slice(1).split(" ");
		const path = fields[position + 1]!;
		if (path.includes("\uFFFD")) {
			throw new Error("a changed file has a name that isn't UTF-8, which the tool can't commit");
		}
		files.push(path);
		indexInfo += `${mode === ZERO_MODE ? "0" : mode} ${sha}\t${path}\0`;
	}

	const env = { GIT_INDEX_FILE: options.indexFile };
	await git.run(["read-tree", checkout.baseSha], local(checkout, env));
	await git.run(["update-index", "-z", "--index-info"], {
		...local(checkout, env),
		input: indexInfo,
	});
	const tree = await git.read(["write-tree"], local(checkout, env));
	const sha = await git.read(["commit-tree", tree, "-p", checkout.baseSha], {
		...local(checkout),
		input: `${options.message.trimEnd()}\n${TREE_TRAILER}: ${tree}\n`,
	});
	return { sha, tree, files };
}

/** Whether the repository's update branch already is this commit's content on the current base. */
export function alreadyPushed(checkout: Checkout, commit: UpdateCommit): boolean {
	const branch = checkout.updateBranch;
	return branch !== undefined && branch.toolOnly && branch.onBase && branch.tree === commit.tree;
}

/**
 * Pushes a commit to a branch from a repository that is created for this one
 * push, in a directory that didn't exist until now. It reads the objects of
 * `from` and none of its configuration: the repository's own code may have run
 * in that checkout by now. The push moves the branch only while it still is
 * at `expected`, or doesn't exist when `expected` is left out.
 */
export async function pushCommit(
	git: GitRunner,
	from: { gitDir: string; remote: GitRemote },
	push: { sha: string; ref: string; expected?: string },
): Promise<{ hint?: string }> {
	const ownDir = makeTemporaryDirectory("publish");
	try {
		const publishDir = join(ownDir, "publish.git");
		await git.run(["init", "--quiet", "--bare", publishDir]);
		await writeFile(
			join(publishDir, "objects", "info", "alternates"),
			`${join(from.gitDir, "objects")}\n`,
		);
		const output = await git.run(
			[
				"push",
				"--porcelain",
				`--force-with-lease=${push.ref}:${push.expected ?? ""}`,
				"--",
				from.remote.url,
				`${push.sha}:${push.ref}`,
			],
			{ gitDir: publishDir, remote: from.remote },
		);
		const hint = REMOTE_HINT_PATTERN.exec(output.stderr)?.[1];
		return hint ? { hint } : {};
	} finally {
		await removeTree(ownDir);
	}
}

/** Pushes a commit to the update branch, replacing it only while it still is what the clone found. */
export function pushUpdate(
	git: GitRunner,
	checkout: Checkout,
	commit: UpdateCommit,
): Promise<{ hint?: string }> {
	return pushCommit(git, checkout, {
		sha: commit.sha,
		ref: UPDATE_REF,
		expected: checkout.updateBranch?.sha,
	});
}
