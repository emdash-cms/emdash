import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { useRepoCliFleet } from "./helpers/cli-repo-fleet.js";

const DIST = new URL("../dist/", import.meta.url);

describe("emdash-fleet status and adopt for a repo site", { timeout: 30_000 }, () => {
	const repo = useRepoCliFleet();

	it("shows a repo site's open update pull request in status once the host's token is set", async () => {
		const url = await repo.openPullRequest();
		await repo.git.setChecks(url, "passing");

		const withToken = await repo.run(["status"]);
		const without = await repo.fleet.run(["status"]);

		expect(withToken.stdout).toMatch(/KEY\s+VERSION.*PULL REQUEST\s+NOTE/);
		expect(withToken.stdout).toMatch(/harbour\s.*open, checks passing/);
		expect(withToken.stdout).toMatch(/bakery\s.*\s-\s/);
		expect(withToken.stdout).toContain(`Open update pull requests:\n  harbour: ${url}`);
		expect(without.stdout).not.toContain("PULL REQUEST");
		expect(without.stdout).not.toContain(url);
		expect(without.code).toBe(withToken.code);
	});

	it("exits with code 2 and prints no table when the repository host's token is set but empty", async () => {
		const result = await repo.run(["status"], { LOCAL_HOST_TOKEN: "" });

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("LOCAL_HOST_TOKEN is set but empty");
	});

	it("shows in status that a repository host refused its token, and exits with 3", async () => {
		await writeFile(
			join(repo.fleet.dir, "fleet.config.ts"),
			`import { defineFleet, RepositoryHostError } from ${JSON.stringify(new URL("index.mjs", DIST).href)};

const host = {
	name: "Example Git",
	origin: "https://git.example.com",
	credentialEnv: [],
	withContext() {
		return host;
	},
	async findRepository() {
		return null;
	},
	async pullRequest() {
		throw new RepositoryHostError("CREDENTIAL_REFUSED", "Example Git refused the token it was given");
	},
};

export default defineFleet({
	name: "agency",
	repositoryHosts: [host],
	defaults: { layout: "repo" },
	sites: {
		harbour: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: "https://git.example.com/agency/harbour.git" },
	},
});
`,
		);

		const result = await repo.run(["status"]);

		expect(result.code).toBe(3);
		expect(result.stdout).toMatch(/harbour\s.*Example Git refused the token it was given/);
	});

	it("says none in status for a repo site without an open update pull request", async () => {
		const result = await repo.run(["status", "--site", "harbour"]);

		expect(result.stdout).toMatch(/harbour\s.*\snone\s/);
		expect(result.stdout).not.toContain("Open update pull requests:");
	});

	it("checks a repo site's repository in adopt, without a provider's credential", async () => {
		const found = await repo.run(["adopt", "harbour"], { LOCAL_PLATFORM_TOKEN: undefined });
		const blank = await repo.run(["adopt", "harbour"], { LOCAL_PLATFORM_TOKEN: "" });
		await repo.git.createRepository("agency/empty");
		repo.repository = repo.git.url("agency/empty");
		await repo.writeConfig();
		const empty = await repo.run(["adopt", "harbour"]);

		expect(found.code).toBe(0);
		expect(found.stderr).toContain(
			`emdash-fleet: harbour: repository done: found ${repo.git.url("agency/harbour")}; update pull requests go to main`,
		);
		expect(blank.code).toBe(2);
		expect(blank.stderr).toContain("LOCAL_PLATFORM_TOKEN is set but empty");
		expect(empty.code).toBe(1);
		expect(empty.stdout).toMatch(/harbour\s+failed\s.*has no commit yet/);
	});
});
