import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminManifest } from "../../src/lib/api.js";
import { createAdminRouter } from "../../src/router.js";
import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.js";
import { createTestQueryClient } from "../utils/test-helpers.js";

vi.mock("../../src/components/Shell", () => ({
	Shell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const MANIFEST: AdminManifest = {
	version: "1.0.0",
	hash: "author-filter",
	authMode: "passkey",
	collections: {
		posts: {
			label: "Posts",
			labelSingular: "Post",
			supports: ["drafts"],
			hasSeo: false,
			fields: { title: { kind: "string", label: "Title" } },
		},
	},
	plugins: {},
	taxonomies: [],
	i18n: undefined,
};

const POST = {
	id: "post_1",
	type: "posts",
	slug: "first-post",
	status: "published",
	locale: "en",
	translationGroup: null,
	data: { title: "First post" },
	authorId: "author_1",
	primaryBylineId: null,
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
	publishedAt: "2026-01-01T00:00:00Z",
	scheduledAt: null,
	liveRevisionId: "revision_1",
	draftRevisionId: null,
};

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

function serve({
	role,
	authResponse,
	authRequests,
	authorResponse,
}: {
	role: number;
	authResponse?: Promise<unknown>;
	authRequests: string[];
	authorResponse?: Promise<unknown>;
}) {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input) => {
		const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(href, location.origin);
		const path = url.pathname;
		if (path === "/_emdash/api/manifest") return Response.json({ data: MANIFEST });
		if (path === "/_emdash/api/auth/me") {
			authRequests.push(path);
			if (authResponse) return Response.json(await authResponse);
			return Response.json({
				data: { id: `user_${role}`, role, permissions: permissionsFor(role) },
			});
		}
		if (path === "/_emdash/api/content/posts/authors") {
			authRequests.push(path);
			if (authorResponse) return Response.json(await authorResponse);
			return Response.json({ data: { items: [] } });
		}
		if (path === "/_emdash/api/content/posts" || path === "/_emdash/api/content/posts/trash") {
			return Response.json({ data: { items: path.endsWith("/trash") ? [] : [POST], total: 1 } });
		}
		return Response.json({ data: { items: [], total: 0 } });
	};
	return () => {
		globalThis.fetch = originalFetch;
	};
}

async function renderAt() {
	const queryClient = createTestQueryClient();
	const router = createAdminRouter(queryClient);
	await router.navigate({ to: "/content/$collection", params: { collection: "posts" } });
	return render(
		<I18nProvider i18n={i18n}>
			<Toasty>
				<QueryClientProvider client={queryClient}>
					<RouterProvider router={router} />
				</QueryClientProvider>
			</Toasty>
		</I18nProvider>,
	);
}

describe("content author filter permissions", () => {
	let restoreFetch: () => void = () => {};

	beforeEach(() => {
		if (!i18n.locale) i18n.loadAndActivate({ locale: "en", messages: {} });
	});

	afterEach(() => {
		restoreFetch();
	});

	it("shows the list without an author filter or authors request for subscribers", async () => {
		const requests: string[] = [];
		restoreFetch = serve({ role: 10, authRequests: requests });
		const screen = await renderAt();

		await expect.element(screen.getByText("First post")).toBeVisible();
		expect(screen.getByRole("combobox", { name: "Filter by author" }).query()).toBeNull();
		expect(requests).not.toContain("/_emdash/api/content/posts/authors");
	});

	it("waits for the user role, then enables the author filter after authors load", async () => {
		const requests: string[] = [];
		const user = deferred<unknown>();
		const authors = deferred<unknown>();
		restoreFetch = serve({
			role: 20,
			authResponse: user.promise,
			authorResponse: authors.promise,
			authRequests: requests,
		});
		const screen = await renderAt();
		expect(requests).toContain("/_emdash/api/auth/me");
		expect(screen.getByText("First post").query()).toBeNull();
		expect(requests).not.toContain("/_emdash/api/content/posts/authors");

		user.resolve({ data: { id: "user_contributor", role: 20, permissions: permissionsFor(20) } });
		const authorFilter = screen.getByRole("combobox", { name: "Filter by author" });
		await expect.element(authorFilter).toBeDisabled();
		expect(requests).toContain("/_emdash/api/content/posts/authors");

		authors.resolve({ data: { items: [{ id: "author_1", name: "Alex Author", email: null }] } });
		await expect.element(authorFilter).not.toBeDisabled();
	});
});
