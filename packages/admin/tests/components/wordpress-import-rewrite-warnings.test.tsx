import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { WordPressImport } from "../../src/components/WordPressImport.js";
import { render } from "../utils/render.tsx";
import { createMockFetch, TestWrapper } from "../utils/test-helpers.tsx";

const ANALYSIS = {
	site: { title: "Test Site", url: "https://wp.example.com" },
	postTypes: [
		{
			name: "post",
			count: 1,
			suggestedCollection: "posts",
			requiredFields: [],
			schemaStatus: { exists: true, fieldStatus: {}, canImport: true },
		},
	],
	attachments: {
		count: 1,
		items: [
			{
				id: 1,
				filename: "photo.jpg",
				url: "https://wp.example.com/photo.jpg",
				mimeType: "image/jpeg",
			},
		],
	},
	categories: 0,
	tags: 0,
	authors: [],
	customFields: [],
};

const IMPORT_RESULT = {
	success: true,
	imported: 1,
	skipped: 0,
	errors: [],
	byCollection: { posts: 1 },
};

describe("WordPressImport rewrite warnings", () => {
	let mockFetch: ReturnType<typeof createMockFetch>;

	beforeEach(() => {
		mockFetch = createMockFetch();
		mockFetch.on("GET", "/_emdash/api/users", { data: { items: [] } });
		if (!i18n.locale) i18n.loadAndActivate({ locale: "en", messages: {} });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		mockFetch.restore();
	});

	it("renders without randomUUID and reports rewrite warnings with acknowledged counts", async () => {
		const crypto = globalThis.crypto;
		vi.stubGlobal("crypto", {
			getRandomValues: crypto.getRandomValues.bind(crypto),
			randomUUID: undefined,
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/analyze", { data: ANALYSIS });
		mockFetch.on("POST", "/_emdash/api/import/wordpress/prepare", {
			data: { success: true, collectionsCreated: [], fieldsCreated: [], errors: [] },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/execute", {
			data: {
				success: true,
				result: IMPORT_RESULT,
				done: true,
				cursor: { offset: 0, source: "wxr", taxonomiesReady: true },
				chunk: { translationGroups: {} },
			},
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/media", {
			type: "result",
			imported: [
				{
					originalUrl: "https://wp.example.com/photo.jpg",
					newUrl: "/media/photo.jpg",
					mediaId: "media-1",
				},
			],
			failed: [],
			urlMap: { "https://wp.example.com/photo.jpg": "/media/photo.jpg" },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/rewrite-urls", {
			data: {
				updated: 1,
				byCollection: { posts: 1 },
				urlsRewritten: 2,
				errors: [
					{ collection: "*", id: "*", error: "Metadata authorization expired; URLs still updated" },
				],
				rewriteTokens: [],
			},
		});

		const screen = await render(
			<I18nProvider i18n={i18n}>
				<WordPressImport />
			</I18nProvider>,
			{ wrapper: TestWrapper },
		);

		await userEvent.upload(
			screen.getByLabelText("Browse Files"),
			new File(["<rss />"], "export.xml", { type: "text/xml" }),
		);
		await expect.element(screen.getByRole("button", { name: "Start Import" })).toBeVisible();
		await screen.getByRole("button", { name: "Start Import" }).click();
		await expect.element(screen.getByRole("button", { name: "Import Media" })).toBeVisible();
		await screen.getByRole("button", { name: "Import Media" }).click();

		await expect.element(screen.getByText("Import Completed with Errors")).toBeVisible();
		await expect
			.element(screen.getByRole("heading", { name: "Media Import", exact: true }))
			.toBeVisible();
		await expect
			.element(screen.getByText("Metadata authorization expired; URLs still updated"))
			.toBeVisible();
		await expect.element(screen.getByText(/2 image URLs updated in 1 content item/)).toBeVisible();
		await expect.element(screen.getByText("Importing media...")).not.toBeInTheDocument();
		await expect.element(screen.getByText("Failed to rewrite URLs")).not.toBeInTheDocument();
	});

	it("shows metadata warnings and final rewrite errors while retaining acknowledged counts", async () => {
		mockFetch.on("POST", "/_emdash/api/import/wordpress/analyze", { data: ANALYSIS });
		mockFetch.on("POST", "/_emdash/api/import/wordpress/prepare", {
			data: { success: true, collectionsCreated: [], fieldsCreated: [], errors: [] },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/execute", {
			data: {
				success: true,
				result: { ...IMPORT_RESULT, rewriteTokens: ["initial-scope"] },
				done: true,
				cursor: { offset: 0, source: "wxr", taxonomiesReady: true },
				chunk: { translationGroups: {} },
			},
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/media", {
			type: "result",
			imported: [
				{
					originalUrl: "https://wp.example.com/photo.jpg",
					newUrl: "/media/photo.jpg",
					mediaId: "media-1",
				},
			],
			failed: [],
			urlMap: { "https://wp.example.com/photo.jpg": "/media/photo.jpg" },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/rewrite-urls", {
			data: {
				updated: 1,
				byCollection: { posts: 1 },
				urlsRewritten: 2,
				errors: [{ collection: "*", id: "*", error: "Metadata warning" }],
				rewriteTokens: ["refreshed-scope"],
			},
		});
		const delegatedFetch = globalThis.fetch;
		vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
			if (
				typeof input === "string" &&
				input.endsWith("/import/wordpress/rewrite-urls") &&
				typeof init?.body === "string" &&
				!JSON.parse(init.body).metadataOnly
			) {
				return Promise.reject(new Error("Final rewrite failed"));
			}
			return delegatedFetch(input, init);
		});

		const screen = await render(
			<I18nProvider i18n={i18n}>
				<WordPressImport />
			</I18nProvider>,
			{ wrapper: TestWrapper },
		);
		await userEvent.upload(
			screen.getByLabelText("Browse Files"),
			new File(["<rss />"], "export.xml", { type: "text/xml" }),
		);
		await expect.element(screen.getByRole("button", { name: "Start Import" })).toBeVisible();
		await screen.getByRole("button", { name: "Start Import" }).click();
		await expect.element(screen.getByRole("button", { name: "Import Media" })).toBeVisible();
		await screen.getByRole("button", { name: "Import Media" }).click();

		await expect.element(screen.getByText("Import Completed with Errors")).toBeVisible();
		await expect.element(screen.getByText("Metadata warning")).toBeVisible();
		await expect.element(screen.getByText("Final rewrite failed")).toBeVisible();
		await expect.element(screen.getByText(/2 image URLs updated in 1 content item/)).toBeVisible();
	});

	it.each([
		{ continueBatch: true, mode: "continues the selected split-import batch" },
		{ continueBatch: false, mode: "starts an independent import batch" },
	])("split import: $mode", async ({ continueBatch }) => {
		const mediaOnlyAnalysis = {
			...ANALYSIS,
			postTypes: [],
			attachments: {
				count: 1,
				items: [
					{
						id: 2,
						filename: "part-two.jpg",
						url: "https://wp.example.com/part-two.jpg",
						mimeType: "image/jpeg",
					},
				],
			},
		};
		const fetchSpy = vi.spyOn(globalThis, "fetch");

		mockFetch.on("POST", "/_emdash/api/import/wordpress/analyze", {
			data: ANALYSIS,
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/execute", {
			data: {
				success: true,
				result: { ...IMPORT_RESULT, rewriteTokens: ["part-one-proof"] },
				done: true,
				cursor: { offset: 0, source: "wxr", taxonomiesReady: true },
				chunk: { translationGroups: {} },
			},
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/media", {
			type: "result",
			imported: [
				{
					originalUrl: "https://wp.example.com/photo.jpg",
					newUrl: "/media/photo.jpg",
					mediaId: "media-1",
				},
			],
			failed: [],
			urlMap: { "https://wp.example.com/photo.jpg": "/media/photo.jpg" },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/rewrite-urls", {
			data: {
				updated: 1,
				byCollection: { posts: 1 },
				urlsRewritten: 1,
				errors: [],
				rewriteTokens: ["part-one-proof-v2"],
			},
		});

		const screen = await render(
			<I18nProvider i18n={i18n}>
				<WordPressImport />
			</I18nProvider>,
			{ wrapper: TestWrapper },
		);

		await userEvent.upload(
			screen.getByLabelText("Browse Files"),
			new File(["<rss />"], "part-one.xml", { type: "text/xml" }),
		);
		await expect.element(screen.getByRole("button", { name: "Start Import" })).toBeVisible();
		await screen.getByRole("button", { name: "Start Import" }).click();
		await expect.element(screen.getByRole("button", { name: "Import Media" })).toBeVisible();
		await screen.getByRole("button", { name: "Import Media" }).click();
		await expect.element(screen.getByText("Import Complete")).toBeVisible();
		await expect.element(screen.getByRole("button", { name: "Import Another File" })).toBeVisible();
		const firstBatchExecute = fetchSpy.mock.calls
			.filter(
				([input]) =>
					typeof input === "string" && input.endsWith("/_emdash/api/import/wordpress/execute"),
			)
			.map(([, init]) => {
				if (!(init?.body instanceof FormData)) throw new Error("Expected multipart form data");
				return JSON.parse(init.body.get("config") as string) as { rewriteBatchId: string };
			});
		expect(firstBatchExecute).toHaveLength(3);

		mockFetch.clear();
		mockFetch.on("GET", "/_emdash/api/users", { data: { items: [] } });
		mockFetch.on("POST", "/_emdash/api/import/wordpress/analyze", { data: mediaOnlyAnalysis });
		mockFetch.on("POST", "/_emdash/api/import/wordpress/execute", {
			data: {
				success: true,
				result: { ...IMPORT_RESULT, imported: 0, byCollection: {}, rewriteTokens: [] },
				done: true,
				cursor: { offset: 0, source: "wxr", taxonomiesReady: true },
				chunk: { translationGroups: {} },
			},
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/media", {
			type: "result",
			imported: [
				{
					originalUrl: "https://wp.example.com/part-two.jpg",
					newUrl: "/media/part-two.jpg",
					mediaId: "media-2",
				},
			],
			failed: [],
			urlMap: { "https://wp.example.com/part-two.jpg": "/media/part-two.jpg" },
		});
		mockFetch.on("POST", "/_emdash/api/import/wordpress/rewrite-urls", {
			data: {
				updated: 1,
				byCollection: { posts: 1 },
				urlsRewritten: 1,
				errors: [],
				rewriteTokens: ["part-one-proof-v3"],
			},
		});

		await screen
			.getByRole("button", {
				name: continueBatch ? "Continue This Split Import" : "Import Another File",
			})
			.click();
		await userEvent.upload(
			screen.getByLabelText("Browse Files"),
			new File(["<rss />"], "part-two.xml", { type: "text/xml" }),
		);
		await expect.element(screen.getByRole("button", { name: "Start Import" })).toBeEnabled();
		await screen.getByRole("button", { name: "Start Import" }).click();
		await expect.element(screen.getByRole("button", { name: "Import Media" })).toBeVisible();
		await screen.getByRole("button", { name: "Import Media" }).click();
		await expect
			.element(
				screen.getByText(
					continueBatch
						? "2 image URLs updated in 2 content items"
						: "1 image URL updated in 1 content item",
					{ exact: true },
				),
			)
			.toBeVisible();

		const rewriteRequests = fetchSpy.mock.calls
			.filter(
				([input]) =>
					typeof input === "string" && input.endsWith("/_emdash/api/import/wordpress/rewrite-urls"),
			)
			.map(([, init]) => {
				if (typeof init?.body !== "string") throw new Error("Expected JSON body");
				return JSON.parse(init.body);
			});
		expect(rewriteRequests).toHaveLength(continueBatch ? 4 : 3);
		expect(rewriteRequests[0]).toMatchObject({
			metadataOnly: true,
			rewriteTokens: ["part-one-proof"],
		});
		expect(rewriteRequests[1]).toMatchObject({
			urlMap: { "https://wp.example.com/photo.jpg": "/media/photo.jpg" },
		});
		expect(rewriteRequests[1]).not.toHaveProperty("rewriteTokens");
		if (continueBatch) {
			expect(rewriteRequests[2]).toMatchObject({
				metadataOnly: true,
				rewriteTokens: ["part-one-proof-v2"],
			});
			expect(rewriteRequests[3]).toMatchObject({
				urlMap: { "https://wp.example.com/part-two.jpg": "/media/part-two.jpg" },
			});
			expect(rewriteRequests[3]).not.toHaveProperty("rewriteTokens");
		} else {
			expect(rewriteRequests[2]).toMatchObject({
				urlMap: { "https://wp.example.com/part-two.jpg": "/media/part-two.jpg" },
			});
			expect(rewriteRequests[2]).not.toHaveProperty("rewriteTokens");
			expect(rewriteRequests[2]).not.toHaveProperty("metadataOnly");
		}

		const executeRequests = fetchSpy.mock.calls
			.filter(
				([input]) =>
					typeof input === "string" && input.endsWith("/_emdash/api/import/wordpress/execute"),
			)
			.map(([, init]) => {
				if (!(init?.body instanceof FormData)) throw new Error("Expected multipart form data");
				return init.body;
			});
		expect(executeRequests).toHaveLength(6);
		const executeBatchIds = executeRequests.map(
			(form) => JSON.parse(form.get("config") as string).rewriteBatchId,
		);
		expect(executeBatchIds.slice(0, 3).every(Boolean)).toBe(true);
		expect(executeBatchIds.slice(3).every(Boolean)).toBe(true);
		if (continueBatch)
			expect(new Set(executeBatchIds.slice(0, 3))).toEqual(new Set(executeBatchIds.slice(3)));
		else
			expect(new Set(executeBatchIds.slice(0, 3))).not.toEqual(new Set(executeBatchIds.slice(3)));
		const mediaOnlyRequests = executeRequests.filter((form) => {
			const file = form.get("file");
			return file instanceof File && file.name === "part-two.xml";
		});
		expect(mediaOnlyRequests.length).toBeGreaterThan(0);
		for (const form of mediaOnlyRequests) {
			expect(JSON.parse(form.get("config") as string)).toMatchObject({
				importMenus: false,
				importSiteTitle: false,
				importLogo: false,
				importSeo: false,
				importSections: false,
			});
		}
	});
});
