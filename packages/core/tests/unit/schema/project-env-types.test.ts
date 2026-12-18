import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { generateProjectEnvTypes } from "../../../src/schema/project-env-types.js";

describe("generateProjectEnvTypes", () => {
	it("generates types when excluded sample content is invalid", async () => {
		const projectRoot = await mkdtemp(join(tmpdir(), "emdash-env-types-"));
		try {
			await mkdir(join(projectRoot, ".emdash"));
			await writeFile(
				join(projectRoot, ".emdash", "seed.json"),
				JSON.stringify({
					version: "1",
					collections: [
						{
							slug: "articles",
							label: "Articles",
							fields: [{ slug: "headline", label: "Headline", type: "string", required: true }],
						},
					],
					content: { articles: [{ id: "article-1", slug: "article-1", data: { headline: 123 } }] },
				}),
			);
			const types = await generateProjectEnvTypes(projectRoot);
			expect(types).toContain("export interface Article");
			expect(types).toContain("headline: string;");
			expect(types).toContain("articles: Article;");
		} finally {
			await rm(projectRoot, { recursive: true, force: true });
		}
	});
});
