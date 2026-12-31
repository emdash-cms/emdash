import { existsSync, type Stats } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

import {
	readProjectBuild,
	requireEmdashVersion,
	requireProviderVersion,
	toolEmdashVersion,
	type ProjectBuild,
} from "./build.js";
import { requireGit, UPDATE_BRANCH } from "./checkout.js";
import {
	credentialSecrets,
	credentialVariables,
	passedVariables,
	repositoryCodeEnvironment,
	requireCredentialsStayOut,
} from "./child-env.js";
import { BRANCH_NAME_PATTERN, type FleetSite, type LoadedFleet } from "./config.js";
import { FleetUsageError } from "./errors.js";
import { createGitRunner, GitError, type GitRunner } from "./git.js";
import { InstallPlanError, planFirstInstall } from "./package-manager.js";
import { PIPELINE_PATHS } from "./pipeline-files.js";
import { outputTail, ProcessStartError, runProcess, shortLines } from "./process.js";
import {
	FleetProviderError,
	requireProvider,
	siteSpec,
	type FleetProvider,
	type RepositoryConfig,
	type RepositoryStorageRef,
	type ResourceReport,
} from "./provider.js";
import {
	ENCRYPTION_KEY_SECRET,
	checkSite,
	completeSite,
	createSiteStorage,
	deploySite,
	needsSetup,
	recordOtherStorage,
	runProvisioning,
	type ProvisionedSite,
	type Provisioning,
	type ProvisionOptions,
	type SiteBuild,
	type SiteRun,
} from "./provision.js";
import { createRedactor, passedSecrets } from "./redact.js";
import { makeTemporaryDirectory, ownTemporaryVariables, removeTree } from "./remove-tree.js";
import {
	cloneAddressFits,
	RepositoryHostError,
	requireRepositoryHosts,
	type GitCredentials,
	type RepositoryHost,
	type RepositoryRef,
} from "./repository-host.js";
import { markerNames } from "./site-database.js";
import { trimHttpWhitespace } from "./site-http.js";
import {
	cloneRepository,
	fetchRepository,
	commitTree,
	foreignCommit,
	PROVISION_BRANCH,
	pushBranch,
	remoteBranch,
	remoteRefs,
	restoreFiles,
	snapshotFiles,
	startRepository,
	TEMPLATE_TRAILER,
	treeHas,
	withFile,
	type BranchHead,
	type SiteCheckout,
} from "./site-repository.js";
import {
	formatTemplate,
	gigetTemplates,
	parseTemplate,
	templateOrigin,
	templateProblem,
	type PinnedTemplate,
	type TemplateRef,
	type TemplateSource,
} from "./template.js";

const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
const INDENT_PATTERN = /^\{\r?\n([ \t]+)"/;
// oxlint-disable-next-line no-control-regex -- a commit's subject can hold terminal escapes
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;
interface RepoRun extends SiteRun {
	/** The provider in a dry run of its own: it reads the platform and changes nothing. */
	reader: FleetProvider;
	host: RepositoryHost;
	git: GitRunner;
	templates: TemplateSource;
	/** The entry's template, or the one the command names. */
	template: string | undefined;
	/** The template the command names. */
	namedTemplate: string | undefined;
	/** The operator accepts a repository that exists before the site is set up. */
	acceptRepository: boolean;
	/** What the fleet's repository host for a template's Git host signs in with, when it has a token. */
	templateCredentials(template: TemplateRef): GitCredentials | undefined;
	/** What the install and the build of the checkout get to see: none of the fleet's credentials. */
	codeEnv: Record<string, string>;
	/** What `emdash migrate` from the checkout gets: the same, plus the provider's credentials. */
	migrationEnv: Record<string, string>;
	/** A directory of this run's own. */
	root: string;
}

/** What the repository looks like before the run changes anything. */
type RepositoryPlan =
	| { kind: "create"; template: string }
	| { kind: "fill"; repository: RepositoryRef; template: string }
	/** An unfinished site whose branch holds only the tool's commits. The checkout has none of the repository's files. */
	| { kind: "rebuild"; repository: RepositoryRef; checkout: SiteCheckout; template: string }
	/** A site that is set up and deployed, of which the run builds nothing. */
	| { kind: "continue"; repository: RepositoryRef; checkout: SiteCheckout };

function shortSha(sha: string): string {
	return sha.slice(0, 8);
}

function gitReason(error: unknown, redact: (text: string) => string): string {
	return shortLines(
		error instanceof GitError
			? outputTail(error.output, redact) || error.message
			: error instanceof Error
				? error.message
				: String(error),
	);
}

/** What the server said about a push it refused, in one line. */
function refusal(reason: string): string {
	const lines = reason.split("\n").map((line) => line.trim());
	const said = lines
		.filter((line) => line.startsWith("remote:"))
		.map((line) => line.slice("remote:".length).trim())
		.filter((line) => line !== "");
	return said.join(" ") || lines.find((line) => line.startsWith("!")) || lines.at(-1) || "";
}

function requireTemplate(run: RepoRun, why: string): string {
	if (!run.template) {
		throw new FleetUsageError(
			"TEMPLATE_REQUIRED",
			`"${run.spec.key}" names no template, and ${why}. Add \`template\` to the entry or pass --template, such as github:<owner>/<repo>/<directory>.`,
		);
	}
	return run.template;
}

function requireCloneAddress(run: RepoRun, repository: RepositoryRef): void {
	const { host } = run;
	if (host.origin !== null && !cloneAddressFits(repository.cloneUrl, host.origin)) {
		throw new FleetUsageError(
			"REPOSITORY_NOT_FOUND",
			`The ${host.name} repository host names a clone address outside ${host.origin} for "${run.spec.key}".`,
		);
	}
}

/**
 * Sending the key takes a deploy, and a site that is set up and deployed has
 * only its repository to build one from. A site that isn't set up gets the key
 * with the deploy of its template's build.
 */
function requireKey(provisioning: Provisioning): void {
	const { deployment } = provisioning.report.found;
	if (!deployment || !provisioning.needsKey || needsSetup(provisioning.state)) return;
	throw new FleetUsageError(
		"ENCRYPTION_KEY_MISSING",
		`"${provisioning.run.spec.key}" is set up and deployed as ${deployment.name}, and that deployment has no ${ENCRYPTION_KEY_SECRET}. provision sends the key with a deploy, and it never builds what a site's repository holds with the fleet's credentials. Set ${ENCRYPTION_KEY_SECRET} on ${deployment.name} yourself, to the site's earlier key if it had one, then run provision again.`,
	);
}

/** A host that doesn't say who can read a repository leaves that to the operator. */
function requirePrivate(repository: RepositoryRef): void {
	if (repository.private !== false) return;
	throw new FleetUsageError(
		"REPOSITORY_NOT_PRIVATE",
		`${repository.repository} isn't private, and provision would push the template and the site's deployment config into it. Make it private on the Git host, then run provision again. Who can read it is yours to change once the site is provisioned.`,
	);
}

/**
 * Stops at a repository that exists already, unless the command accepts it or
 * the site's marker names it as the one a run used: whoever made it can read
 * what is pushed to it. The site's storage shows nothing, because a run that failed to
 * create the repository leaves it behind too. A host that creates none leaves
 * that to the operator, who then made the repository.
 */
function requireAcceptedRepository(
	run: RepoRun,
	provisioning: Provisioning,
	repository: RepositoryRef,
): void {
	const { key } = run.spec;
	if (repository.existed) {
		throw new FleetUsageError(
			"REPOSITORY_EXISTS",
			`${repository.repository} was created while this run was on its way, and not by this run. If another run of provision for "${key}" created it, run provision again once that run has ended. Otherwise look at who made it and who can read it, then run provision again with --accept-repository.`,
		);
	}
	if (run.acceptRepository || !run.host.createRepository) return;
	// Only a site of this fleet and key gets this far with a marker.
	if (markerNames(provisioning.state, repository.repository)) return;
	throw new FleetUsageError(
		"REPOSITORY_EXISTS",
		`${repository.repository} exists, and nothing shows that provision used it for "${key}" before, so someone else can have created it. provision would push the template and the site's deployment config into it, where whoever made it can read them. If it's yours, or an earlier run of provision created it, look at who can read it, then run provision again with --accept-repository. Otherwise name another repository in the entry.`,
	);
}

/** Has the marker name the repository, and a failure before that say that the next run stops at it. */
function useRepository(
	run: RepoRun,
	provisioning: Provisioning,
	{ repository }: RepositoryRef,
): void {
	provisioning.repository = repository;
	if (run.dryRun || !run.host.createRepository || markerNames(provisioning.state, repository))
		return;
	provisioning.retryNote =
		"The next run needs --accept-repository, because the site's database doesn't name the repository yet.";
}

function siteBranch(run: RepoRun, repository: RepositoryRef): string {
	const branch = run.site.ref ?? repository.defaultBranch;
	if (!BRANCH_NAME_PATTERN.test(branch)) {
		throw new FleetUsageError(
			"REPOSITORY_MISMATCH",
			`${repository.repository} names a default branch this version can't use. Name the site's branch in the entry's \`ref\`.`,
		);
	}
	if (branch === PROVISION_BRANCH || branch === UPDATE_BRANCH) {
		throw new FleetUsageError(
			"REPOSITORY_MISMATCH",
			`The site's branch can't be ${branch}, a branch the tool pushes its own pull requests from. Name another branch in the entry's \`ref\`.`,
		);
	}
	return branch;
}

function remoteOf(run: RepoRun, repository: RepositoryRef) {
	return { url: repository.cloneUrl, credentials: run.host.gitCredentials?.(run.spec) };
}

/**
 * Looks at the site's repository and decides what the run does with it,
 * before anything is created. Until the site's setup is complete, the
 * repository is used only when it has no commit, or when the tool made every
 * commit in it for this site. Until the site is also deployed, the run builds
 * the template and nothing the repository holds: the build's own tools run
 * with the provider's credentials, and the trailers don't say who wrote a commit.
 */
async function inspectRepository(
	run: RepoRun,
	provisioning: Provisioning,
): Promise<RepositoryPlan> {
	const { host, spec, site, git } = run;
	const setUp = !needsSetup(provisioning.state);
	const repository = await host.findRepository(spec);
	if (repository) requireCloneAddress(run, repository);
	// A repository whose default branch is empty can hold other branches and tags, which a host's `empty` doesn't see.
	const refs = repository ? await remoteRefs(git, remoteOf(run, repository)) : [];

	if (!repository || refs.length === 0) {
		if (setUp) {
			throw new FleetUsageError(
				"REPOSITORY_MISMATCH",
				`"${spec.key}" is set up, and ${site.repository} ${repository ? "has no commit" : "doesn't exist, or the repository host's credential can't read it"}. A site's repository gets its first commit before setup, so this isn't the repository the site was made in. Correct \`repository\` in the entry.`,
			);
		}
		if (!repository) {
			if (!host.createRepository) {
				throw new FleetUsageError(
					"REPOSITORY_NOT_FOUND",
					`Found no repository at ${site.repository}, and the ${host.name} repository host creates none. Create it empty on the Git server, then run provision again.`,
				);
			}
			return { kind: "create", template: requireTemplate(run, "its repository doesn't exist yet") };
		}
		siteBranch(run, repository);
		requirePrivate(repository);
		requireAcceptedRepository(run, provisioning, repository);
		return {
			kind: "fill",
			repository,
			template: requireTemplate(run, "its repository has no commit yet"),
		};
	}

	const branch = siteBranch(run, repository);
	const remote = remoteOf(run, repository);
	const workDir = join(run.root, "work");
	const noBranch = () =>
		new FleetUsageError(
			"REPOSITORY_MISMATCH",
			`${repository.repository} has commits and no branch ${branch}. Name the site's branch in the entry's \`ref\`.`,
		);
	if (setUp && provisioning.report.found.deployment) {
		const checkout = await cloneRepository(git, { remote, workDir, branch });
		if (!checkout.head) throw noBranch();
		return { kind: "continue", repository, checkout };
	}

	requirePrivate(repository);
	await mkdir(workDir, { recursive: true });
	const checkout = await fetchRepository(git, {
		remote,
		workDir,
		branch,
		storeDir: join(run.root, "repository"),
	});
	const foreign = setUp
		? checkout.head && (await foreignCommit(git, checkout, spec.key, [checkout.head.sha]))
		: await foreignCommit(git, checkout, spec.key);
	if (foreign) {
		const commit = `${shortSha(foreign.sha)} "${foreign.subject.replace(CONTROL_PATTERN, "?")}"`;
		throw new FleetUsageError(
			"REPOSITORY_NOT_OWNED",
			run.redact(
				setUp
					? `"${spec.key}" is set up and has no deployment, and ${branch} in ${repository.repository} holds a commit the tool didn't make: ${commit}. provision deploys what it builds from the template, never a repository's own commits. Deploy the site from the repository's pipeline, and set ${ENCRYPTION_KEY_SECRET} on the new deployment yourself, to the site's earlier key if you have it: the pipeline's deploy sends none. ${(run.provider.pipelineSetup?.(spec) ?? []).join(" ")}`.trimEnd()
					: `"${spec.key}" isn't set up yet, and ${repository.repository} holds a commit the tool didn't make for it: ${commit}. A new site starts in an empty repository. Name another repository, or remove those commits, then run provision again.`,
			),
		);
	}
	if (!checkout.head) throw noBranch();
	requireAcceptedRepository(run, provisioning, repository);
	return {
		kind: "rebuild",
		repository,
		checkout,
		template: requireTemplate(run, "the run builds a site that isn't finished from its template"),
	};
}

/** `template`: the work tree holds a template's files, not the repository's. */
async function projectDirectory(
	run: RepoRun,
	checkout: Pick<SiteCheckout, "workDir">,
	template: boolean,
): Promise<string> {
	const workDir = await realpath(checkout.workDir);
	const wanted = resolve(workDir, run.site.project ?? ".");
	const projectDir = await realpath(wanted).catch(() => wanted);
	if (projectDir !== workDir && !projectDir.startsWith(`${workDir}${sep}`)) {
		throw new Error(`The entry's \`project\`, ${run.site.project}, is outside the repository.`);
	}
	const manifest = join(projectDir, "package.json");
	if (!existsSync(manifest)) {
		const where = relative(workDir, projectDir) || "its root";
		throw new Error(
			template
				? `The template has no package.json in ${where}. Check the directory the template names${run.site.project ? " and the entry's `project`" : ""}.`
				: `The repository has no package.json in ${where}. Set the entry's \`project\` to the Astro project's directory.`,
		);
	}
	if (template && (await lstat(manifest)).isSymbolicLink()) {
		throw new Error(
			"The template's package.json is a symbolic link. The tool names the package in the file itself, never through a link.",
		);
	}
	return projectDir;
}

async function setPackageName(projectDir: string, name: string): Promise<void> {
	const path = join(projectDir, "package.json");
	const text = await readFile(path, "utf8");
	const manifest: unknown = JSON.parse(text);
	if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
		throw new Error("The template's package.json isn't an object.");
	}
	if (Reflect.get(manifest, "name") === name) return;
	const indent = INDENT_PATTERN.exec(text)?.[1] ?? "\t";
	await writeFile(
		path,
		`${JSON.stringify({ ...manifest, name }, null, indent)}${text.endsWith("\n") ? "\n" : ""}`,
	);
}

async function runCode(
	run: RepoRun,
	what: string,
	command: string,
	args: string[],
	cwd: string,
	timeoutMs: number,
): Promise<void> {
	let output;
	try {
		output = await runProcess(command, args, { cwd, env: run.codeEnv, timeoutMs });
	} catch (error) {
		if (error instanceof ProcessStartError) throw new Error(error.message, { cause: error });
		throw error;
	}
	if (output.code !== 0) {
		const shown = [command, ...args].join(" ");
		throw new Error(
			output.timedOut
				? `${what}: \`${shown}\` took longer than ${Math.round(timeoutMs / 60_000)} minutes.`
				: `${what}: \`${shown}\` failed: ${outputTail(output, run.redact) || `exit code ${output.code}`}`,
		);
	}
}

interface Built {
	build: ProjectBuild;
	/** The lockfile's path inside the repository. */
	lockfile: string;
	detail: string;
}

/** Installs the checkout's dependencies and runs its build script, with none of the fleet's credentials. */
async function buildCheckout(
	run: RepoRun,
	checkout: SiteCheckout,
	projectDir: string,
): Promise<Built> {
	const workDir = await realpath(checkout.workDir);
	let plan;
	try {
		plan = await planFirstInstall(workDir, projectDir);
	} catch (error) {
		if (error instanceof InstallPlanError) {
			throw new Error(`${error.message[0]!.toUpperCase()}${error.message.slice(1)}.`, {
				cause: error,
			});
		}
		throw error;
	}
	const manifest: unknown = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
	const scripts: unknown =
		typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "scripts") : null;
	if (typeof scripts !== "object" || scripts === null || !Reflect.get(scripts, "build")) {
		throw new Error(
			"The project's package.json has no `build` script, so the tool can't make its first build.",
		);
	}

	await runCode(
		run,
		"The install failed",
		plan.command.command,
		plan.command.args,
		plan.installRoot,
		INSTALL_TIMEOUT_MS,
	);
	if (!existsSync(join(workDir, plan.lockfile))) {
		throw new Error(
			`${plan.manager} installed the dependencies and wrote no ${plan.lockfile}, which later updates need.`,
		);
	}
	await runCode(
		run,
		"The build failed",
		plan.manager,
		["run", "build"],
		projectDir,
		BUILD_TIMEOUT_MS,
	);

	let build: ProjectBuild;
	try {
		build = await readProjectBuild(projectDir);
	} catch (error) {
		throw new Error(
			"The build wrote no .emdash/migrations.json this version reads. The project has to be an EmDash site on a current `emdash`.",
			{ cause: error },
		);
	}
	return {
		build,
		lockfile: plan.lockfile,
		detail: `${plan.manager} installed ${plan.first ? `and wrote ${plan.lockfile}` : `from ${plan.lockfile}`}, and built emdash ${build.version}`,
	};
}

/** Whether `revisions` hold a commit that isn't the tool's. A range the repository can't walk counts as one. */
async function holdsForeignCommit(
	git: GitRunner,
	repository: SiteCheckout,
	key: string,
	revisions: string[],
): Promise<boolean> {
	try {
		return (await foreignCommit(git, repository, key, revisions)) !== undefined;
	} catch (error) {
		if (error instanceof GitError) return true;
		throw error;
	}
}

/**
 * Pushes a commit to the site's branch. When the branch moved meanwhile and
 * now holds the same content in commits of the tool, another run of this site
 * got there first, and its commit becomes the checkout's head.
 */
async function pushToBranch(
	run: RepoRun,
	checkout: SiteCheckout,
	commit: BranchHead,
): Promise<"pushed" | "there" | { refused: string; moved: boolean }> {
	const { git, spec } = run;
	try {
		await pushBranch(git, checkout, {
			sha: commit.sha,
			branch: checkout.branch,
			expected: checkout.head?.sha,
		});
		checkout.head = commit;
		return "pushed";
	} catch (error) {
		if (!(error instanceof GitError)) throw error;
		const theirs = await remoteBranch(
			git,
			checkout,
			checkout.branch,
			await mkdtemp(join(run.root, "remote-")),
		).catch(() => undefined);
		const moved = theirs !== undefined && theirs.head.sha !== checkout.head?.sha;
		if (theirs && moved && theirs.head.tree === commit.tree) {
			const range = checkout.head
				? [`${checkout.head.sha}..${theirs.head.sha}`]
				: [theirs.head.sha];
			if (!(await holdsForeignCommit(git, theirs.repository, spec.key, range))) {
				checkout.head = theirs.head;
				return "there";
			}
		}
		return { refused: gitReason(error, run.redact), moved };
	}
}

/**
 * Puts a commit the site's branch refused on the tool's own branch and asks
 * for a pull request. Returns what the operator reads about it.
 */
async function offerCommit(
	run: RepoRun,
	checkout: SiteCheckout,
	commit: BranchHead,
	repository: RepositoryRef,
	subject: string,
): Promise<string> {
	const { git, spec, host } = run;
	const byHand = `open a pull request from it into ${checkout.branch} in ${repository.repository}, and merge it`;
	try {
		const existing = await remoteBranch(
			git,
			checkout,
			PROVISION_BRANCH,
			await mkdtemp(join(run.root, "remote-")),
		);
		if (existing?.head.tree !== commit.tree) {
			if (
				existing &&
				(await holdsForeignCommit(git, existing.repository, spec.key, [
					existing.head.sha,
					`^${checkout.head!.sha}`,
				]))
			) {
				return `${PROVISION_BRANCH} holds commits that aren't the tool's, so the commit wasn't pushed there either. Delete that branch, then run provision again`;
			}
			await pushBranch(git, checkout, {
				sha: commit.sha,
				branch: PROVISION_BRANCH,
				expected: existing?.head.sha,
			});
		}
	} catch (error) {
		if (!(error instanceof GitError)) throw error;
		return `${PROVISION_BRANCH} didn't take the commit either (${refusal(gitReason(error, run.redact))}). Let the repository host's credential push to one of the two branches, then run provision again`;
	}
	if (!host.ensurePullRequest) return `the commit is on ${PROVISION_BRANCH}: ${byHand}`;
	try {
		const opened = await host.ensurePullRequest(spec, {
			branch: PROVISION_BRANCH,
			base: checkout.branch,
			title: subject,
			body: `\`emdash-fleet provision\` attached ${spec.names.domain} to the site \`${spec.key}\`, and ${checkout.branch} refused the commit that writes the domain into the deployment config.\n\nMerge this before the first deploy from the repository, so that the repository's deploys keep the domain as it is attached.`,
		});
		return `merge ${opened.url}`;
	} catch (error) {
		if (!(error instanceof RepositoryHostError)) throw error;
		return `the commit is on ${PROVISION_BRANCH}, and the pull request couldn't be opened (${error.message}): ${byHand}`;
	}
}

/**
 * The pipeline files in a checkout. A symbolic link is named itself and never
 * followed: it can lead out of the checkout, into a directory whose file names
 * don't belong in the output.
 */
async function pipelineFiles(workDir: string): Promise<string[]> {
	const found = new Set<string>();
	for (const path of PIPELINE_PATHS) {
		const parts = path.split("/");
		let stats: Stats | undefined;
		for (const depth of parts.keys()) {
			const part = parts.slice(0, depth + 1).join("/");
			// oxlint-disable-next-line no-await-in-loop -- a handful of well-known paths
			stats = await lstat(join(workDir, part)).catch(() => undefined);
			if (stats?.isDirectory()) continue;
			if (stats && (part === path || stats.isSymbolicLink())) found.add(part);
			break;
		}
		if (!stats?.isDirectory()) continue;
		// oxlint-disable-next-line no-await-in-loop -- a handful of well-known paths
		for (const entry of await readdir(join(workDir, path))) found.add(`${path}/${entry}`);
	}
	return [...found];
}

/** What a run says about the pipeline files of the template it downloaded. `first`: the repository has no commit yet. */
function pipelineNote(files: string[], first: boolean): string {
	if (files.length === 0) return "it brings no pipeline file";
	const workflows = files.some((file) => file.startsWith(".github/workflows/"));
	const push = first ? "that push" : "a push that changes them";
	return `it brings ${files.join(", ")}, which the Git host or a CI service runs${first ? " from the first push on" : ""}${workflows ? ` (on GitHub, ${push} needs a token with Workflows: write)` : ""}`;
}

/** What the operator still sets up so later deploys run. */
function handoverItems(
	run: RepoRun,
	repository: string,
	branch: string,
	pipelines: string[],
): string[] {
	const { spec, provider } = run;
	return [
		pipelines.length > 0
			? `The repository brings ${pipelines.join(", ")}. Check that it deploys ${branch}, and give it the credentials it reads. The tool stored none in the repository.`
			: `Connect a deploy pipeline to ${repository}. The tool creates none and stores no credential in the repository, and until a pipeline exists a merged pull request doesn't deploy.`,
		...(provider.pipelineSetup?.(spec) ?? []),
	];
}

/**
 * Stops at a deployment config the provider can't use, and, in a run that
 * started without the site's database, at other storage that exists under the
 * site's names. A site gets its database first, so that storage isn't from an
 * earlier run of the site. The checkout's config is the first place that names
 * it. Writes and creates nothing.
 */
async function checkRepositoryConfig(
	run: RepoRun,
	report: ResourceReport,
	projectDir: string,
): Promise<void> {
	const { spec } = run;
	const planned = await run.reader.writeRepositoryConfig!(spec, projectDir);
	if (report.found.database) return;
	const existing = planned.otherStorage.filter(
		(ref) => !ref.created && !(ref.binding && spec.resources.otherStorage?.[ref.binding]),
	);
	if (existing.length === 0) return;
	throw new FleetUsageError(
		"SITE_NOT_OWNED",
		`"${spec.key}" stops at ${existing.map((ref) => `the storage ${ref.name}`).join(" and ")}. The site's database ${spec.names.database} didn't exist when this run started, and a site gets its database first, so this run didn't create that storage. If another run of provision for "${spec.key}" did, run provision again. Otherwise rename or delete what's there, or name it under \`resources.otherStorage\` in the entry, before you run provision again: a run that finds the site's database uses that storage.`,
	);
}

async function provisionSite(run: RepoRun): Promise<ProvisionedSite> {
	const { spec, site, provider, git, dryRun, redact } = run;
	const writeConfig = provider.writeRepositoryConfig?.bind(provider);
	if (!writeConfig) {
		throw new FleetUsageError(
			"LAYOUT_UNSUPPORTED",
			`"${spec.key}" has the repo layout, and the ${provider.name} provider writes no deployment config into a repository, so it can't provision it.`,
		);
	}

	return runProvisioning(run, async (provisioning) => {
		const { record } = provisioning;
		const planned = (name: string, what: string) => record(name, "skipped", `would ${what}`);
		await checkSite(provisioning);
		requireKey(provisioning);

		provisioning.begin("repository");
		const plan = await inspectRepository(run, provisioning);
		if (plan.kind === "fill" || plan.kind === "rebuild") {
			useRepository(run, provisioning, plan.repository);
		}
		let pinned: PinnedTemplate | undefined;
		let templatePipelines: string[] = [];
		if (plan.kind !== "continue") {
			provisioning.begin("checkout");
			const template = parseTemplate(plan.template);
			pinned = {
				...template,
				commit: await run.templates.resolve(template, run.templateCredentials(template)),
			};
			const workDir = join(run.root, "work");
			await mkdir(workDir, { recursive: true });
			await run.templates.download(pinned, workDir, run.templateCredentials(pinned));
			templatePipelines = await pipelineFiles(workDir);
			provisioning.begin("files");
			await checkRepositoryConfig(
				run,
				provisioning.report,
				await projectDirectory(run, { workDir }, true),
			);
		}

		provisioning.begin("limits");
		await createSiteStorage(provisioning);

		provisioning.begin("repository");
		let repository: RepositoryRef | undefined;
		if (plan.kind !== "create") {
			repository = plan.repository;
			record("repository", "skipped", `found ${repository.repository}`);
		} else if (dryRun) {
			planned("repository", `create ${site.repository} empty`);
		} else {
			try {
				repository = await run.host.createRepository!(spec);
			} catch (error) {
				// The host can have created it although its answer got lost.
				if (!(error instanceof RepositoryHostError) || error.code === "HOST_ERROR") {
					provisioning.retryNote =
						"If the repository exists by now, look at who made it and who can read it. The next run then needs --accept-repository.";
				}
				throw error;
			}
			if (repository.existed) requireAcceptedRepository(run, provisioning, repository);
			provisioning.changed = true;
			useRepository(run, provisioning, repository);
			requireCloneAddress(run, repository);
			requirePrivate(repository);
			record("repository", "done", `created ${repository.repository} empty`);
		}

		provisioning.begin("checkout");
		let checkout: SiteCheckout | undefined;
		if (plan.kind === "continue") {
			checkout = plan.checkout;
			const unused = run.namedTemplate
				? `; --template ${run.namedTemplate} wasn't used, because the site is set up and deployed`
				: "";
			record(
				"checkout",
				"done",
				`cloned ${checkout.branch} at ${shortSha(checkout.head!.sha)}${unused}`,
			);
		} else if (dryRun || !repository) {
			planned(
				"checkout",
				`${
					plan.kind === "rebuild"
						? `download ${formatTemplate(pinned!)} and commit what differs on top of ${plan.checkout.branch}`
						: `download ${formatTemplate(pinned!)} and start the repository's first commit from it`
				}; ${pipelineNote(templatePipelines, plan.kind !== "rebuild")}`,
			);
		} else {
			checkout =
				plan.kind === "rebuild"
					? plan.checkout
					: await startRepository(git, {
							remote: remoteOf(run, repository),
							workDir: join(run.root, "work"),
							branch: siteBranch(run, repository),
						});
			record(
				"checkout",
				"done",
				`downloaded ${pinned!.provider}:${pinned!.repository}${pinned!.directory} at ${shortSha(pinned!.commit)}${checkout.head ? `, to build on ${checkout.branch} at ${shortSha(checkout.head.sha)}, which holds only the tool's commits for this site` : ""}; ${pipelineNote(templatePipelines, plan.kind !== "rebuild")}`,
			);
		}

		const { report } = provisioning;
		const buildNeeded = plan.kind !== "continue";
		// A deployment that has the site's key isn't replaced.
		const kept = provisioning.needsKey ? undefined : report.found.deployment;
		const indexFile = join(run.root, "index");
		let siteBuild: SiteBuild | undefined;
		let projectDir: string | undefined;
		let deployed;

		if (!buildNeeded) {
			const why = "the site is set up and deployed";
			record(
				"storage",
				"skipped",
				report.otherStorage === undefined
					? `${why}; its other storage wasn't checked against the deployment: the repository's config names it, and provision doesn't build a finished site's repository`
					: why,
			);
			record("files", "skipped", why);
			record("build", "skipped", why);
			record("push", "skipped", why);
			deployed = await deploySite(provisioning, undefined);
		} else if (!checkout) {
			planned("storage", "create the storage the template's config binds besides the site's own");
			planned("files", `write the deployment config and name the package ${spec.key}`);
			planned("build", "install the dependencies and build, without the fleet's credentials");
			planned("push", `commit the template, the deployment config and the lockfile, and push`);
			planned("migrate", "apply the core migrations");
			planned("setup", `mark the site for ${run.fleet.name}, apply the seed and create the Admin`);
			if (kept) record("deploy", "skipped", `found ${kept.name}`);
			else planned("deploy", `deploy ${spec.names.deployment}`);
			planned("schedule", "set the schedule");
		} else {
			provisioning.begin("files");
			projectDir = await projectDirectory(run, checkout, true);
			provisioning.begin("storage");
			let config: RepositoryConfig;
			try {
				if (!report.found.database) await checkRepositoryConfig(run, report, projectDir);
				config = await writeConfig(spec, projectDir);
			} catch (error) {
				// The provider creates the other storage and writes the config in one call.
				if (error instanceof FleetProviderError && error.code === "BUILD_INVALID") {
					provisioning.begin("files");
				}
				throw error;
			}
			recordOtherStorage(provisioning, config.otherStorage, "the config binds no other storage");

			provisioning.begin("files");
			await setPackageName(projectDir, spec.key);
			record(
				"files",
				"done",
				`${config.files.length > 0 ? `wrote ${config.files.join(", ")}` : "the deployment config is current"}, named the package ${spec.key}`,
			);

			provisioning.begin("build");
			const source = await snapshotFiles(git, checkout, indexFile);
			const built = await buildCheckout(run, checkout, projectDir);
			const builtFrom = `The template ${formatTemplate(pinned!)}`;
			const again = `then run provision again.${checkout.head ? "" : ` Nothing was pushed to ${repository!.repository}.`}`;
			try {
				requireEmdashVersion(built.build);
				await requireProviderVersion(provider, built.build);
			} catch (error) {
				if (!(error instanceof FleetUsageError)) throw error;
				if (error.code === "EMDASH_VERSION_MISMATCH") {
					throw new FleetUsageError(
						error.code,
						`${builtFrom} builds emdash ${built.build.version}, and emdash-fleet runs setup with emdash ${toolEmdashVersion()}. Use the same emdash release for both, ${again}`,
					);
				}
				if (error.code === "PROVIDER_VERSION_MISMATCH" && provider.package) {
					const { name, version } = provider.package;
					throw new FleetUsageError(
						error.code,
						`${builtFrom} doesn't install ${name} ${version}, the version the fleet config's provider comes from. Use the same version for both, ${again}`,
					);
				}
				throw error;
			}
			await provider.checkRepositoryBuild?.(spec, built.build);
			record("build", "done", built.detail);

			provisioning.begin("push");
			const tree = (await treeHas(git, checkout, source, built.lockfile))
				? source
				: await withFile(git, checkout, indexFile, source, built.lockfile);
			if (tree === checkout.head?.tree) {
				record("push", "skipped", `${checkout.branch} holds this commit already`);
			} else {
				const first = !checkout.head;
				if (first) {
					const other = (await remoteRefs(git, checkout.remote)).find(
						(name) => name !== `refs/heads/${checkout.branch}`,
					);
					if (other) {
						throw new Error(
							`${repository!.repository} isn't empty any more: it holds ${other}, which wasn't there when this run started. Nothing is deployed yet. Run provision again: it then checks whose commits the repository holds.`,
						);
					}
				}
				const from = `${pinned!.repository}${pinned!.directory}`;
				const commit = await commitTree(git, checkout, {
					tree,
					key: spec.key,
					subject: first
						? `Create ${spec.key} from ${from}`
						: `Build ${spec.key} from ${from} again`,
					body: first
						? "The template, the deployment config and the lockfile, as `emdash-fleet provision` made them."
						: "The template, the deployment config and the lockfile, as `emdash-fleet provision` made them again for a site that wasn't finished. The branch holds nothing else from this commit on.",
					trailers: [`${TEMPLATE_TRAILER}: ${formatTemplate(pinned!)}`],
				});
				const pushed = await pushToBranch(run, checkout, commit);
				if (typeof pushed === "object") {
					throw new Error(
						`${repository!.repository} refused the push to ${checkout.branch}: ${pushed.refused}\n${first ? "Nothing is deployed yet." : "This run deployed nothing."} ${
							pushed.moved
								? `${checkout.branch} holds other commits by now. Run provision again: it then checks whose they are.`
								: `Let the repository host's credential push to ${checkout.branch}, then run provision again: it continues in this repository.`
						}`,
					);
				}
				record(
					"push",
					pushed === "pushed" ? "done" : "skipped",
					pushed === "pushed"
						? `pushed ${checkout.branch} (${shortSha(commit.sha)})${templatePipelines.length > 0 ? `, with ${templatePipelines.join(", ")}` : ""}`
						: `another run pushed the same content to ${checkout.branch} (${shortSha(checkout.head!.sha)})`,
				);
			}

			provisioning.begin("migrate");
			const deployConfig = await provider.writeDeployConfig(spec, built.build);
			siteBuild = {
				build: built.build,
				configPath: deployConfig.path,
				migrationEnv: run.migrationEnv,
			};
			deployed = await deploySite(provisioning, siteBuild);
		}

		provisioning.begin("domain");
		const domain = spec.names.domain;
		let offered: string | undefined;
		if (!deployed || dryRun) {
			if (report.found.domain) record("domain", "skipped", `found ${domain}`);
			else {
				await provider.attachDomain(spec);
				planned(
					"domain",
					`attach ${domain} and commit it to the deployment config${plan.kind === "continue" ? ", unless the branch has commits of its own" : ""}`,
				);
			}
		} else {
			if (!report.found.domain) await provider.attachDomain(spec);
			const attached = report.found.domain ? "found" : "attached";
			let tree = checkout!.head!.tree;
			const theirs = await holdsForeignCommit(git, checkout!, spec.key, [checkout!.head!.sha]);
			let unset: RepositoryStorageRef[] = [];
			if (!theirs) {
				await restoreFiles(git, checkout!, checkout!.head!);
				projectDir ??= await projectDirectory(run, checkout!, false);
				// A finished site's config is its repository's, and writing it creates the storage it binds.
				if (plan.kind === "continue") {
					const wanted = await run.reader.writeRepositoryConfig!(spec, projectDir);
					// Storage under a derived name can be a removed site's, and whoever pushes to the branch chooses the binding and its type.
					unset = wanted.otherStorage.filter((ref) => ref.created || !ref.bound);
				}
			}
			if (!theirs && unset.length === 0) {
				const config: RepositoryConfig = await writeConfig(spec, projectDir!);
				for (const file of config.files) {
					const path = relative(await realpath(checkout!.workDir), join(projectDir!, file));
					// oxlint-disable-next-line no-await-in-loop -- each file goes into the tree the one before left
					tree = await withFile(git, checkout!, indexFile, tree, path);
				}
			}
			if (unset.length > 0) {
				const needed = unset.map(
					(ref) =>
						`${ref.binding} needs ${ref.name}, which ${ref.created ? "doesn't exist" : "exists and can be what a removed site left behind"}`,
				);
				record(
					"domain",
					report.found.domain ? "skipped" : "done",
					`${attached} ${domain}; the deployment config on ${checkout!.branch} binds other storage that isn't set up: ${needed.join("; ")}. provision sets it up only until a site is set up and deployed, so the tool leaves the config as it is. Put the ID or name of storage that belongs to this site into the config, or take the binding out, and check that the config names ${domain}`,
				);
			} else if (theirs) {
				record(
					"domain",
					report.found.domain ? "skipped" : "done",
					`${attached} ${domain}; ${checkout!.branch} has commits of its own, so the tool leaves its deployment config as it is${report.found.domain ? "" : `. Check that it names ${domain}, so later deploys keep it`}`,
				);
			} else if (tree === checkout!.head!.tree) {
				record(
					"domain",
					report.found.domain ? "skipped" : "done",
					`${attached} ${domain}; the committed deployment config has it`,
				);
			} else {
				const subject = `Add ${domain} to the deployment config of ${spec.key}`;
				const commit = await commitTree(git, checkout!, { tree, key: spec.key, subject });
				const pushed = await pushToBranch(run, checkout!, commit);
				if (typeof pushed === "object") {
					offered = await offerCommit(run, checkout!, commit, repository!, subject);
					record(
						"domain",
						"waiting",
						`${attached} ${domain}, and ${checkout!.branch} refused the commit that writes it into the deployment config (${refusal(pushed.refused)}); ${offered}`,
					);
				} else {
					record(
						"domain",
						"done",
						`${attached} ${domain} and committed it to the deployment config (${shortSha(checkout!.head!.sha)})`,
					);
				}
			}
		}

		const completed = deployed
			? await completeSite(provisioning, siteBuild?.build, deployed)
			: await completeSite(provisioning, undefined, {
					deploymentId: kept?.id ?? "",
					deployedNow: !kept,
					buildSkipped: true,
					admin: undefined,
					adminEmail: run.setup.admin?.toLowerCase(),
					adminHasPasskey: false,
				});

		provisioning.begin("handover");
		const shown = repository?.repository ?? site.repository!;
		if (dryRun) {
			planned("handover", "list what later deploys of the site need");
			return { ...completed, repository: shown };
		}
		const handover = [
			...(offered
				? [
						`Finish the domain step before the first deploy from the pipeline: the deployment config on ${checkout!.branch} doesn't name the site's domain yet.`,
					]
				: []),
			...handoverItems(run, shown, checkout!.branch, await pipelineFiles(checkout!.workDir)),
			// A finished site's schedule is in its repository's config, which this run didn't build.
			...(plan.kind === "continue" && provisioning.report.missing.includes("schedule")
				? [
						"Run the deploy pipeline of the site's repository if its config names a schedule of its own: for a repo site, this command sets only the provider's default schedule.",
					]
				: []),
		].map((item) => redact(item));
		record(
			"handover",
			"done",
			"later deploys come from the repository's own pipeline; what it needs is listed with the result",
		);
		return { ...completed, repository: shown, handover };
	});
}

/**
 * Runs the provisioning steps of a `repo` site: its storage, its repository
 * from the template, a first build and deploy from that checkout, and the
 * list of what the operator sets up for later deploys. Each step looks for
 * its result first, so the same call finishes a run that stopped.
 */
export async function provisionRepoSite(
	fleet: LoadedFleet,
	site: FleetSite,
	options: ProvisionOptions,
): Promise<ProvisionedSite> {
	const env = options.env ?? process.env;
	const dryRun = options.dryRun === true;
	if (!site.repository) {
		throw new FleetUsageError(
			"REPOSITORY_REQUIRED",
			`"${site.key}" has the repo layout and names no \`repository\`. Add the URL of its repository to the entry.`,
		);
	}
	if (options.template !== undefined) {
		const problem = templateProblem(options.template);
		if (problem) throw new FleetUsageError("OPTION_INVALID", `--template ${problem}.`);
	}
	const passed = passedVariables(fleet, env, options.passEnv ?? []);
	requireCredentialsStayOut(fleet, "provision", env);
	const credentialNames = credentialVariables(fleet);
	const redact = createRedactor(credentialSecrets(fleet, env));
	for (const secret of passedSecrets(passed)) redact.add(secret);
	const hosts = requireRepositoryHosts(fleet, [site], "provision", { env });
	const { host } = hosts.get(site.key)!;

	const git = createGitRunner({ author: fleet.commitAuthor, withheld: credentialNames, redact });
	await requireGit(git, fleet, "the commits in the site's repository");

	const root = makeTemporaryDirectory("provision");
	try {
		const temporary = ownTemporaryVariables(root);
		const context = {
			env,
			fleetDir: join(root, "fleet"),
			processEnv: repositoryCodeEnvironment(process.env, temporary, credentialNames),
			redact,
		};
		const { provider, credentials } = requireProvider(fleet, "provision", {
			...context,
			dryRun,
			log: (line) => options.log?.(redact(line)),
		});
		const { provider: reader } = requireProvider(fleet, "provision", {
			...context,
			dryRun: true,
			log: () => {},
		});
		for (const credential of credentials) redact.add(credential);
		const providerCredentials: Record<string, string> = {};
		for (const name of provider.credentialEnv) {
			const value = env[name];
			if (value !== undefined) providerCredentials[name] = trimHttpWhitespace(value);
		}
		const spec = siteSpec(fleet, site);
		return await provisionSite({
			fleet,
			site,
			spec,
			provider,
			reader,
			env,
			redact,
			dryRun,
			setup: options,
			onStep: options.onStep,
			dependencies: options.dependencies ?? {},
			host,
			templateCredentials(template) {
				const origin = templateOrigin(template);
				const templateHost = fleet.repositoryHosts.find((candidate) => candidate.origin === origin);
				if (
					!templateHost ||
					templateHost.credentialEnv.some((name) => !trimHttpWhitespace(env[name] ?? ""))
				) {
					return undefined;
				}
				return templateHost.withContext({ env, withheld: credentialNames }).gitCredentials?.(spec);
			},
			git,
			templates: options.dependencies?.templates ?? gigetTemplates(git),
			template: options.template ?? site.template,
			namedTemplate: options.template,
			acceptRepository: options.acceptRepository === true,
			codeEnv: repositoryCodeEnvironment(process.env, { ...passed, ...temporary }, credentialNames),
			migrationEnv: repositoryCodeEnvironment(
				process.env,
				{ ...providerCredentials, ...temporary },
				credentialNames,
			),
			root,
		});
	} finally {
		await removeTree(root);
	}
}
