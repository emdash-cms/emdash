/**
 * Arranging a layout on the Content Types page, from the list to the server and back: what a
 * refused, lost or unsupported update shows, and what happens to updates still on their way when
 * the page is left.
 */

import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { ThemeProvider } from "../src/components/ThemeProvider.js";
import type { AdminManifest } from "../src/lib/api.js";
import type {
	CollectionEditorLayout,
	ResolvedEditorLayout,
	SchemaField,
} from "../src/lib/api/schema.js";
import { createAdminRouter } from "../src/router.js";
import { resolvedLayout } from "./utils/editor-layout.js";
import { render } from "./utils/render.js";

const MANIFEST: AdminManifest = {
	version: "1.0.0",
	hash: "content-types-layout-page",
	authMode: "passkey",
	collections: {},
	plugins: {},
	taxonomies: [],
};

const FIELDS = [
	["title", "Title", "string"],
	["content", "Content", "portableText"],
	["sku", "SKU", "string"],
	["client", "Client", "string"],
].map(
	([slug, label, type], sortOrder) =>
		({
			id: `field-${slug}`,
			collectionId: "col-1",
			slug,
			label,
			type,
			columnType: "TEXT",
			required: false,
			unique: false,
			searchable: false,
			indexed: false,
			sortOrder,
			createdAt: "2025-01-01T00:00:00Z",
		}) as SchemaField,
);

const COLLECTION = {
	id: "col-1",
	slug: "posts",
	label: "Posts",
	labelSingular: "Post",
	supports: ["drafts"],
	hasSeo: false,
	hidden: false,
	routable: true,
	editLocking: true,
	commentsEnabled: false,
	commentsModeration: "first_time",
	commentsClosedAfterDays: 90,
	commentsAutoApproveUsers: true,
	createdAt: "2025-01-01T00:00:00Z",
	updatedAt: "2025-01-01T00:00:00Z",
};

function json(status: number, body: unknown) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const failure = (status: number, message: string) =>
	json(status, { success: false, error: { code: "TEST", message } });

/**
 * A server with a Posts and a Pages collection. Layout updates to Posts wait until the test accepts
 * or refuses them. Reading Posts fails while `down` is set, and finds nothing once it's `deleted`.
 */
function fakeServer() {
	let editorLayout: CollectionEditorLayout = {};
	let resolved: ResolvedEditorLayout = resolvedLayout({
		title: "title",
		body: "content",
		page: ["content", "sku", "client"],
	});
	const server = {
		down: false,
		deleted: false,
		layout: () => resolved,
		updates: [] as {
			accept: () => void;
			/** Answers like a server from before editor layouts, which ignores the setting. */
			ignore: () => void;
			refuse: (status: number, message: string) => void;
		}[],
	};
	const item = () => ({ ...COLLECTION, editorLayout, resolvedEditorLayout: resolved });

	globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url.endsWith("/manifest")) return json(200, { data: MANIFEST });
		if (url.endsWith("/auth/me")) {
			return json(200, { data: { id: "ada", email: "ada@example.com", name: "Ada", role: 50 } });
		}
		if (url.includes("/schema/collections/posts")) {
			if (init?.method === "PUT") {
				if (typeof init.body !== "string") throw new Error("Expected a JSON body");
				const update = (JSON.parse(init.body) as { editorLayout: CollectionEditorLayout })
					.editorLayout;
				return new Promise<Response>((resolve) => {
					server.updates.push({
						accept: () => {
							editorLayout = { ...editorLayout, ...update };
							resolved = { ...resolved, ...update } as ResolvedEditorLayout;
							resolve(json(200, { data: { item: item() } }));
						},
						ignore: () => resolve(json(200, { data: { item: COLLECTION } })),
						refuse: (status, message) => resolve(failure(status, message)),
					});
				});
			}
			if (server.down) return failure(503, "Server unavailable");
			if (server.deleted) return failure(404, "Collection not found");
			return json(200, { data: { item: { ...item(), fields: FIELDS } } });
		}
		if (url.includes("/schema/collections/pages")) {
			const pages = { ...COLLECTION, id: "col-2", slug: "pages", label: "Pages" };
			return json(200, {
				data: { item: { ...pages, resolvedEditorLayout: resolvedLayout({}), fields: FIELDS } },
			});
		}
		return json(200, { data: { items: [], taxonomies: [], collections: [] } });
	}) as typeof fetch;

	return server;
}

async function openPosts() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
	const router = createAdminRouter(queryClient);
	await router.navigate({ to: "/content-types/$slug", params: { slug: "posts" } });
	await render(
		<ThemeProvider defaultTheme="light">
			<I18nProvider i18n={i18n}>
				<Toasty>
					<QueryClientProvider client={queryClient}>
						<RouterProvider router={router} />
					</QueryClientProvider>
				</Toasty>
			</I18nProvider>
		</ThemeProvider>,
	);
	await expect.element(page.getByRole("button", { name: "Show SKU in" })).toBeInTheDocument();
	return router;
}

function areaFields(place: "header" | "page" | "panel"): string[] {
	const area = document.querySelector(`[data-layout-row="area:${place}"]`);
	return Array.from(area?.querySelectorAll(":scope > ul > li") ?? [], (row) =>
		(row.getAttribute("data-layout-row") ?? "").replace(/^field:/, ""),
	);
}

async function moveToPanel(label: string) {
	await page.getByRole("button", { name: `Show ${label} in` }).click();
	await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
}

const failureToast = () => page.getByRole("dialog", { name: "The editor layout wasn't changed" });

describe("saving an editor layout from Content Types", () => {
	let originalFetch: typeof globalThis.fetch;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	it("shows a refused change's message in a toast, since the list's own message can be scrolled out of view", async () => {
		const server = fakeServer();
		await openPosts();
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));
		server.updates[0]!.refuse(400, "SKU can't go there");

		await expect.element(failureToast()).toHaveTextContent("SKU can't go there");
		await vi.waitFor(() => expect(areaFields("page")).toEqual(["content", "sku", "client"]));
	});

	it("keeps the page and its unsaved settings when the reload after a failed save fails too", async () => {
		const server = fakeServer();
		await openPosts();
		const singular = page.getByLabelText("Label (Singular)");
		await singular.fill("Article");
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));
		server.down = true;
		server.updates[0]!.refuse(503, "Server unavailable");

		await expect.element(page.getByRole("alert")).toHaveTextContent("Server unavailable");
		await vi.waitFor(() => expect(areaFields("page")).toEqual(["content", "sku", "client"]));
		await new Promise((resolve) => setTimeout(resolve, 100));
		await expect.element(singular).toHaveValue("Article");
	});

	it("shows that the content type is gone when a change fails because someone deleted it", async () => {
		const server = fakeServer();
		await openPosts();
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));
		server.deleted = true;
		server.updates[0]!.refuse(404, "Collection not found");

		await expect.element(page.getByText('Collection "posts" not found')).toBeInTheDocument();
		await expect.element(page.getByRole("button", { name: "Show SKU in" })).not.toBeInTheDocument();
	});

	it("reports a server that doesn't support editor layouts instead of showing the change as saved", async () => {
		const server = fakeServer();
		await openPosts();
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));
		server.updates[0]!.ignore();

		await expect.element(failureToast()).toHaveTextContent("does not support editor layouts");
		await vi.waitFor(() => expect(areaFields("page")).toEqual(["content", "sku", "client"]));
	});

	it("reports a change that is refused after the page was left", async () => {
		const server = fakeServer();
		const router = await openPosts();
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));
		await router.navigate({ to: "/content-types" });
		server.updates[0]!.refuse(400, "SKU can't go there");

		await expect.element(failureToast()).toHaveTextContent("SKU can't go there");
	});

	it("waits for changes from an earlier visit before the layout can be arranged again", async () => {
		const server = fakeServer();
		const router = await openPosts();
		await moveToPanel("SKU");
		await moveToPanel("Client");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));

		await router.navigate({ to: "/content-types" });
		await expect.element(page.getByRole("button", { name: "Show SKU in" })).not.toBeInTheDocument();
		await router.navigate({ to: "/content-types/$slug", params: { slug: "posts" } });
		await expect.element(page.getByText("Loading configuration...")).toBeInTheDocument();

		server.updates[0]!.accept();
		await vi.waitFor(() => expect(server.updates).toHaveLength(2));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(areaFields("panel")).toEqual([]);
		server.updates[1]!.accept();

		await vi.waitFor(() => expect(areaFields("panel")).toEqual(["sku", "client"]));
		expect(server.layout().page).toEqual(["content"]);
	});

	it("waits for them too after going straight to another content type and back", async () => {
		const server = fakeServer();
		const router = await openPosts();
		await moveToPanel("SKU");
		await vi.waitFor(() => expect(server.updates).toHaveLength(1));

		await router.navigate({ to: "/content-types/$slug", params: { slug: "pages" } });
		await expect
			.element(page.getByRole("heading", { name: "Pages", level: 1 }))
			.toBeInTheDocument();
		await expect.element(page.getByLabelText("Label (Plural)")).toHaveValue("Pages");
		await router.navigate({ to: "/content-types/$slug", params: { slug: "posts" } });
		await expect.element(page.getByText("Loading configuration...")).toBeInTheDocument();

		server.updates[0]!.accept();
		await vi.waitFor(() => expect(areaFields("panel")).toEqual(["sku"]));
	});
});
