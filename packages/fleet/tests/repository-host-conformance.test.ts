import {
	describeRepositoryHostConformance,
	LocalGitHost,
	localRepositoryHost,
} from "../src/conformance/index.js";
import { git } from "../src/hosts/git.js";

describeRepositoryHostConformance("local repository host", {
	async create(root) {
		const platform = new LocalGitHost(root);
		return {
			host: localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] }),
			env: { LOCAL_HOST_TOKEN: "local-host-token" },
			repositoryUrl: (name) => platform.url(`agency/${name}`),
			createRepository: (name, options) =>
				platform.createRepository(
					`agency/${name}`,
					options?.empty ? undefined : { "README.md": "x\n" },
				),
			pushBranch: async (name, branch) => {
				await platform.commit(`agency/${name}`, branch, { "update.txt": "x\n" }, "An update");
			},
			commit: async (name, message) => {
				await platform.commit(`agency/${name}`, "main", { "by-hand.txt": "x\n" }, message);
			},
			commitMessages: async (name) =>
				(await platform.commits(`agency/${name}`, "main")).map((commit) => commit.message),
			mergePullRequest: (url) => platform.mergePullRequest(url),
			closePullRequest: (url) => platform.closePullRequest(url),
		};
	},
});

describeRepositoryHostConformance("plain Git host", {
	async create(root) {
		const platform = new LocalGitHost(root);
		return {
			host: git(),
			env: {},
			repositoryUrl: (name) => platform.directory(name),
			createRepository: (name, options) =>
				platform.createRepository(name, options?.empty ? undefined : { "README.md": "x\n" }),
			pushBranch: async (name, branch) => {
				await platform.commit(name, branch, { "update.txt": "x\n" }, "An update");
			},
			commit: async (name, message) => {
				await platform.commit(name, "main", { "by-hand.txt": "x\n" }, message);
			},
			commitMessages: async (name) =>
				(await platform.commits(name, "main")).map((commit) => commit.message),
		};
	},
});
