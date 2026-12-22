import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { ThemeProvider } from "../src/components/ThemeProvider.js";
import type { AdminManifest } from "../src/lib/api.js";
import { createAdminRouter } from "../src/router.js";
import { layoutManifest, resolvedLayout } from "./utils/editor-layout.js";
import { render } from "./utils/render.js";
import { createTestQueryClient } from "./utils/test-helpers.js";

const TAGS = {
	id: "tag",
	name: "tag",
	label: "Tags",
	labelSingular: "Tag",
	hierarchical: false,
	collections: ["posts"],
	locale: "fr",
	translationGroup: "tag",
};

function term(slug: string, label: string, locale: string) {
	return {
		id: `term_${slug}_${locale}`,
		name: "tag",
		slug,
		label,
		parentId: null,
		children: [],
		locale,
		translationGroup: `group_${slug}`,
	};
}

const manifest: AdminManifest = {
	...layoutManifest(resolvedLayout({ title: "title", header: ["terms", "title"] }), {
		taxonomies: [TAGS],
		extra: { fields: { title: { kind: "string", label: "Title", required: true } } },
	}),
	i18n: { defaultLocale: "en", locales: ["en", "fr"] },
};

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

/** Opens the page for a new French post on a site whose default language is English. */
async function openNewPost({ refuseAssignment = false } = {}) {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	let terms = [term("cuisine", "Cuisine", "fr"), term("travel", "Travel", "en")];
	let assigned: string[] = [];
	const creates: Record<string, unknown>[] = [];
	const assignments: string[][] = [];
	const json = (data: unknown, status = 200) =>
		Promise.resolve(
			new Response(JSON.stringify(status < 400 ? { data } : { error: data }), {
				status,
				headers: { "Content-Type": "application/json" },
			}),
		);
	const entry = {
		id: "post_1",
		type: "posts",
		slug: "bonjour",
		status: "draft",
		locale: "fr",
		data: { title: "Bonjour" },
		authorId: "admin",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
	globalThis.fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
		const path = String(input instanceof Request ? input.url : input).split("?")[0];
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		const method = init?.method ?? "GET";
		if (path === "/_emdash/api/manifest") return json(manifest);
		if (path === "/_emdash/api/taxonomies") return json({ taxonomies: [TAGS] });
		if (path === "/_emdash/api/auth/me") return json({ id: "admin", role: 50 });
		if (path === "/_emdash/api/admin/comments/counts") return json({ pending: 0 });
		if (path === "/_emdash/api/taxonomies/tag/terms") {
			if (method !== "POST") return json({ terms });
			const created = term(body.label.toLowerCase(), body.label, body.locale);
			terms = [...terms, created];
			return json({ term: created });
		}
		if (path === "/_emdash/api/content/posts" && method === "POST") {
			creates.push(body);
			// As the server does, look each slug up in the new entry's locale only.
			assigned = (body.taxonomies?.tag ?? []).map(
				(slug: string) =>
					terms.find((candidate) => candidate.slug === slug && candidate.locale === body.locale)!
						.id,
			);
			return json({ item: entry });
		}
		if (path === "/_emdash/api/content/posts/post_1") return json({ item: entry });
		if (path === "/_emdash/api/content/posts/post_1/terms/tag") {
			if (method === "POST") {
				if (refuseAssignment) return json({ code: "TERMS_SET_ERROR", message: "No room" }, 500);
				assigned = body.termIds;
				assignments.push(assigned);
			}
			return json({
				terms: terms.filter(({ id }) => assigned.includes(id)),
				unresolved: [],
				entryLocale: "fr",
			});
		}
		return json({ items: [], translations: [], threads: [] });
	}) as typeof fetch;

	const queryClient = createTestQueryClient();
	const router = createAdminRouter(queryClient);
	await router.navigate({
		to: "/content/$collection/new",
		params: { collection: "posts" },
		search: { locale: "fr" },
	});
	const screen = await render(
		<I18nProvider i18n={i18n}>
			<ThemeProvider defaultTheme="light">
				<Toasty>
					<QueryClientProvider client={queryClient}>
						<RouterProvider router={router} />
					</QueryClientProvider>
				</Toasty>
			</ThemeProvider>
		</I18nProvider>,
	);
	const openMenu = async () => {
		await screen.getByRole("combobox", { name: "Add tag" }).click();
		const input = screen.getByRole("dialog").getByRole("combobox");
		await expect.element(input).toHaveFocus();
		await expect.element(screen.getByRole("option", { name: /Cuisine/ })).toBeInTheDocument();
		return input;
	};
	return { screen, router, creates, assignments, openMenu };
}

it("creates an entry with the terms chosen and created before its first save", async () => {
	const { screen, router, creates, assignments, openMenu } = await openNewPost();
	const input = await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await input.fill("Paris");
	await screen.getByRole("option", { name: "Create “Paris”" }).click();
	await expect.element(input).toHaveValue("");
	await userEvent.keyboard("{Escape}");
	await screen.getByRole("textbox", { name: "Title" }).fill("Bonjour");
	await screen.getByRole("button", { name: "Save", exact: true }).click();

	await vi.waitFor(() => expect(router.state.location.pathname).toContain("/post_1"));
	expect(creates).toEqual([
		expect.objectContaining({ locale: "fr", taxonomies: { tag: ["cuisine", "paris"] } }),
	]);
	expect(assignments).toEqual([]);
	await expect
		.element(screen.getByRole("button", { name: "Remove Paris" }).first())
		.toBeInTheDocument();
});

it("assigns a term the entry's language doesn't have once the entry exists", async () => {
	const { screen, router, creates, assignments, openMenu } = await openNewPost();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await userEvent.keyboard("{Escape}");
	await screen.getByRole("textbox", { name: "Title" }).fill("Bonjour");
	await screen.getByRole("button", { name: "Save", exact: true }).click();

	await vi.waitFor(() => expect(router.state.location.pathname).toContain("/post_1"));
	expect(creates).toEqual([expect.objectContaining({ taxonomies: { tag: ["cuisine"] } })]);
	expect(assignments).toEqual([["term_cuisine_fr", "term_travel_en"]]);
});

it("opens the created entry and says so when such a term couldn't be assigned", async () => {
	const { screen, router, creates, openMenu } = await openNewPost({ refuseAssignment: true });
	await openMenu();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await userEvent.keyboard("{Escape}");
	await screen.getByRole("textbox", { name: "Title" }).fill("Bonjour");
	await screen.getByRole("button", { name: "Save", exact: true }).click();

	await vi.waitFor(() => expect(router.state.location.pathname).toContain("/post_1"));
	await expect.element(screen.getByText("No room")).toBeInTheDocument();
	expect(creates).toHaveLength(1);
	await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Remove Travel" }).query()).toBeNull();
});

it("asks before leaving a new entry that has only terms", async () => {
	const { screen, router, openMenu } = await openNewPost();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await userEvent.keyboard("{Escape}");
	void router.navigate({ to: "/content/$collection", params: { collection: "posts" } });
	await expect.element(screen.getByText("Leave without saving?")).toBeInTheDocument();
	expect(router.state.location.pathname).toContain("/new");
});
