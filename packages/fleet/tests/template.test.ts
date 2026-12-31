import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig, FleetConfigError } from "../src/config.js";
import { localGit } from "../src/conformance/local-repository-host.js";
import { createGitRunner, type GitRemote } from "../src/git.js";
import { createRedactor } from "../src/redact.js";
import {
	formatTemplate,
	gigetTemplates,
	parseTemplate,
	templateProblem,
	type TemplateSource,
} from "../src/template.js";
import { serveTemplates, type TemplateServer } from "./helpers/template-server.js";

const REPOSITORY = "example-agency/templates";

describe("a site's template", () => {
	it.each([
		["github:emdash-cms/templates/starter-cloudflare", "github", "/starter-cloudflare", "main"],
		["gh:emdash-cms/templates", "github", "", "main"],
		["gitlab:studio/starters/blog/minimal#v2.1", "gitlab", "/blog/minimal", "v2.1"],
		["bitbucket:studio/starters#release/2026", "bitbucket", "", "release/2026"],
		["sourcehut:studio/starters#main", "sourcehut", "", "main"],
	])("reads %s", (value, provider, directory, ref) => {
		expect(templateProblem(value)).toBeUndefined();
		expect(parseTemplate(value)).toMatchObject({ provider, directory, ref });
	});

	it.each([
		"https://example.com/site.tar.gz",
		"emdash-cms/templates/starter",
		"starter",
		"npm:create-emdash",
		"github:emdash-cms",
		"github:emdash-cms/templates/../../other",
		"github:emdash-cms/templates#",
		"github:emdash-cms/templates --upload-pack=x",
		"constructor:emdash-cms/templates",
		"",
	])("refuses %j, which names no commit of a Git repository", (value) => {
		expect(templateProblem(value)).toContain("must name a template in a Git repository");
		expect(() => parseTemplate(value)).toThrow(TypeError);
	});

	it("is checked when the config loads, in an entry and in defaults", () => {
		const load = (config: Record<string, unknown>) =>
			resolveFleetConfig({ name: "agency", sites: {}, ...config }, "/fleet/fleet.config.ts");
		const site = { layout: "repo", url: "https://harbour.example.com" };

		expect(() => load({ sites: { harbour: { ...site, template: "starter" } } })).toThrow(
			FleetConfigError,
		);
		expect(() => load({ defaults: { template: "https://example.com/x.tgz" } })).toThrow(
			/defaults\.template: must name a template in a Git repository/,
		);
		const fleet = load({
			defaults: { template: "github:agency/templates/site" },
			sites: { harbour: site, lantern: { ...site, template: "github:agency/other#v1" } },
		});
		expect(fleet.sites.map((entry) => entry.template)).toEqual([
			"github:agency/templates/site",
			"github:agency/other#v1",
		]);
	});
});

describe("downloading a template with giget", () => {
	let root: string;
	let server: TemplateServer;
	let templates: TemplateSource;
	let tagged: string;
	let newest: string;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-template-test-")));
		server = await serveTemplates(root);
		await server.git.createRepository(REPOSITORY, {
			"site/package.json": '{"name":"template-site"}\n',
			"site/src/pages/index.astro": "<h1>First</h1>\n",
			"docs/README.md": "Not part of the template.\n",
		});
		await server.tag(REPOSITORY, "v1");
		tagged = await server.commit(REPOSITORY, "v1");
		await server.git.commit(
			REPOSITORY,
			"main",
			{ "site/src/pages/index.astro": "<h1>Second</h1>\n" },
			"Change the home page",
		);
		newest = await server.commit(REPOSITORY, "main");
		for (const [name, value] of Object.entries(server.env)) vi.stubEnv(name, value);
		templates = gigetTemplates(createGitRunner({ redact: createRedactor() }));
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await server.close();
		await rm(root, { recursive: true, force: true });
	});

	it("resolves a branch, a tag and a commit to the commit they name", async () => {
		const template = (ref: string) => parseTemplate(`github:${REPOSITORY}/site#${ref}`);

		expect(tagged).not.toBe(newest);
		expect(await templates.resolve(parseTemplate(`github:${REPOSITORY}/site`))).toBe(newest);
		expect(await templates.resolve(template("v1"))).toBe(tagged);
		expect(await templates.resolve(template(tagged))).toBe(tagged);
	});

	it("stops at a name that a branch and a tag have, at different commits", async () => {
		await localGit([
			"--git-dir",
			server.git.directory(REPOSITORY),
			"update-ref",
			"refs/heads/v1",
			newest,
		]);

		await expect(templates.resolve(parseTemplate(`github:${REPOSITORY}#v1`))).rejects.toThrow(
			`the branch is at ${newest}, the tag at ${tagged}`,
		);
	});

	it("resolves a name that a branch and a tag have at the same commit", async () => {
		await localGit([
			"--git-dir",
			server.git.directory(REPOSITORY),
			"update-ref",
			"refs/heads/v1",
			tagged,
		]);

		expect(await templates.resolve(parseTemplate(`github:${REPOSITORY}#v1`))).toBe(tagged);
	});

	it("stops at a ref the template's repository doesn't have", async () => {
		await expect(templates.resolve(parseTemplate(`github:${REPOSITORY}#v9`))).rejects.toThrow(
			`github:${REPOSITORY} has no branch or tag v9`,
		);
	});

	it("downloads the template's directory at exactly the resolved commit", async () => {
		const template = parseTemplate(`github:${REPOSITORY}/site#v1`);
		const pinned = { ...template, commit: await templates.resolve(template) };
		await server.git.commit(
			REPOSITORY,
			"main",
			{ "site/src/pages/index.astro": "<h1>Third</h1>\n" },
			"Change it again",
		);
		const directory = join(root, "checkout");

		await templates.download(pinned, directory);

		expect(formatTemplate(pinned)).toBe(`github:${REPOSITORY}/site#${tagged}`);
		expect(await readFile(join(directory, "src/pages/index.astro"), "utf8")).toBe(
			"<h1>First</h1>\n",
		);
		expect((await readdir(directory)).toSorted()).toEqual(["package.json", "src"]);
		expect(existsSync(join(directory, "docs"))).toBe(false);
		expect(server.paths).toContain(`/repos/${REPOSITORY}/tarball/${tagged}`);
	});

	it("signs in to a template that isn't public with the Git host's credentials", async () => {
		const token = "github_pat_11TEMPLATETOKEN0a1b2c3d";
		const guarded = await serveTemplates(join(root, "private"), { token });
		try {
			await guarded.git.createRepository(REPOSITORY, { "site/package.json": "{}\n" });
			for (const [name, value] of Object.entries(guarded.env)) vi.stubEnv(name, value);
			const git = createGitRunner({ redact: createRedactor() });
			const remotes: (GitRemote | undefined)[] = [];
			const source = gigetTemplates({
				run: git.run,
				read(args, command) {
					remotes.push(command?.remote);
					return git.read(args, command);
				},
			});
			const template = parseTemplate(`github:${REPOSITORY}/site`);
			const credentials = { username: "x-access-token", password: token };

			const commit = await source.resolve(template, credentials);
			await expect(
				source.download({ ...template, commit }, join(root, "refused")),
			).rejects.toThrow();
			await source.download({ ...template, commit }, join(root, "allowed"), credentials);

			expect(remotes).toEqual([{ url: `https://github.com/${REPOSITORY}.git`, credentials }]);
			expect(existsSync(join(root, "allowed", "package.json"))).toBe(true);
			expect(existsSync(join(root, "refused", "package.json"))).toBe(false);
		} finally {
			await guarded.close();
		}
	});

	it("keeps the token when a variable points the download at another server", async () => {
		vi.stubEnv("GIGET_GITHUB_URL", "https://mirror.example.com/api");
		const template = { ...parseTemplate(`github:${REPOSITORY}/site`), commit: newest };
		const credentials = { username: "x-access-token", password: "github_pat_11TEMPLATETOKEN" };

		const error: unknown = await templates
			.download(template, join(root, "mirrored"), credentials)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("Unset GIGET_GITHUB_URL");
		expect((error as Error).message).not.toContain(credentials.password);
		expect(existsSync(join(root, "mirrored"))).toBe(false);
	});

	it.each([
		[
			"in place of the repository host's token",
			{ username: "x-access-token", password: "github_pat_11TEMPLATETOKEN" },
		],
		["for a template the config lists no token for", undefined],
	])("downloads nothing while GIGET_AUTH would sign the request %s", async (_case, credentials) => {
		const own = "github_pat_11OPERATORSOWN";
		vi.stubEnv("GIGET_AUTH", own);
		const template = { ...parseTemplate(`github:${REPOSITORY}/site`), commit: newest };

		const error: unknown = await templates
			.download(template, join(root, "signed"), credentials)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("Unset GIGET_AUTH");
		expect((error as Error).message).not.toContain(own);
		expect(existsSync(join(root, "signed"))).toBe(false);
	});
});
