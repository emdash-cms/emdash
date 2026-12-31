/**
 * Where a repository keeps a pipeline that a Git host or a CI service starts
 * by itself, from the repository's root: a file, or a directory of them.
 */
export const PIPELINE_PATHS: readonly string[] = [
	".github/workflows",
	".gitlab-ci.yml",
	".forgejo/workflows",
	".gitea/workflows",
	"bitbucket-pipelines.yml",
	".circleci",
	".woodpecker",
	".woodpecker.yml",
	".woodpecker.yaml",
	"azure-pipelines.yml",
	"azure-pipelines.yaml",
	"Jenkinsfile",
	".build.yml",
	".builds",
	".travis.yml",
	".drone.yml",
	".buildkite",
	".cirrus.yml",
	"appveyor.yml",
	".appveyor.yml",
	".semaphore",
	"buildspec.yml",
	"cloudbuild.yaml",
];

// What a pipeline runs without being one: a repository's own actions, the
// parts a pipeline includes, and the build settings of a deploy service.
const PIPELINE_PARTS: readonly string[] = [
	".github/actions",
	".forgejo/actions",
	".gitea/actions",
	".gitlab/ci",
	"netlify.toml",
	"vercel.json",
];

/** Whether a path from the repository's root is a pipeline, or a file that a pipeline runs. */
export function isPipelineFile(path: string): boolean {
	return [...PIPELINE_PATHS, ...PIPELINE_PARTS].some(
		(known) => path === known || path.startsWith(`${known}/`),
	);
}
