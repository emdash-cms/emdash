import { lstat, mkdir, readFile, readlink, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { getCredentials } from "emdash/internal/cli/credentials";

import {
	alreadyPushed,
	cloneForUpdate,
	COMMIT_TRAILER,
	commitChanges,
	pushUpdate,
	requireGit,
	snapshotTree,
	subjectVersion,
	trackedLinks,
	UPDATE_BRANCH,
	updateSubject,
	type Checkout,
	type UpdateCommit,
} from "./checkout.js";
import {
	credentialSecrets,
	credentialVariables,
	passedVariables,
	repositoryCodeEnvironment,
	requireCredentialsStayOut,
} from "./child-env.js";
import {
	BRANCH_NAME_PATTERN,
	SSH_SCHEME_ALIASES,
	type FleetSite,
	type LoadedFleet,
	type SiteLayout,
} from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { createGitRunner, type GitRunner } from "./git.js";
import { InstallPlanError, planInstall, type InstallPlan } from "./package-manager.js";
import { isPipelineFile } from "./pipeline-files.js";
import { outputTail, runProcess, shortLines } from "./process.js";
import { siteSpec, type SiteSpec } from "./provider.js";
import { createRedactor, errorMessage, passedSecrets, type Redactor } from "./redact.js";
import { makeTemporaryDirectory, ownTemporaryVariables, removeTree } from "./remove-tree.js";
import {
	cloneAddressFits,
	RepositoryHostError,
	requireRepositoryHosts,
	type PullRequestState,
	type RepositoryHost,
} from "./repository-host.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import { selectSites, type SiteSelection } from "./selection.js";
import { HEALTH_PATH, healthSchema, send } from "./site-http.js";
import { siteTokenSource } from "./site-token.js";
import { HEADERS_WITHHELD, platformReader, type PlatformReader } from "./status-platform.js";
import { withoutControlCharacters } from "./terminal.js";
import {
	cliUpgrader,
	DIST_TAG_PATTERN,
	installedEmdashVersion,
	RELEASE_PATTERN,
	UNFROZEN_LOCKFILE,
	type PackageChange,
	type UpgradePlan,
	type Upgrader,
} from "./upgrade.js";
import { orderSites, runWaves } from "./waves.js";
import { fetchThroughZone, withZoneFallback } from "./zone-dns.js";

const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 30_000;
const HEALTH_TIMEOUT_MS = 10_000;
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;
const GIT_SUFFIX_PATTERN = /\.git$/;
const WORK_ORDER = ".emdash/UPGRADE.md";
const SKILLS_LOCK = "skills-lock.json";
const MAX_LISTED_FILES = 20;
const BACKTICKS_PATTERN = /`+/g;
const TABLE_BREAK_PATTERN = /[|\r\n]/g;
// GitHub reads the names of an owner and a repository without regard to case,
// and serves one repository under the same name over HTTPS and SSH.
const CASELESS_HOSTS = new Set(["github.com"]);
const SSH_ALIASES = new Set<string>(SSH_SCHEME_ALIASES);
// `user@host:path`, which Git reads as SSH. A slash before the colon makes it
// a path, and so does a single letter, which is a drive on Windows.
const SCP_ADDRESS_PATTERN = /^(?:[^/:@]+@)?([^/:@]{2,}):(?!\/\/)(.+)$/;
const MANIFESTS = new Set(["package.json", "pnpm-workspace.yaml"]);
const LOCKFILES = new Set([
	"pnpm-lock.yaml",
	"package-lock.json",
	"npm-shrinkwrap.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
]);

export interface UpdateDependencies {
	/** Sends the requests to the sites themselves. Default: the global `fetch`. */
	fetch?: typeof globalThis.fetch;
	/**
	 * Reaches a site whose hostname this machine's resolver doesn't know yet.
	 * Default: asks the nameservers of the hostname's zone for its address.
	 */
	fetchThroughZone?: (hostname: string) => Promise<typeof globalThis.fetch | undefined>;
	/** Reads and applies each repository's update. Default: the `upgrade-emdash` this package depends on. */
	upgrader?: Upgrader;
	sleep?: (milliseconds: number) => Promise<void>;
	now?: () => number;
}

export interface UpdateOptions {
	select?: SiteSelection;
	/** The variables that credentials are read from. Default: `process.env`. */
	env?: FleetEnv;
	/** How many sites are worked on at the same time. Default: 1. */
	waveSize?: number;
	/** Site keys that run first, in this order. */
	order?: readonly string[];
	/** How long each site may take to report the new version. Default: 60 minutes. */
	timeoutMs?: number;
	/** How long to wait between two looks at a site. Default: 30 seconds. */
	pollIntervalMs?: number;
	/** Open the pull requests, look at each site once, and don't wait. */
	noWait?: boolean;
	/** Refuse every site whose plan installs another `emdash` version. */
	release?: string;
	/** The npm dist-tag `upgrade-emdash` installs. Default: `latest`. */
	to?: string;
	/** Open an update pull request again that was closed without merging. */
	reopen?: boolean;
	/** Variables that installs and `upgrade-emdash` get besides the standard ones, such as a private registry's token. */
	passEnv?: readonly string[];
	onStep?: (key: string, step: SiteStep) => void;
	dependencies?: UpdateDependencies;
}

export interface UpdatedSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** The wave the site ran in, counted from 1. Left out for a site that no wave reached. */
	wave?: number;
	/** The site's update pull request, as last read. */
	pullRequest?: PullRequestState;
}

export interface UpdateResult extends CommandResult<UpdatedSite> {
	/** The `emdash` version the run updates to, once a plan or `--release` has named it. */
	release?: string;
	/** How many waves started. */
	waves: number;
	/** The wave after which no further one started, when it left sites out. */
	stoppedAfter?: number;
}

class StepFailure extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** The site stops here without having failed. */
class SiteSkipped extends Error {}

interface Run {
	fleet: LoadedFleet;
	options: UpdateOptions;
	env: FleetEnv;
	redact: Redactor;
	/** Reads a site's marker. Left out without a provider or its credential. */
	platform: PlatformReader | undefined;
	git: GitRunner;
	upgrader: Upgrader;
	fetch: typeof globalThis.fetch | undefined;
	fetchThroughZone: UpdateDependencies["fetchThroughZone"];
	sleep: (milliseconds: number) => Promise<void>;
	now: () => number;
	/** The directory every checkout of this run is in. */
	root: string;
	/** What an install and `upgrade-emdash` get to see. */
	codeEnv: Record<string, string>;
	/** The `emdash` version of the run, and what named it. */
	release?: { version: string; from: string };
}

/** What the wait knows about a site's update. */
interface Target {
	version: string;
	/** The site's health can show the update: the plan changes `emdash` itself. */
	visibleInHealth: boolean;
	/** `release`: the repository already is on the release, and nothing was pushed. */
	kind: "update" | "release";
	pullRequest?: PullRequestState | null;
	/** The version a branch that the run left as it is updates to, when it isn't `version`. */
	keptVersion?: string;
}

interface Verdict {
	state: "done" | "declined" | "pending";
	detail: string;
	/** What a site that is still pending at the timeout counts as. */
	atTimeout?: { status: "failed"; code: string } | { status: "waiting" };
	/** Waiting longer can't change the verdict. */
	settled?: boolean;
}

function minutes(milliseconds: number): string {
	const value = Math.round(milliseconds / 60_000);
	return value === 1 ? "1 minute" : `${value} minutes`;
}

function shortSha(sha: string): string {
	return sha.slice(0, 8);
}

function commitMessage(key: string, plan: UpgradePlan): string {
	const changes = plan.changes.map((change) => `${change.name} ${change.from} -> ${change.to}`);
	return `${updateSubject(plan.version)}\n\n${changes.join("\n")}\n\n${COMMIT_TRAILER}: ${key}\n`;
}

/** A file name or package name as inline code, whatever characters it holds. */
function inlineCode(text: string): string {
	const plain = withoutControlCharacters(text);
	const longest = Math.max(
		0,
		...Array.from(plain.matchAll(BACKTICKS_PATTERN), ([run]) => run.length),
	);
	if (longest === 0) return `\`${plain}\``;
	const fence = "`".repeat(longest + 1);
	return `${fence} ${plain} ${fence}`;
}

function cell(text: string): string {
	return withoutControlCharacters(text).replace(TABLE_BREAK_PATTERN, " ");
}

/** The skill files as their directories with a count each, and the skills' lockfile by name. */
function countedSkillDirectories(files: readonly string[], projectRoot: string): string {
	const groups = new Map<string, number>();
	for (const file of files) {
		const parts = file.slice(projectRoot.length).split("/");
		const group = parts.length > 2 ? `${projectRoot}${parts[0]}/${parts[1]}/` : file;
		groups.set(group, (groups.get(group) ?? 0) + 1);
	}
	return Array.from(groups, ([group, count]) =>
		group.endsWith("/") ? `${inlineCode(group)} (${count})` : inlineCode(group),
	).join(", ");
}

/**
 * A file of the agent skills that `upgrade-emdash` refreshes: one below
 * `skills/` in a dot directory of the project, or the skills' lockfile.
 * `projectRoot` is the project's path in the repository, with its slash.
 */
function isSkillFile(file: string, projectRoot: string): boolean {
	if (!file.startsWith(projectRoot)) return false;
	const parts = file.slice(projectRoot.length).split("/");
	if (parts.length === 1) return parts[0] === SKILLS_LOCK;
	return parts.length > 2 && parts[0]!.startsWith(".") && parts[1] === "skills";
}

/** The text of an update pull request. */
export function pullRequestText(input: {
	key: string;
	version: string;
	changes: readonly PackageChange[];
	/** The paths the update commit changes. */
	files: readonly string[];
	/** The project's path in the repository, with its slash, or nothing for the repository's root. */
	projectRoot: string;
	/** The path of the project's work order in the repository. */
	workOrder: string;
	/** The work order's web address, where the Git host has one. */
	workOrderUrl?: string;
}): { title: string; body: string } {
	const { projectRoot } = input;
	const pipeline = input.files.filter((file) => isPipelineFile(file));
	const ordinary = input.files.filter((file) => !isPipelineFile(file));
	const workOrders = ordinary.filter((file) => file === input.workOrder);
	// A lockfile elsewhere is none an install of this project writes.
	const lockfiles = ordinary.filter(
		(file) =>
			LOCKFILES.has(basename(file)) &&
			projectRoot.startsWith(file.slice(0, -basename(file).length)),
	);
	const manifests = ordinary.filter((file) => MANIFESTS.has(basename(file)));
	const rest = ordinary.filter(
		(file) => !workOrders.includes(file) && !lockfiles.includes(file) && !manifests.includes(file),
	);
	const skills = rest.filter((file) => isSkillFile(file, projectRoot));
	const others = rest.filter((file) => !isSkillFile(file, projectRoot));
	const generated = workOrders.length + lockfiles.length + skills.length;
	const workOrderLink = input.workOrderUrl
		? `[${inlineCode(input.workOrder)}](${input.workOrderUrl})`
		: inlineCode(input.workOrder);

	const lines = [
		`\`emdash-fleet update\` opened this pull request for the site ${inlineCode(input.key)}. It updates the site's EmDash packages to the ${cell(input.version)} release.`,
		"",
		"## Packages",
		"",
		"| Package | From | To |",
		"| --- | --- | --- |",
		...input.changes.map(
			(change) =>
				`| ${inlineCode(cell(change.name))} | ${cell(change.from)} | ${cell(change.to)} |`,
		),
		"",
		"## Work order",
		"",
		`${workOrderLink} is the work order for this update. It holds the release notes between the two versions and the steps the project still needs, such as code changes and database migrations. A person or a coding agent works through it and pushes the result to this branch, \`${UPDATE_BRANCH}\`. Once the branch holds a commit that isn't from \`emdash-fleet\`, \`emdash-fleet\` leaves the branch as it is.`,
		"",
		"## Changed files",
		"",
		...(pipeline.length > 0
			? [
					`${pipeline.length} of the changed files ${pipeline.length === 1 ? "is a pipeline file" : "are pipeline files"}, which the Git host or a CI service runs. Review ${pipeline.length === 1 ? "it" : "them"} first:`,
					"",
					...pipeline.map((file) => `- ${inlineCode(file)}`),
					"",
				]
			: []),
		`${generated} of the ${input.files.length} changed files are ones an update writes:`,
		"",
		...workOrders.map((file) => `- ${inlineCode(file)}, the work order`),
		...lockfiles.map((file) => `- ${inlineCode(file)}, the lockfile`),
		...(skills.length > 0
			? [
					`- ${skills.length === 1 ? "1 file" : `${skills.length} files`} below agent skill directories, where \`upgrade-emdash\` refreshes the EmDash skills: ${countedSkillDirectories(skills, projectRoot)}`,
				]
			: []),
		"",
		...(manifests.length > 0
			? [
					`Also changed: ${manifests.map((file) => inlineCode(file)).join(", ")}. An update sets package versions in ${manifests.length === 1 ? "such a file; any other change in it" : "such files; any other change in them"} needs a review.`,
					"",
				]
			: []),
		...(others.length > 0
			? [
					`${others.length === 1 ? "1 more file" : `${others.length} more files`} changed while the update and the project's install scripts ran. Review ${others.length === 1 ? "it" : "them"} like any other change:`,
					"",
					...others.slice(0, MAX_LISTED_FILES).map((file) => `- ${inlineCode(file)}`),
					...(others.length > MAX_LISTED_FILES
						? [
								`- and ${others.length - MAX_LISTED_FILES} more`,
								"",
								"The list is cut: read the whole diff.",
							]
						: []),
					"",
				]
			: []),
		"Merging this pull request starts the site's own pipeline, which builds, migrates and deploys it.",
	];
	return { title: updateSubject(input.version), body: `${lines.join("\n")}\n` };
}

function describeChecks(pullRequest: PullRequestState): string {
	switch (pullRequest.checks) {
		case "failing":
			return "its checks are failing";
		case "pending":
			return "it waits for its checks and for review";
		default:
			return "it waits for review";
	}
}

function judge(
	target: Target,
	reported: string | undefined,
	unreachable: string | undefined,
): Verdict {
	const running = reported
		? `the site reports emdash ${reported}`
		: `the site doesn't answer${unreachable ? ` (${unreachable})` : ""}`;
	const pullRequest = target.pullRequest;

	if (target.visibleInHealth && reported === target.version) {
		return { state: "done", detail: `the site reports emdash ${reported}` };
	}
	if (pullRequest?.state === "merged" && !target.visibleInHealth && !target.keptVersion) {
		return {
			state: "done",
			detail: `${pullRequest.url} is merged. The site's health can't show this update, because it doesn't change \`emdash\` itself`,
		};
	}
	if (target.kind === "release") {
		return {
			state: "pending",
			detail: `the repository is on ${target.version} and not deployed yet: ${running}. If it stays that way, look at the run of the repository's pipeline`,
			atTimeout: { status: "failed", code: "NOT_DEPLOYED" },
		};
	}
	if (!pullRequest) {
		return {
			state: "pending",
			detail: `${UPDATE_BRANCH} waits to be merged and deployed: ${running}`,
			atTimeout: { status: "waiting" },
		};
	}
	if (pullRequest.state === "closed") {
		return {
			state: "declined",
			detail: `${pullRequest.url} was closed without merging`,
		};
	}
	if (
		pullRequest.state === "merged" &&
		target.keptVersion &&
		(reported === target.keptVersion || !target.visibleInHealth)
	) {
		return {
			state: "pending",
			detail: target.visibleInHealth
				? `${pullRequest.url} is merged, and the site reports emdash ${reported}, the version that pull request updates to. Run update again for ${target.version}`
				: `${pullRequest.url} is merged. It updates to ${target.keptVersion}. Run update again for ${target.version}`,
			atTimeout: { status: "waiting" },
			settled: true,
		};
	}
	if (pullRequest.state === "merged") {
		return {
			state: "pending",
			detail: `${pullRequest.url} is merged and not deployed yet: ${running}. If it stays that way, look at the run of the repository's pipeline`,
			atTimeout: { status: "failed", code: "NOT_DEPLOYED" },
		};
	}
	return {
		state: "pending",
		detail: `${pullRequest.url}: ${describeChecks(pullRequest)}`,
		atTimeout:
			pullRequest.checks === "failing"
				? { status: "failed", code: "CHECKS_FAILING" }
				: { status: "waiting" },
	};
}

interface HealthFailure {
	failure: string;
	/** A stored header can't be sent, so nothing was. `failure` is then a whole sentence. */
	unsendable?: true;
}

/**
 * Asks the site for its version, unless its database says that it was
 * removed. A site whose database wasn't read may be a removed one, whose
 * hostname can be someone else's, so it is asked without the headers stored
 * for it.
 */
async function readHealth(
	run: Run,
	site: FleetSite,
	fetch: typeof globalThis.fetch,
): Promise<{ version: string; deploymentId?: string } | HealthFailure | { removedAt: string }> {
	const credential = siteTokenSource(site, run.env);
	const removal = await run.platform?.removal(site);
	const unread = removal !== undefined && "unread" in removal;
	if (removal && !("unread" in removal) && removal.removedAt) {
		return { removedAt: removal.removedAt };
	}
	if (credential.problem && !unread) return { failure: credential.problem, unsendable: true };
	const answer = await send(
		new URL(HEALTH_PATH, new URL(site.url).origin),
		{ headers: unread ? {} : credential.headers },
		HEALTH_TIMEOUT_MS,
		fetch,
	);
	const stored = credential.problem !== undefined || Object.keys(credential.headers).length > 0;
	const withheld = unread && stored ? HEADERS_WITHHELD : "";
	if ("failure" in answer) return { failure: `${answer.failure}${withheld}` };
	const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
	if (!health?.success) {
		return { failure: `HTTP ${answer.status}, not as an EmDash site${withheld}` };
	}
	// A site can echo a header it was sent.
	const { version, deploymentId } = health.data.data;
	return {
		version: run.redact(version),
		...(deploymentId ? { deploymentId: run.redact(deploymentId) } : {}),
	};
}

function claimRelease(run: Run, key: string, version: string): void {
	if (!run.release) {
		run.release = { version, from: `the plan of "${key}"` };
		return;
	}
	if (run.release.version !== version) {
		throw new StepFailure(
			"VERSION_MISMATCH",
			`the plan installs emdash ${version}, and this run updates to ${run.release.version}, which ${run.release.from} named`,
		);
	}
}

async function install(run: Run, plan: InstallPlan): Promise<void> {
	const output = await runProcess(plan.command.command, plan.command.args, {
		cwd: plan.installRoot,
		env: run.codeEnv,
		timeoutMs: INSTALL_TIMEOUT_MS,
	});
	if (output.code !== 0) {
		const command = [plan.command.command, ...plan.command.args].join(" ");
		throw new StepFailure(
			"INSTALL_FAILED",
			output.timedOut
				? `\`${command}\` took longer than ${minutes(INSTALL_TIMEOUT_MS)}`
				: `\`${command}\` failed: ${outputTail(output, run.redact) || `exit code ${output.code}`}`,
		);
	}
}

async function isSymbolicLink(path: string): Promise<boolean> {
	const entry = await lstat(path).catch(() => undefined);
	return entry?.isSymbolicLink() ?? false;
}

/** Whether nothing is at the path, or something other than a symbolic link. */
async function hasNoLink(path: string): Promise<boolean> {
	try {
		return !(await lstat(path)).isSymbolicLink();
	} catch (error) {
		return (
			error instanceof Error &&
			"code" in error &&
			(error.code === "ENOENT" || error.code === "ENOTDIR")
		);
	}
}

/** How many links on one path the check follows, as Linux does. */
const MAX_LINKS = 40;

/**
 * Where a path leads once every link on the way is followed, also when nothing
 * is at its end. `undefined` when it leads through too many links, such as a
 * loop, or through a name that isn't UTF-8 and is read as another one.
 */
async function leadsTo(
	path: string,
	followed: { links: number } = { links: 0 },
): Promise<string | undefined> {
	const real = await realpath(path).catch(() => undefined);
	if (real !== undefined) return real.includes("\uFFFD") ? undefined : real;
	const text = await readlink(path).catch(() => undefined);
	if (text !== undefined) {
		if (followed.links === MAX_LINKS || text.includes("\uFFFD")) return undefined;
		followed.links++;
		return await leadsTo(isAbsolute(text) ? text : `${dirname(path)}${sep}${text}`, followed);
	}
	const parent = await leadsTo(dirname(path), followed);
	if (parent === undefined) return undefined;
	// Without a trailing slash, or a `..` behind a missing directory, the path can turn out to be a link.
	const plain = join(parent, basename(path));
	return plain === path ? plain : await leadsTo(plain, followed);
}

/** Where a path leads in the checkout, as Git writes it. `undefined` when that's outside or in its `.git`. */
async function placeInCheckout(workDir: string, path: string): Promise<string | undefined> {
	const target = await leadsTo(path);
	if (target === undefined) return undefined;
	const place = relative(workDir, target);
	const parts = place.split(sep);
	if (parts[0] === ".." || isAbsolute(place) || parts[0]!.toLowerCase() === ".git") {
		return undefined;
	}
	return parts.join("/");
}

/**
 * The install, `upgrade-emdash` and the tool write into the checkout. A link
 * that the repository holds would lead such a write to a file of the
 * operator's, or into the checkout's `.git`. A link that can't be read is
 * refused as well: Git allows any bytes in its name and target, and bytes that
 * aren't UTF-8 are read as U+FFFD, so the check would look at another path.
 */
async function requireLinksInside(run: Run, checkout: Checkout, workDir: string): Promise<void> {
	for (const link of await trackedLinks(run.git, checkout)) {
		const file = join(workDir, link);
		// oxlint-disable-next-line no-await-in-loop -- a repository holds few links
		const text = await readlink(file).catch(() => undefined);
		// The install can have removed the link, or put a file or a directory in its place.
		// oxlint-disable-next-line no-await-in-loop -- a repository holds few links
		if (text === undefined && !link.includes("\uFFFD") && (await hasNoLink(file))) continue;
		if (text === undefined || `${link}${text}`.includes("\uFFFD")) {
			throw new StepFailure(
				"REPOSITORY_INVALID",
				`\`${link}\` in the repository is a symbolic link whose target can't be read, or whose name or target isn't valid UTF-8, so it can't be checked where it leads. Remove the link from the repository, or create it again with a name and a target in UTF-8`,
			);
		}
		const target = isAbsolute(text) ? text : `${dirname(file)}${sep}${text}`;
		// oxlint-disable-next-line no-await-in-loop -- a repository holds few links
		if ((await placeInCheckout(workDir, target)) === undefined) {
			throw new StepFailure(
				"REPOSITORY_INVALID",
				`\`${link}\` in the repository is a symbolic link that leads outside the checkout or into its \`.git\`, or through a link that can't be followed, so a file written through it could land in another place. Remove the link from the repository, or point it at a place inside`,
			);
		}
	}
}

/** `upgrade-emdash` writes the checkout's own path into the work order, which differs on every run. */
async function settleWorkOrder(projectDir: string, projectPath: string): Promise<void> {
	const file = join(projectDir, ...WORK_ORDER.split("/"));
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch {
		return;
	}
	const settled = text.replaceAll(projectDir, projectPath);
	if (settled !== text) await writeFile(file, settled);
}

async function updateSite(
	run: Run,
	site: FleetSite,
	host: RepositoryHost,
	wave: number,
): Promise<UpdatedSite> {
	const { options, redact } = run;
	const spec: SiteSpec = siteSpec(run.fleet, site);
	const steps: SiteStep[] = [];
	const result: UpdatedSite = {
		key: site.key,
		status: "done",
		steps,
		url: site.url,
		layout: site.layout,
		wave,
	};
	/** A list is shortened entry by entry, so a long one stays complete. */
	const record = (name: string, status: SiteStatus, detail: string | string[]) => {
		const shown = [detail].flat().map((entry) => shortLines(redact(entry)));
		const step: SiteStep = { name, status, detail: shown.join(", ") };
		steps.push(step);
		options.onStep?.(site.key, step);
	};

	const siteDir = join(run.root, site.key);
	const reach = withZoneFallback(
		run.fetch ?? globalThis.fetch,
		run.fetchThroughZone ?? fetchThroughZone,
	);
	let current = "marker";
	try {
		const removal = await run.platform?.removal(site);
		if (removal && "unread" in removal) {
			record(
				"marker",
				"skipped",
				`the site is asked without the headers stored for it: ${removal.unread}`,
			);
		} else if (removal?.removedAt) {
			record("marker", "skipped", `removed on ${removal.removedAt}`);
			throw new SiteSkipped();
		}

		current = "health";
		const health = await readHealth(run, site, reach.fetch);
		if ("removedAt" in health) {
			record("marker", "skipped", `removed on ${health.removedAt}`);
			throw new SiteSkipped();
		}
		if ("failure" in health) {
			throw health.unsendable
				? new StepFailure("CREDENTIAL_UNSENDABLE", health.failure)
				: new StepFailure("SITE_UNREACHABLE", `${site.url} didn't answer: ${health.failure}`);
		}
		result.version = health.version;
		record(
			"health",
			"done",
			reach.used
				? `${site.url} reports emdash ${health.version}, asked through its zone's nameservers: this machine's resolver doesn't know ${new URL(site.url).hostname} yet, so a browser here may not open the site for a while`
				: `${site.url} reports emdash ${health.version}`,
		);

		current = "repository";
		const repository = await host.findRepository(spec);
		if (!repository) {
			throw new StepFailure(
				"REPOSITORY_NOT_FOUND",
				`found no repository at ${site.repository}, or the ${host.name} repository host's credential can't read it`,
			);
		}
		if (repository.empty) {
			throw new StepFailure("REPOSITORY_EMPTY", `${repository.repository} has no commit yet`);
		}
		if (host.origin !== null && !cloneAddressFits(repository.cloneUrl, host.origin)) {
			throw new StepFailure(
				"REPOSITORY_NOT_FOUND",
				`the ${host.name} repository host names a clone address outside ${host.origin}`,
			);
		}
		const base = site.ref ?? repository.defaultBranch;
		if (!BRANCH_NAME_PATTERN.test(base)) {
			throw new StepFailure(
				"REPOSITORY_INVALID",
				`${repository.repository} names a default branch this version can't use. Name the branch to update in the entry's \`ref\``,
			);
		}
		if (base === UPDATE_BRANCH) {
			throw new StepFailure(
				"REPOSITORY_INVALID",
				`update pull requests can't go to ${UPDATE_BRANCH}, the branch the tool pushes them from. Name another branch in the entry's \`ref\``,
			);
		}
		const workDir = join(siteDir, "work");
		await mkdir(siteDir, { recursive: true });
		const checkout: Checkout = await cloneForUpdate(run.git, {
			remote: { url: repository.cloneUrl, credentials: host.gitCredentials?.(spec) },
			base,
			workDir,
			key: site.key,
		});
		const projectDir = resolve(workDir, site.project ?? ".");
		const realWorkDir = await realpath(workDir);
		const realProjectDir = await realpath(projectDir).catch(() => projectDir);
		if (realProjectDir !== realWorkDir && !realProjectDir.startsWith(`${realWorkDir}${sep}`)) {
			throw new StepFailure(
				"PROJECT_MISSING",
				`the entry's \`project\`, ${site.project}, is outside the repository`,
			);
		}
		await requireLinksInside(run, checkout, realWorkDir);
		let installPlan: InstallPlan;
		try {
			installPlan = await planInstall(realWorkDir, realProjectDir);
		} catch (error) {
			if (error instanceof InstallPlanError) throw new StepFailure(error.code, error.message);
			throw error;
		}
		record(
			"repository",
			"done",
			`cloned ${repository.repository} at ${base} (${shortSha(checkout.baseSha)}); ${installPlan.manager} installs from ${installPlan.lockfile}`,
		);

		current = "install";
		await install(run, installPlan);
		// A link into `node_modules` leads somewhere only once the install has filled it.
		await requireLinksInside(run, checkout, realWorkDir);
		record("install", "done", `installed from ${installPlan.lockfile}`);

		current = "plan";
		const upgrade = {
			projectDir: realProjectDir,
			env: run.codeEnv,
			redact: run.redact,
			...(options.to ? { tag: options.to } : {}),
		};
		let plan: UpgradePlan;
		try {
			plan = await run.upgrader.plan(upgrade);
		} catch (error) {
			throw new StepFailure(
				"PLAN_FAILED",
				`upgrade-emdash couldn't plan the update: ${errorMessage(error)}`,
			);
		}
		if (plan.packageManager !== installPlan.manager) {
			throw new StepFailure(
				"PACKAGE_MANAGER_CONFLICT",
				`upgrade-emdash would install with ${plan.packageManager}, and the lockfile ${installPlan.lockfile} is ${installPlan.manager}'s`,
			);
		}
		claimRelease(run, site.key, plan.version);
		const target: Target = {
			version: plan.version,
			visibleInHealth:
				plan.changes.length === 0 ||
				plan.changes.some((change) => change.name === "emdash" && change.from !== change.to),
			kind: plan.changes.length === 0 ? "release" : "update",
		};
		record(
			"plan",
			"done",
			plan.changes.length === 0
				? `the repository already is on emdash ${plan.version}`
				: plan.changes.map(
						({ name, from, to }, index) =>
							`${index === 0 ? `emdash ${plan.version}: ` : ""}${name} ${from} -> ${to}`,
					),
		);

		if (target.kind === "update") {
			current = "pull-request";
			const existing = host.pullRequest ? await host.pullRequest(spec, UPDATE_BRANCH) : null;
			target.pullRequest = existing;
			if (existing) result.pullRequest = existing;
			const branch = checkout.updateBranch;

			if (branch && !branch.toolOnly) {
				const branchVersion =
					branch.version ?? (existing ? subjectVersion(existing.title) : undefined);
				const finished =
					existing?.state === "merged" ||
					(existing?.state === "closed" && subjectVersion(existing.title) !== plan.version);
				if (existing && finished) {
					throw new StepFailure(
						"BRANCH_STALE",
						`${UPDATE_BRANCH} holds commits that aren't the tool's, and its pull request ${existing.url} is ${existing.state} already. Delete the branch once nothing on it is needed, then run update again`,
					);
				}
				let note = "";
				if (branchVersion && branchVersion !== plan.version) {
					target.keptVersion = branchVersion;
					note = ` It updates to ${branchVersion}, and this run to ${plan.version}.`;
				}
				if (options.reopen && existing?.state === "closed") {
					note +=
						" --reopen opens no pull request for a branch with other commits: reopen it on the Git host.";
				}
				if (!existing && host.pullRequest) {
					note += ` It has no pull request: open one from ${UPDATE_BRANCH} into ${base}.`;
				}
				record(
					"push",
					"skipped",
					`${UPDATE_BRANCH} holds commits that aren't the tool's, so it stays as it is.${note}`,
				);
			} else if (
				existing?.state === "closed" &&
				subjectVersion(existing.title) === plan.version &&
				!options.reopen
			) {
				record(
					"pull-request",
					"skipped",
					`${existing.url}, the update to ${plan.version}, was closed without merging. Pass --reopen to open it again`,
				);
				throw new SiteSkipped();
			} else {
				current = "upgrade";
				const indexFile = join(siteDir, "index");
				const before = await snapshotTree(run.git, checkout, indexFile);
				try {
					await run.upgrader.apply({ ...upgrade, env: { ...run.codeEnv, ...UNFROZEN_LOCKFILE } });
				} catch (error) {
					throw new StepFailure("UPGRADE_FAILED", `upgrade-emdash failed: ${errorMessage(error)}`);
				}
				const installed = await installedEmdashVersion(realProjectDir, realWorkDir);
				if (installed !== plan.version) {
					throw new StepFailure(
						"VERSION_MISMATCH",
						`the install resolved emdash ${installed ?? "to nothing"}, and the plan named ${plan.version}`,
					);
				}
				const workOrderFile = join(realProjectDir, ...WORK_ORDER.split("/"));
				// Git adds no file through a link, and `.emdash` can be one to another place in the checkout.
				const workOrder = await placeInCheckout(realWorkDir, workOrderFile);
				if ((await isSymbolicLink(workOrderFile)) || workOrder === undefined) {
					throw new StepFailure(
						"WORK_ORDER_OUTSIDE",
						`\`${WORK_ORDER}\` in the checkout is a symbolic link or lies behind one that leads outside or into its \`.git\`, so the work order would be written to another file`,
					);
				}
				await settleWorkOrder(realProjectDir, relative(realWorkDir, realProjectDir) || ".");
				const after = await snapshotTree(run.git, checkout, indexFile, [workOrder]);
				const commit: UpdateCommit | undefined = await commitChanges(run.git, checkout, {
					before,
					after,
					message: commitMessage(site.key, plan),
					indexFile,
				});
				if (!commit) throw new StepFailure("UPGRADE_FAILED", "upgrade-emdash changed no file");
				record("upgrade", "done", `updated ${commit.files.length} files to emdash ${plan.version}`);

				current = "push";
				const unchanged = alreadyPushed(checkout, commit);
				let hint: string | undefined;
				if (unchanged) {
					record("push", "skipped", `${UPDATE_BRANCH} already holds this update`);
				} else {
					({ hint } = await pushUpdate(run.git, checkout, commit));
					const replaced =
						branch?.version && branch.version !== plan.version
							? `, in place of the update to ${branch.version}`
							: "";
					record("push", "done", `pushed ${UPDATE_BRANCH} (${shortSha(commit.sha)})${replaced}`);
				}

				current = "pull-request";
				if (!host.ensurePullRequest) {
					const suggested = hint ? ` The server suggests ${hint}` : "";
					record(
						"pull-request",
						"skipped",
						`${host.name} opens no pull requests: open one from ${UPDATE_BRANCH} into ${base} in ${repository.repository}.${suggested}`,
					);
					target.pullRequest = null;
				} else {
					const projectPath = relative(realWorkDir, realProjectDir).split(sep).join("/");
					const text = pullRequestText({
						key: site.key,
						version: plan.version,
						changes: plan.changes,
						files: commit.files,
						projectRoot: projectPath && `${projectPath}/`,
						workOrder,
						workOrderUrl: host.fileUrl?.(spec, UPDATE_BRANCH, workOrder),
					});
					const opened = await host.ensurePullRequest(spec, {
						branch: UPDATE_BRANCH,
						base,
						...text,
					});
					target.pullRequest = opened;
					result.pullRequest = opened;
					record(
						"pull-request",
						"done",
						existing?.state !== "open"
							? `opened ${opened.url}`
							: unchanged
								? `${opened.url} is open`
								: `updated ${opened.url}`,
					);
				}
			}
		}

		current = "wait";
		await removeTree(siteDir);
		await wait(run, site, reach.fetch, host, spec, target, result, record);
	} catch (error) {
		if (error instanceof SiteSkipped) {
			result.status = "skipped";
		} else {
			const message = shortLines(redact(errorMessage(error)));
			record(current, "failed", message);
			result.status = "failed";
			result.error = {
				code:
					error instanceof StepFailure
						? error.code
						: error instanceof RepositoryHostError
							? error.code
							: `${current.toUpperCase().replaceAll("-", "_")}_FAILED`,
				message,
			};
		}
	} finally {
		await removeTree(siteDir);
	}
	return result;
}

async function wait(
	run: Run,
	site: FleetSite,
	fetch: typeof globalThis.fetch,
	host: RepositoryHost,
	spec: SiteSpec,
	target: Target,
	result: UpdatedSite,
	record: (name: string, status: SiteStatus, detail: string) => void,
): Promise<void> {
	const { options } = run;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	const deadline = run.now() + timeoutMs;
	// The pull request was read moments ago; only a later look reads it again.
	let readPullRequest = false;
	let readAgainAt = 0;
	let hostNote = "";

	for (;;) {
		// oxlint-disable-next-line no-await-in-loop -- one look at the site per interval
		const health = await readHealth(run, site, fetch);
		if ("removedAt" in health) {
			record("wait", "skipped", `removed on ${health.removedAt}, so the site isn't asked any more`);
			result.status = "skipped";
			return;
		}
		const reported = "failure" in health ? undefined : health.version;
		if (reported) result.version = reported;
		if (!("failure" in health) && health.deploymentId) result.deploymentId = health.deploymentId;

		const settled = target.visibleInHealth && reported === target.version;
		if (
			readPullRequest &&
			!settled &&
			host.pullRequest &&
			target.kind === "update" &&
			run.now() >= readAgainAt
		) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- one look at the pull request per interval
				target.pullRequest = await host.pullRequest(spec, UPDATE_BRANCH);
				if (target.pullRequest) result.pullRequest = target.pullRequest;
				hostNote = "";
			} catch (error) {
				if (!(error instanceof RepositoryHostError)) throw error;
				hostNote = ` (the pull request couldn't be read again: ${error.message})`;
				if (error.retryAfterSeconds) readAgainAt = run.now() + error.retryAfterSeconds * 1000;
			}
		}
		readPullRequest = true;

		const verdict = judge(target, reported, "failure" in health ? health.failure : undefined);
		if (verdict.state === "done") {
			record("wait", "done", verdict.detail);
			return;
		}
		if (verdict.state === "declined") {
			record("wait", "skipped", verdict.detail);
			result.status = "skipped";
			return;
		}
		const detail = `${verdict.detail}${hostNote}`;
		if (!target.visibleInHealth && !host.pullRequest) {
			record(
				"wait",
				"waiting",
				`${detail}. Neither the site's health nor ${host.name} can show when this update is merged, because it doesn't change \`emdash\` itself: run update again after the merge`,
			);
			result.status = "waiting";
			return;
		}
		if (options.noWait || verdict.settled) {
			record("wait", "waiting", detail);
			result.status = "waiting";
			return;
		}
		if (run.now() >= deadline) {
			const after = `after ${minutes(timeoutMs)}: ${detail}`;
			if (verdict.atTimeout?.status === "failed") {
				throw new StepFailure(verdict.atTimeout.code, after);
			}
			record("wait", "waiting", after);
			result.status = "waiting";
			return;
		}
		// oxlint-disable-next-line no-await-in-loop -- one look per interval
		await run.sleep(Math.min(interval, Math.max(0, deadline - run.now())));
	}
}

function skipped(
	options: UpdateOptions,
	site: FleetSite,
	name: string,
	detail: string,
): UpdatedSite {
	const step: SiteStep = { name, status: "skipped", detail };
	options.onStep?.(site.key, step);
	return { key: site.key, status: "skipped", steps: [step], url: site.url, layout: site.layout };
}

/**
 * The exit code of a finished `update` run: 1 when a site failed, 3 when none
 * failed and one waits for a person, 0 otherwise. A run with `noWait` only
 * opens the pull requests, so a site that waits doesn't make it 3. A run that
 * looked at no site, because every selected one was skipped by its layout or
 * for having no repository, is 2.
 */
export function updateExitCode(
	result: UpdateResult,
	options: Pick<UpdateOptions, "noWait"> = {},
): 0 | 1 | 2 | 3 {
	if (result.summary.failed > 0) return 1;
	if (result.summary.waiting > 0) return options.noWait ? 0 : 3;
	return result.sites.every((site) => site.status === "skipped" && site.wave === undefined) ? 2 : 0;
}

function checkOptions(options: UpdateOptions): void {
	if (options.release !== undefined && !RELEASE_PATTERN.test(options.release)) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`--release takes an exact version such as 1.6.0, not "${options.release}".`,
		);
	}
	if (
		options.to !== undefined &&
		(!DIST_TAG_PATTERN.test(options.to) || RELEASE_PATTERN.test(options.to))
	) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`--to takes an npm dist-tag such as latest or next, not "${options.to}". To pin a version, pass --release.`,
		);
	}
	for (const name of options.passEnv ?? []) {
		if (!ENV_NAME_PATTERN.test(name)) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				`--pass-env takes the name of an environment variable, not "${name}".`,
			);
		}
	}
	if (options.timeoutMs !== undefined && !(options.timeoutMs > 0)) {
		throw new FleetUsageError("OPTION_INVALID", "The timeout must be longer than nothing.");
	}
	if (options.pollIntervalMs !== undefined && !(options.pollIntervalMs > 0)) {
		throw new FleetUsageError("OPTION_INVALID", "The poll interval must be longer than nothing.");
	}
}

/**
 * An address without a trailing slash or `.git`, and a URL also with its host
 * in lower case and without the port its scheme uses anyway. A `file:` URL
 * has the key of its path, and an SSH URL one key for each of Git's names for
 * its scheme. A repository on a host in `CASELESS_HOSTS` has one key for
 * every way to reach it.
 */
function repositoryKey(address: string): string {
	const bare = (text: string) =>
		text.replace(TRAILING_SLASHES_PATTERN, "").replace(GIT_SUFFIX_PATTERN, "");
	const scp = SCP_ADDRESS_PATTERN.exec(address);
	if (scp) {
		const host = scp[1]!.toLowerCase();
		return CASELESS_HOSTS.has(host) ? `${host}/${bare(scp[2]!).toLowerCase()}` : bare(address);
	}
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return bare(address);
	}
	if (url.protocol === "file:" && url.hostname === "") {
		try {
			return repositoryKey(fileURLToPath(url));
		} catch {
			// Not every file URL names a path: this one keeps the key of a URL.
		}
	}
	const protocol = SSH_ALIASES.has(url.protocol) ? "ssh:" : url.protocol;
	const hostname = url.hostname.toLowerCase();
	const path = bare(url.pathname);
	const port = protocol === "ssh:" && url.port === "22" ? "" : url.port;
	if (CASELESS_HOSTS.has(hostname) && port === "") return `${hostname}${path.toLowerCase()}`;
	const user = url.username ? `${url.username}@` : "";
	return `${protocol}//${user}${hostname}${port ? `:${port}` : ""}${path}`;
}

function requireOwnRepositories(sites: FleetSite[]): void {
	const owners = new Map<string, string>();
	for (const site of sites) {
		const repository = repositoryKey(site.repository ?? "");
		const owner = owners.get(repository);
		if (owner !== undefined) {
			throw new FleetUsageError(
				"REPOSITORY_SHARED",
				`"${owner}" and "${site.key}" name the same repository, ${site.repository}. A repository has one update branch, ${UPDATE_BRANCH}: update one of the two, and the other once that pull request is merged.`,
			);
		}
		owners.set(repository, site.key);
	}
}

/**
 * Opens an update pull request in the repository of each selected `repo`
 * site, in waves, and waits until each site reports the new version. Each
 * repository's install and `upgrade-emdash` run on this machine, without any
 * of the fleet's credentials in their environment.
 */
export async function update(
	fleet: LoadedFleet,
	options: UpdateOptions = {},
): Promise<UpdateResult> {
	checkOptions(options);
	const env = options.env ?? process.env;
	const selected = orderSites(
		selectSites(fleet, options.select, { required: true }),
		options.order ?? [],
	);
	const passed = passedVariables(fleet, env, options.passEnv ?? []);
	requireCredentialsStayOut(fleet, "update", env);

	const results = new Map<string, UpdatedSite>();
	const updatable: FleetSite[] = [];
	for (const site of selected) {
		if (site.layout !== "repo") {
			results.set(
				site.key,
				skipped(
					options,
					site,
					"layout",
					"shared layout: `deploy` updates it with the shared project",
				),
			);
		} else if (!site.repository) {
			results.set(
				site.key,
				skipped(
					options,
					site,
					"repository",
					"the entry names no `repository`, so there is nowhere to open a pull request",
				),
			);
		} else {
			updatable.push(site);
		}
	}
	requireOwnRepositories(updatable);
	const hosts = requireRepositoryHosts(fleet, updatable, "update", { env });
	const platform =
		updatable.length > 0
			? platformReader(
					fleet,
					env,
					(provider) =>
						`\`update\` reads with it whether a site was removed, for the ${provider} provider: set it to the credential, or unset it to have every site asked.`,
					options.dependencies?.now,
				)
			: undefined;

	const redact = createRedactor(credentialSecrets(fleet, env));
	for (const run of hosts.values()) {
		for (const credential of run.credentials) redact.add(credential);
	}
	for (const secret of passedSecrets(passed)) redact.add(secret);
	for (const site of updatable) {
		for (const value of Object.values(getCredentials(site.url)?.customHeaders ?? {})) {
			redact.add(value);
		}
	}

	const git = createGitRunner({
		author: fleet.commitAuthor,
		withheld: credentialVariables(fleet),
		redact,
	});
	if (updatable.length > 0) await requireGit(git, fleet, "the update commits");

	let waves = 0;
	let stoppedAfter: number | undefined;
	let release: string | undefined;
	if (updatable.length > 0) {
		const root = makeTemporaryDirectory("update");
		try {
			const run: Run = {
				fleet,
				options,
				env,
				redact,
				platform,
				git,
				upgrader: options.dependencies?.upgrader ?? cliUpgrader(),
				fetch: options.dependencies?.fetch,
				fetchThroughZone: options.dependencies?.fetchThroughZone,
				sleep:
					options.dependencies?.sleep ??
					((milliseconds) => new Promise((done) => setTimeout(done, milliseconds))),
				now: options.dependencies?.now ?? Date.now,
				root,
				codeEnv: repositoryCodeEnvironment(
					process.env,
					{ ...passed, ...ownTemporaryVariables(root) },
					credentialVariables(fleet),
				),
				...(options.release ? { release: { version: options.release, from: "--release" } } : {}),
			};
			const ran = await runWaves(updatable, {
				waveSize: options.waveSize,
				stopOn: options.noWait ? ["failed"] : ["failed", "waiting"],
				run: (site, wave) => updateSite(run, site, hosts.get(site.key)!.host, wave),
				notReached: (site) =>
					skipped(
						options,
						site,
						"wave",
						"not reached: an earlier wave stopped the run, and the site got no pull request",
					),
			});
			for (const site of ran.results) results.set(site.key, site);
			({ waves, stoppedAfter } = ran);
			release = run.release?.version;
		} finally {
			await removeTree(root);
		}
	}

	return {
		...commandResult(
			"update",
			selected.map((site) => results.get(site.key)!),
		),
		...(release ? { release } : {}),
		waves,
		...(stoppedAfter === undefined ? {} : { stoppedAfter }),
	};
}
