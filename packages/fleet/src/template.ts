import type { GitRunner } from "./git.js";
import type { GitCredentials } from "./repository-host.js";
import { LOOPBACK_HOSTS } from "./site-http.js";

/** The Git hosts giget downloads from, with the address Git reads each one's repositories at. */
const PROVIDERS: Record<string, { name: string; cloneUrl(repository: string): string }> = {
	github: { name: "github", cloneUrl: (repository) => `https://github.com/${repository}.git` },
	gh: { name: "github", cloneUrl: (repository) => `https://github.com/${repository}.git` },
	gitlab: { name: "gitlab", cloneUrl: (repository) => `https://gitlab.com/${repository}.git` },
	bitbucket: {
		name: "bitbucket",
		cloneUrl: (repository) => `https://bitbucket.org/${repository}.git`,
	},
	sourcehut: { name: "sourcehut", cloneUrl: (repository) => `https://git.sr.ht/~${repository}` },
};
const TEMPLATE_PATTERN =
	/^([a-z]+):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)((?:\/[A-Za-z0-9_.-]+)*)(?:#([A-Za-z0-9_./-]+))?$/;
const DOTS_PATTERN = /(?:^|\/)\.{1,2}(?:\/|$)/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DEFAULT_REF = "main";
/** The variables that point giget's download at another server than the provider's own. */
const DOWNLOAD_OVERRIDES: Record<string, string> = {
	github: "GIGET_GITHUB_URL",
	gitlab: "GIGET_GITLAB_URL",
};

/** The variable that would send a template's token to a server it isn't for, if one is set. */
function tokenLeak(template: TemplateRef): string | undefined {
	const name = DOWNLOAD_OVERRIDES[template.provider];
	const value = name ? process.env[name] : undefined;
	if (!name || !value) return undefined;
	try {
		return LOOPBACK_HOSTS.has(new URL(value).hostname) ? undefined : name;
	} catch {
		return name;
	}
}

/** A template as a site's entry names it. */
export interface TemplateRef {
	/** `github`, `gitlab`, `bitbucket` or `sourcehut`. */
	provider: string;
	/** `<owner>/<repo>` on that Git host. */
	repository: string;
	/** The directory of the template inside the repository, with a leading `/`, or empty. */
	directory: string;
	/** A branch, a tag or a commit. */
	ref: string;
}

/** Where a site's first commit came from: the template at one commit. */
export interface PinnedTemplate extends TemplateRef {
	commit: string;
}

/** Why `value` can't be a site's template, or `undefined` when it can. */
export function templateProblem(value: string): string | undefined {
	const match = TEMPLATE_PATTERN.exec(value);
	if (
		!match ||
		!Object.hasOwn(PROVIDERS, match[1]!) ||
		DOTS_PATTERN.test(`${match[2]}${match[3]}`)
	) {
		return "must name a template in a Git repository, such as github:<owner>/<repo>/<directory>#<ref>: a tarball's URL or a registry name has no commit the site could record";
	}
	return undefined;
}

export function parseTemplate(value: string): TemplateRef {
	const problem = templateProblem(value);
	if (problem) throw new TypeError(`The template ${problem}.`);
	const [, provider = "", repository = "", directory = "", ref] = TEMPLATE_PATTERN.exec(value)!;
	return { provider: PROVIDERS[provider]!.name, repository, directory, ref: ref ?? DEFAULT_REF };
}

/** The template as giget and the first commit's trailer name it, at one commit. */
export function formatTemplate(template: PinnedTemplate): string {
	return `${template.provider}:${template.repository}${template.directory}#${template.commit}`;
}

/** The origin of the Git host a template is on, such as `https://github.com`. */
export function templateOrigin(template: TemplateRef): string {
	return new URL(PROVIDERS[template.provider]!.cloneUrl(template.repository)).origin;
}

/**
 * Downloads templates. `credentials` are those of the fleet's repository host
 * for the template's Git host, for a template that isn't public.
 */
export interface TemplateSource {
	/** The commit the template's ref names right now. */
	resolve(template: TemplateRef, credentials?: GitCredentials): Promise<string>;
	/** Puts the template's files at `commit` into the empty directory `directory`. */
	download(
		template: PinnedTemplate,
		directory: string,
		credentials?: GitCredentials,
	): Promise<void>;
}

/**
 * Downloads templates with giget, as `create-emdash` does. The ref is
 * resolved with Git first, and giget then downloads that one commit, so what
 * was downloaded is what the site's first commit records.
 */
export function gigetTemplates(git: GitRunner): TemplateSource {
	return {
		async resolve(template, credentials) {
			if (COMMIT_PATTERN.test(template.ref)) return template.ref;
			const url = PROVIDERS[template.provider]!.cloneUrl(template.repository);
			const listed = await git.read(
				[
					"ls-remote",
					"--",
					url,
					`refs/heads/${template.ref}`,
					`refs/tags/${template.ref}`,
					`refs/tags/${template.ref}^{}`,
				],
				{ remote: { url, credentials } },
			);
			const refs = new Map<string, string>();
			for (const line of listed.split("\n")) {
				const [sha, name] = line.split("\t");
				if (sha && name && COMMIT_PATTERN.test(sha)) refs.set(name, sha);
			}
			const branch = refs.get(`refs/heads/${template.ref}`);
			const tag = refs.get(`refs/tags/${template.ref}^{}`) ?? refs.get(`refs/tags/${template.ref}`);
			if (branch && tag && branch !== tag) {
				throw new Error(
					`${template.provider}:${template.repository} has a branch and a tag named ${template.ref}, at different commits. Name the commit after \`#\` in the template: the branch is at ${branch}, the tag at ${tag}.`,
				);
			}
			const commit = branch ?? tag;
			if (!commit) {
				throw new Error(
					`${template.provider}:${template.repository} has no branch or tag ${template.ref}. Name one after \`#\` in the template.`,
				);
			}
			return commit;
		},
		async download(template, directory, credentials) {
			// giget takes this variable over the `auth` option.
			if (process.env.GIGET_AUTH !== undefined) {
				throw new Error(
					`GIGET_AUTH is set, so the download of ${template.provider}:${template.repository} would be signed with that variable's token, not with what the fleet's config lists for the host. Unset GIGET_AUTH, then run provision again.`,
				);
			}
			const override = credentials ? tokenLeak(template) : undefined;
			if (override) {
				throw new Error(
					`${override} is set, so the download of ${template.provider}:${template.repository} would send the repository host's token to that server. Unset ${override}, then run provision again.`,
				);
			}
			const { downloadTemplate } = await import("giget");
			await downloadTemplate(formatTemplate(template), {
				dir: directory,
				force: true,
				registry: false,
				...(credentials ? { auth: credentials.password } : {}),
			});
		},
	};
}
