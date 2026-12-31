import { delimiter } from "node:path";

import { describe, expect, it } from "vitest";

import {
	gitEnvironment,
	passedVariables,
	repositoryCodeEnvironment,
	requireCredentialsStayOut,
} from "../src/child-env.js";
import { resolveFleetConfig } from "../src/config.js";

const SOURCE = {
	PATH: "/usr/bin",
	HOME: "/home/operator",
	LANG: "de_DE.UTF-8",
	LC_ALL: "de_DE.UTF-8",
	LC_FLEET_TOKEN: "a-token-in-a-variable-named-like-a-locale",
	https_proxy: "http://proxy.example.com:3128",
	NODE_EXTRA_CA_CERTS: "/etc/ssl/corp.pem",
	GITHUB_TOKEN: "ghp_a",
	GH_TOKEN: "ghp_b",
	CLOUDFLARE_API_TOKEN: "cf",
	AWS_SECRET_ACCESS_KEY: "aws",
	NPM_TOKEN: "npm",
	NODE_AUTH_TOKEN: "npm2",
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc",
	ACTIONS_RUNTIME_TOKEN: "runtime",
	SSH_AUTH_SOCK: "/tmp/agent.sock",
	GIT_ASKPASS: "/usr/bin/askpass",
	NODE_OPTIONS: "--require /tmp/x.js",
	npm_config__authToken: "npm3",
	CI: "true",
	GITHUB_ACTIONS: "true",
	UNSET: undefined,
};

describe("the environment of a repository's code", () => {
	it("holds where programs, the home directory, the locale, proxies and certificates are, and nothing else", () => {
		expect(repositoryCodeEnvironment(SOURCE)).toEqual({
			PATH: "/usr/bin",
			HOME: "/home/operator",
			LANG: "de_DE.UTF-8",
			LC_ALL: "de_DE.UTF-8",
			https_proxy: "http://proxy.example.com:3128",
			NODE_EXTRA_CA_CERTS: "/etc/ssl/corp.pem",
		});
	});

	it("adds what the caller names", () => {
		expect(repositoryCodeEnvironment({ PATH: "/usr/bin" }, { NPM_TOKEN: "npm" })).toEqual({
			PATH: "/usr/bin",
			NPM_TOKEN: "npm",
		});
	});

	it("leaves a listed variable out when the caller withholds its name, in any case", () => {
		expect(repositoryCodeEnvironment(SOURCE, {}, ["LC_ALL", "HTTPS_PROXY"])).toEqual({
			PATH: "/usr/bin",
			HOME: "/home/operator",
			LANG: "de_DE.UTF-8",
			NODE_EXTRA_CA_CERTS: "/etc/ssl/corp.pem",
		});
	});
});

describe("Git's environment", () => {
	it("gets the SSH agent only for a command that talks to a server", () => {
		expect(gitEnvironment(SOURCE)).not.toHaveProperty("SSH_AUTH_SOCK");
		expect(gitEnvironment(SOURCE, {}, { remote: true }).SSH_AUTH_SOCK).toBe("/tmp/agent.sock");
	});

	it("leaves out the names the caller withholds, also those only Git gets", () => {
		const env = gitEnvironment(SOURCE, {}, { remote: true, withheld: ["LC_ALL", "ssh_auth_sock"] });

		expect(env).not.toHaveProperty("LC_ALL");
		expect(env).not.toHaveProperty("SSH_AUTH_SOCK");
		expect(env.LANG).toBe("de_DE.UTF-8");
	});

	it("keeps only the absolute entries of PATH, which a repository's code gets whole", () => {
		const path = ["./node_modules/.bin", "/usr/bin", "", "bin", "/bin"].join(delimiter);

		expect(gitEnvironment({ PATH: path }).PATH).toBe(["/usr/bin", "/bin"].join(delimiter));
		expect(repositoryCodeEnvironment({ PATH: path }).PATH).toBe(path);
	});

	it("never holds a token or a program that asks for a password", () => {
		const env = gitEnvironment(SOURCE, {}, { remote: true });

		expect(Object.keys(env).toSorted()).toEqual([
			"HOME",
			"LANG",
			"LC_ALL",
			"NODE_EXTRA_CA_CERTS",
			"PATH",
			"SSH_AUTH_SOCK",
			"https_proxy",
		]);
	});
});

describe("a credential in a variable that a repository's code gets", () => {
	const fleet = resolveFleetConfig({ name: "agency", sites: {} }, "/fleet/fleet.config.ts");
	const TOKEN = "emdash/token+4b8d2e6f10==";

	it.each([
		["as it is", TOKEN],
		["percent-encoded", encodeURIComponent(TOKEN)],
		["as it is beside a malformed escape", `${TOKEN}%zz`],
	])("stops the command when it stands there %s", (_case, password) => {
		const source = { HTTPS_PROXY: `http://ci:${password}@proxy.example.com:3128` };

		expect(() =>
			requireCredentialsStayOut(fleet, "update", { EMDASH_TOKEN: TOKEN }, source),
		).toThrow("HTTPS_PROXY holds the value of EMDASH_TOKEN");
	});

	it("stops the command when it names EMDASH_HEADERS to pass on", () => {
		const env = { EMDASH_HEADERS: "CF-Access-Client-Secret: access-secret-6b1e9d3f7a" };

		expect(() => passedVariables(fleet, env, ["EMDASH_HEADERS"])).toThrow(
			"EMDASH_HEADERS holds one of the fleet's credentials",
		);
	});
});
