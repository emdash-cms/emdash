import { describe, expect, it } from "vitest";

import { repositoryUrlsMatch } from "../src/repository.js";

const repository = "https://github.com/Owner/Repo";

describe("repository URL identity", () => {
	it.each([
		["https://GITHUB.COM/owner/repo/", true],
		["https://github.com/other/repo", false],
		["https://github.com/owner/other", false],
		["https://github.com.evil.test/owner/repo", false],
		["http://github.com/owner/repo", false],
		["https://user@github.com/owner/repo", false],
		["https://github.com/owner/repo?query=1", false],
		["https://github.com/owner/repo#fragment", false],
	])("compares %s to a GitHub repository as %s", (candidate, expected) => {
		expect(repositoryUrlsMatch(repository, candidate)).toBe(expected);
		expect(repositoryUrlsMatch(candidate, repository)).toBe(expected);
	});

	it("does not equate two unsafe URLs", () => {
		expect(repositoryUrlsMatch("not a URL", "not a URL")).toBe(false);
	});

	it("preserves case sensitivity outside a GitHub repository identity", () => {
		for (const url of ["https://git.example/Owner/Repo", `${repository}/tree/Main`]) {
			expect(repositoryUrlsMatch(url, url)).toBe(true);
			expect(repositoryUrlsMatch(url, url.toLowerCase())).toBe(false);
		}
	});
});
