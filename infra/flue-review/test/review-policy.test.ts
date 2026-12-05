import { createMemoryStateBackend } from "@cloudflare/shell";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchRepositoryFiles } from "../.flue/lib/github.js";
import { REVIEW_POLICY_DIR, writeReviewPolicy } from "../.flue/lib/review-context.js";

const BASE_SHA = "b332bee1aa502a42ffef104b1517f6dc5b84ce76";
const CONTENTS = "https://api.github.com/repos/emdash-cms/emdash/contents";

function file(path: string, text: string) {
	return { type: "file", path, encoding: "base64", content: btoa(text) };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("fetchRepositoryFiles", () => {
	it("reads files and directories at the given ref and skips missing paths", async () => {
		const responses: Record<string, Response> = {
			[`${CONTENTS}/AGENTS.md?ref=${BASE_SHA}`]: Response.json(file("AGENTS.md", "Base rules.\n")),
			[`${CONTENTS}/.changeset/README.md?ref=${BASE_SHA}`]: new Response("Not Found", {
				status: 404,
			}),
			[`${CONTENTS}/skills/docs?ref=${BASE_SHA}`]: Response.json([
				{ type: "file", path: "skills/docs/SKILL.md" },
				{ type: "dir", path: "skills/docs/references" },
				{ type: "symlink", path: "skills/docs/link" },
			]),
			[`${CONTENTS}/skills/docs/SKILL.md?ref=${BASE_SHA}`]: Response.json(
				file("skills/docs/SKILL.md", "Skill body."),
			),
			[`${CONTENTS}/skills/docs/references?ref=${BASE_SHA}`]: Response.json([
				{ type: "file", path: "skills/docs/references/style.md" },
			]),
			[`${CONTENTS}/skills/docs/references/style.md?ref=${BASE_SHA}`]: Response.json(
				file("skills/docs/references/style.md", "Style."),
			),
		};
		const fetchMock = vi.fn<typeof fetch>(async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const response = responses[url];
			if (!response) throw new Error(`unexpected request ${url}`);
			return response;
		});
		vi.stubGlobal("fetch", fetchMock);

		const files = await fetchRepositoryFiles("emdash-cms", "emdash", BASE_SHA, [
			"AGENTS.md",
			".changeset/README.md",
			"skills/docs",
		]);

		expect(Object.fromEntries(files)).toEqual({
			"AGENTS.md": "Base rules.\n",
			"skills/docs/SKILL.md": "Skill body.",
			"skills/docs/references/style.md": "Style.",
		});
	});

	it("fails when GitHub cannot return the contents", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(new Response("unavailable", { status: 503 })),
		);

		await expect(
			fetchRepositoryFiles("emdash-cms", "emdash", BASE_SHA, ["AGENTS.md"]),
		).rejects.toThrow("repository contents request failed: 503");
	});
});

describe("writeReviewPolicy", () => {
	it("replaces the policy directory and leaves the checkout alone", async () => {
		const backend = createMemoryStateBackend({
			files: {
				"/repo/AGENTS.md": "Head rules.\n",
				[`${REVIEW_POLICY_DIR}/AGENTS.md`]: "Older base rules.\n",
				[`${REVIEW_POLICY_DIR}/skills/docs/removed.md`]: "Removed since.\n",
			},
		});

		await writeReviewPolicy(
			backend,
			new Map([
				["AGENTS.md", "Base rules.\n"],
				["skills/docs/SKILL.md", "Skill body."],
			]),
		);

		expect(await backend.readFile(`${REVIEW_POLICY_DIR}/AGENTS.md`)).toBe("Base rules.\n");
		expect(await backend.readFile(`${REVIEW_POLICY_DIR}/skills/docs/SKILL.md`)).toBe("Skill body.");
		expect(await backend.exists(`${REVIEW_POLICY_DIR}/skills/docs/removed.md`)).toBe(false);
		expect(await backend.readFile("/repo/AGENTS.md")).toBe("Head rules.\n");
	});
});
