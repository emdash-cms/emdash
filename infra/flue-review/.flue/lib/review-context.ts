export const GENERATED_WORKER_TYPES_FILENAME = "worker-configuration.d.ts";
export const GENERATED_WORKER_TYPES_NOTICE =
	"(generated Worker types omitted from model review context)\n";
export const COMPILED_RELEASE_ACTION_PATH = "apps/release-action/dist/index.js";
export const COMPILED_RELEASE_ACTION_NOTICE =
	"(compiled release-action artifact changed; contents omitted from model review context)\n";

interface ReviewWorkspace {
	glob(pattern: string): Promise<Array<string | { path: string }>>;
	exists(path: string): Promise<boolean>;
	writeFile(path: string, content: string): Promise<void>;
}

export async function omitGeneratedWorkerTypes(
	workspace: ReviewWorkspace,
	repoDir: string,
): Promise<void> {
	const files = await workspace.glob(`${repoDir}/**/${GENERATED_WORKER_TYPES_FILENAME}`);
	await Promise.all(
		files.map((file) =>
			workspace.writeFile(
				typeof file === "string" ? file : file.path,
				GENERATED_WORKER_TYPES_NOTICE,
			),
		),
	);
}

export async function omitReviewArtifacts(
	workspace: ReviewWorkspace,
	repoDir: string,
): Promise<void> {
	await omitGeneratedWorkerTypes(workspace, repoDir);
	const compiledReleaseAction = `${repoDir}/${COMPILED_RELEASE_ACTION_PATH}`;
	if (await workspace.exists(compiledReleaseAction)) {
		await workspace.writeFile(compiledReleaseAction, COMPILED_RELEASE_ACTION_NOTICE);
	}
}

/**
 * Where the reviewer reads EmDash's review conventions. The PR head can change
 * any file in the checkout, so the conventions are copied here from the base
 * revision instead, at their repo-relative paths so relative links between
 * them still resolve.
 */
export const REVIEW_POLICY_DIR = "/policy";
/**
 * Repo-relative files copied into REVIEW_POLICY_DIR, one GitHub request each.
 * Files only, so the request count stays fixed for the evaluation runner's
 * rate-limit budget.
 */
export const REVIEW_POLICY_PATHS = [
	"AGENTS.md",
	"CONTRIBUTING.md",
	"AI_POLICY.md",
	".changeset/README.md",
	"docs/src/content/docs/contributing/docs-style-guide.mdx",
	"skills/writing-emdash-docs/SKILL.md",
	"skills/writing-emdash-docs/references/anti-slop.md",
	"skills/writing-emdash-docs/references/docs-practice.md",
] as const;

interface PolicyWorkspace {
	rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
	writeFile(path: string, content: string): Promise<void>;
}

/** Replaces REVIEW_POLICY_DIR with `files`, keyed by repo-relative path. */
export async function writeReviewPolicy(
	workspace: PolicyWorkspace,
	files: ReadonlyMap<string, string>,
): Promise<void> {
	await workspace.rm(REVIEW_POLICY_DIR, { recursive: true, force: true });
	await workspace.mkdir(REVIEW_POLICY_DIR, { recursive: true });
	for (const [path, content] of files) {
		const target = `${REVIEW_POLICY_DIR}/${path}`;
		await workspace.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
		await workspace.writeFile(target, content);
	}
}
