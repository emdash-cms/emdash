import { afterEach, describe, expect, it, vi } from "vitest";

import {
	executeWxrImport,
	rewriteContentUrls,
	executeWpPluginImport,
	type ImportResult,
} from "../../src/lib/api/import.js";

function result(overrides: Partial<ImportResult> = {}): ImportResult {
	return {
		success: true,
		imported: 0,
		skipped: 0,
		errors: [],
		byCollection: {},
		...overrides,
	};
}

function response(data: unknown): Response {
	return Response.json({ success: true, data });
}

function requestBody(init?: RequestInit) {
	if (typeof init?.body !== "string") throw new Error("Expected JSON body");
	return JSON.parse(init.body);
}

describe("executeWxrImport", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("drives every phase and aggregates content, password-protected, taxonomy, and section results", async () => {
		const cursor = {
			offset: 0,
			source: "a".repeat(64),
			taxonomiesReady: true as const,
		};
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				response({
					success: true,
					done: true,
					cursor,
					chunk: { translationGroups: {} },
					result: result({
						taxonomies: {
							termsCreated: { category: 2 },
							termsReused: {},
							assignments: 0,
							missingTaxonomies: [],
						},
					}),
				}),
			)
			.mockResolvedValueOnce(
				response({
					success: true,
					done: false,
					cursor: { ...cursor, offset: 30 },
					chunk: { translationGroups: { group: "entry-1" } },
					result: result({
						imported: 30,
						rewriteTokens: ["first"],
						byCollection: { posts: 30 },
						passwordProtected: [{ id: "entry-2", collection: "posts", title: "Members only" }],
						taxonomies: {
							termsCreated: {},
							termsReused: {},
							assignments: 8,
							missingTaxonomies: [],
						},
					}),
				}),
			)
			.mockResolvedValueOnce(
				response({
					success: true,
					done: true,
					cursor: { ...cursor, offset: 35 },
					chunk: { translationGroups: { group: "entry-1" } },
					result: result({
						imported: 5,
						rewriteTokens: ["second"],
						byCollection: { posts: 5 },
						passwordProtected: [{ id: "entry-31", collection: "posts", title: "Coming soon" }],
					}),
				}),
			)
			.mockResolvedValueOnce(
				response({
					success: true,
					done: true,
					result: result({ sections: { created: 1, skipped: 0 } }),
				}),
			);

		const phases: string[] = [];
		const imported = await executeWxrImport(
			new File(["<rss />"], "export.xml", { type: "text/xml" }),
			{
				postTypeMappings: { post: { collection: "posts", enabled: true } },
				skipExisting: true,
			},
			(progress) => phases.push(progress.phase),
		);

		expect(imported).toMatchObject({
			success: true,
			imported: 35,
			rewriteTokens: ["first", "second"],
			byCollection: { posts: 35 },
			passwordProtected: [
				{ id: "entry-2", collection: "posts", title: "Members only" },
				{ id: "entry-31", collection: "posts", title: "Coming soon" },
			],
			sections: { created: 1, skipped: 0 },
			taxonomies: {
				termsCreated: { category: 2 },
				assignments: 8,
			},
		});
		expect(phases).toEqual(["taxonomy", "content", "content", "sections"]);
		expect(fetch).toHaveBeenCalledTimes(4);
		const requestPhases = fetch.mock.calls.map(([, init]) => {
			const body = init?.body;
			expect(body).toBeInstanceOf(FormData);
			return (body as FormData).get("phase");
		});
		expect(requestPhases).toEqual(["taxonomy", "content", "content", "finalize"]);
	});

	it("batches metadata requests, refreshes proofs, and runs one final pass", async () => {
		const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			const body = requestBody(init) as { metadataOnly?: boolean; rewriteTokens?: string[] };
			return response({
				updated: body.metadataOnly ? 1 : 4,
				byCollection: { posts: 1 },
				urlsRewritten: body.metadataOnly ? 2 : 3,
				errors: [],
				...(body.metadataOnly
					? { rewriteTokens: body.rewriteTokens?.map((token) => `fresh-${token}`) }
					: {}),
			});
		});
		const tokens = ["a", "b", "c"];
		const rewriteBatchId = "11111111-1111-4111-8111-111111111111";
		const rewritten = await rewriteContentUrls({}, undefined, tokens, undefined, rewriteBatchId);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(rewritten).toMatchObject({
			updated: 5,
			urlsRewritten: 5,
			rewriteTokens: ["fresh-a", "fresh-b", "fresh-c"],
		});
		const bodies = fetch.mock.calls.map(([, init]) => requestBody(init));
		expect(bodies[0]).toMatchObject({
			metadataOnly: true,
			rewriteTokens: tokens,
			rewriteBatchId,
		});
		expect(bodies[1]).toEqual({ urlMap: {}, rewriteBatchId });
	});

	it("returns zero work without a request for an empty batch-only rewrite", async () => {
		const fetch = vi.spyOn(globalThis, "fetch");
		await expect(
			rewriteContentUrls({}, undefined, [], undefined, undefined, { batchOnly: true }),
		).resolves.toEqual({
			updated: 0,
			byCollection: {},
			urlsRewritten: 0,
			errors: [],
			rewriteTokens: [],
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("sends unambiguous attachment IDs only on scoped rewrite requests", async () => {
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () =>
				response({ updated: 0, byCollection: {}, urlsRewritten: 0, errors: [] }),
			);
		const photo = { wpId: 20, originalUrl: "a.jpg", newUrl: "local-a", mediaId: "a" };
		await rewriteContentUrls(
			{ "a.jpg": "local-a", "b.jpg": "local-b" },
			undefined,
			["token"],
			undefined,
			"11111111-1111-4111-8111-111111111111",
			{
				imported: [
					photo,
					{ ...photo, wpId: undefined },
					{ ...photo, wpId: 21 },
					{ ...photo, wpId: 21, originalUrl: "b.jpg", newUrl: "local-b", mediaId: "b" },
					{ ...photo, wpId: 22, newUrl: "wrong" },
				],
			},
		);
		expect(requestBody(fetch.mock.calls[0]?.[1])).toMatchObject({ metadataOnly: true });
		expect(requestBody(fetch.mock.calls[0]?.[1]).attachmentSources).toEqual({ "20": "a.jpg" });
		expect(requestBody(fetch.mock.calls[1]?.[1])).not.toHaveProperty("attachmentSources");
	});

	it("runs scoped metadata batches and returns refreshed tokens without a legacy pass", async () => {
		const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			response({
				updated: 2,
				byCollection: { posts: 2 },
				urlsRewritten: 3,
				errors: [],
				rewriteTokens: ["fresh-a", "fresh-b"],
			}),
		);
		const rewritten = await rewriteContentUrls(
			{},
			["posts"],
			["a", "b"],
			undefined,
			"11111111-1111-4111-8111-111111111111",
			{ batchOnly: true },
		);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(requestBody(fetch.mock.calls[0]?.[1])).toMatchObject({
			collections: ["posts"],
			rewriteTokens: ["a", "b"],
			metadataOnly: true,
			rewriteBatchId: "11111111-1111-4111-8111-111111111111",
		});
		expect(rewritten).toMatchObject({
			updated: 2,
			urlsRewritten: 3,
			byCollection: { posts: 2 },
			rewriteTokens: ["fresh-a", "fresh-b"],
		});
	});

	it("retains batch-only metadata failures without an unscoped fallback", async () => {
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValueOnce(new Error("metadata unavailable"));
		const rewritten = await rewriteContentUrls({}, undefined, ["a"], undefined, undefined, {
			batchOnly: true,
		});
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(rewritten).toMatchObject({
			errors: [{ collection: "*", id: "*", error: "metadata unavailable" }],
			rewriteTokens: ["a"],
		});
	});

	it("replaces the entire consumed batch when the server revokes its scopes", async () => {
		vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				response({
					updated: 0,
					byCollection: {},
					urlsRewritten: 0,
					errors: [{ collection: "*", id: "*", error: "Expired scope" }],
					rewriteTokens: [],
				}),
			)
			.mockResolvedValueOnce(
				response({ updated: 0, byCollection: {}, urlsRewritten: 0, errors: [] }),
			);
		const progress = vi.fn();
		const rewritten = await rewriteContentUrls({}, undefined, ["a", "b", "c", "d"], progress);
		expect(progress).toHaveBeenCalledExactlyOnceWith(["a", "b", "c", "d"], []);
		expect(rewritten.rewriteTokens).toEqual([]);
		expect(rewritten.errors).toHaveLength(1);
	});

	it("retains failed metadata batches and reports only acknowledged progress", async () => {
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				response({
					updated: 1,
					byCollection: {},
					urlsRewritten: 1,
					errors: [],
					rewriteTokens: ["fresh-a", "fresh-b", "fresh-c", "fresh-d"],
				}),
			)
			.mockRejectedValueOnce(new Error("metadata unavailable"))
			.mockResolvedValueOnce(
				response({
					updated: 1,
					byCollection: {},
					urlsRewritten: 1,
					errors: [],
					rewriteTokens: ["fresh-i"],
				}),
			)
			.mockResolvedValueOnce(
				response({ updated: 1, byCollection: {}, urlsRewritten: 1, errors: [] }),
			);
		const progress: string[][][] = [];
		const rewritten = await rewriteContentUrls(
			{},
			undefined,
			["a", "b", "c", "d", "e", "f", "g", "h", "i"],
			(consumed, replacements) => progress.push([[...consumed], [...replacements]]),
		);
		expect(fetch).toHaveBeenCalledTimes(4);
		expect(progress).toEqual([
			[
				["a", "b", "c", "d"],
				["fresh-a", "fresh-b", "fresh-c", "fresh-d"],
			],
			[["i"], ["fresh-i"]],
		]);
		expect(rewritten.rewriteTokens).toEqual([
			"fresh-a",
			"fresh-b",
			"fresh-c",
			"fresh-d",
			"e",
			"f",
			"g",
			"h",
			"fresh-i",
		]);
		expect(rewritten.errors).toEqual([{ collection: "*", id: "*", error: "metadata unavailable" }]);
	});

	it("keeps acknowledged progress when the final legacy request fails", async () => {
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				response({
					updated: 1,
					byCollection: {},
					urlsRewritten: 1,
					errors: [],
					rewriteTokens: ["fresh"],
				}),
			)
			.mockRejectedValueOnce(new Error("final rewrite unavailable"));
		const progress: string[][][] = [];
		const rewritten = await rewriteContentUrls({}, undefined, ["old"], (consumed, replacements) =>
			progress.push([[...consumed], [...replacements]]),
		);
		expect(rewritten).toMatchObject({
			updated: 1,
			urlsRewritten: 1,
			rewriteTokens: ["fresh"],
			errors: [{ collection: "*", id: "*", error: "final rewrite unavailable" }],
		});
		expect(progress).toEqual([[["old"], ["fresh"]]]);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("uses only the legacy request when tokens are absent", async () => {
		const fetch = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				response({ updated: 1, byCollection: {}, urlsRewritten: 1, errors: [] }),
			);
		const rewritten = await rewriteContentUrls({}, undefined, []);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(rewritten).toMatchObject({
			updated: 1,
			urlsRewritten: 1,
			errors: [],
			rewriteTokens: [],
		});
	});

	it("returns a structured error when the legacy request fails without tokens", async () => {
		vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("legacy rewrite unavailable"));
		await expect(rewriteContentUrls({}, undefined, [])).resolves.toMatchObject({
			errors: [{ collection: "*", id: "*", error: "legacy rewrite unavailable" }],
			rewriteTokens: [],
		});
	});

	describe("executeWpPluginImport", () => {
		it("retains rewrite tokens from every import phase", async () => {
			vi.spyOn(globalThis, "fetch")
				.mockResolvedValueOnce(
					response({ done: true, result: result({ rewriteTokens: ["content"] }) }),
				)
				.mockResolvedValueOnce(
					response({ done: true, result: result({ rewriteTokens: ["comments"] }) }),
				)
				.mockResolvedValueOnce(
					response({ done: true, result: result({ rewriteTokens: ["finalize"] }) }),
				);
			const imported = await executeWpPluginImport("https://example.com", "token", {
				postTypeMappings: {},
				skipExisting: true,
			});
			expect(imported.rewriteTokens).toEqual(["content", "comments", "finalize"]);
		});
	});
});
