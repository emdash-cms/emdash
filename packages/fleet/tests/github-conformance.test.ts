import { describeRepositoryHostConformance } from "../src/conformance/index.js";
import { createGitHubHost } from "../src/hosts/github.js";
import { FakeGitHub, GITHUB_TOKEN } from "./helpers/fake-github.js";

describeRepositoryHostConformance("GitHub, at the HTTP boundary", {
	async create() {
		const github = new FakeGitHub();
		return {
			host: createGitHubHost({}, { fetch: github.fetch }),
			env: { GITHUB_TOKEN },
			repositoryUrl: (name) => `https://github.com/example-agency/${name}`,
			createRepository: async (name, options) =>
				github.createRepository(`example-agency/${name}`, options),
			pushBranch: async (name, branch) => {
				github.pushBranch(`example-agency/${name}`, branch);
			},
			mergePullRequest: async (url) => github.mergePullRequest(url),
			closePullRequest: async (url) => github.closePullRequest(url),
		};
	},
});
