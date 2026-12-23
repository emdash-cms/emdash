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

const CATEGORIES = {
	...TAGS,
	id: "category",
	name: "category",
	label: "Categories",
	labelSingular: "Category",
	translationGroup: "category",
};

function term(slug: string, label: string, locale: string, name = "tag") {
	return {
		id: `term_${slug}_${locale}`,
		name,
		slug,
		label,
		parentId: null,
		children: [],
		locale,
		translationGroup: `group_${slug}`,
	};
}

const manifestWith = (taxonomies: (typeof TAGS)[], translated: boolean): AdminManifest => ({
	...layoutManifest(resolvedLayout({ title: "title", header: ["terms", "title"] }), {
		taxonomies,
		extra: { fields: { title: { kind: "string", label: "Title", required: true } } },
	}),
	...(translated
		? { i18n: { defaultLocale: "en", locales: ["en", "fr"] } }
		: { contentLocale: { defaultLocale: "fr", implicit: false } }),
});

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

/** Holds a request until `release`. */
function hold() {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

/** Whether closing or reloading the tab now would ask first. */
function reloadIsBlocked(): boolean {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

/**
 * Answers for a site whose default language is English, or only French when it isn't `translated`,
 * with one French post, `post_1`.
 */
function serve({
	assigned = [] as string[],
	taxonomies = [TAGS],
	translated = true,
	role = 50,
} = {}) {
	const manifest = manifestWith(taxonomies, translated);
	const server = {
		refuseAssignment: false,
		/** Awaited before a request of that kind is answered. */
		beforeTaxonomies: Promise.resolve(),
		beforeTermList: Promise.resolve(),
		beforeTermCreate: Promise.resolve(),
		beforeEntryCreate: Promise.resolve(),
		beforeEntryRead: Promise.resolve(),
		beforeAssignment: Promise.resolve(),
		beforeAssignedRead: Promise.resolve(),
		entryReads: 0,
		assignedReads: 0,
		terms: [
			term("cuisine", "Cuisine", "fr"),
			term("travel", "Travel", "en"),
			term("guides", "Guides", "fr", "category"),
		],
	};
	i18n.loadAndActivate({ locale: "en", messages: {} });
	const termsIn = (name: string) => server.terms.filter((candidate) => candidate.name === name);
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
	globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const path = String(input instanceof Request ? input.url : input).split("?")[0];
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		const method = init?.method ?? "GET";
		if (path === "/_emdash/api/manifest") return json(manifest);
		if (path === "/_emdash/api/taxonomies") {
			await server.beforeTaxonomies;
			return json({ taxonomies });
		}
		if (path === "/_emdash/api/auth/me") return json({ id: "admin", role });
		if (path === "/_emdash/api/admin/comments/counts") return json({ pending: 0 });
		const listed = /^\/_emdash\/api\/taxonomies\/(\w+)\/terms$/.exec(path!)?.[1];
		if (listed) {
			if (method !== "POST") {
				await server.beforeTermList;
				return json({ terms: termsIn(listed) });
			}
			await server.beforeTermCreate;
			const created = term(body.label.toLowerCase(), body.label, body.locale, listed);
			server.terms = [...server.terms, created];
			return json({ term: created });
		}
		if (path === "/_emdash/api/content/posts" && method === "POST") {
			creates.push(body);
			await server.beforeEntryCreate;
			// As the server does, look each slug up in the new entry's locale only.
			const named = Object.entries<string[]>(body.taxonomies ?? {}).flatMap(([name, slugs]) =>
				slugs.map((slug) =>
					termsIn(name).find(
						(candidate) => candidate.slug === slug && candidate.locale === body.locale,
					),
				),
			);
			if (named.includes(undefined)) {
				return json({ code: "VALIDATION_ERROR", message: "Unknown taxonomy term" }, 400);
			}
			assigned = named.map((candidate) => candidate!.id);
			return json({ item: entry });
		}
		if (path === "/_emdash/api/content/posts/post_1") {
			server.entryReads++;
			await server.beforeEntryRead;
			return json({ item: entry });
		}
		const chosenIn = /^\/_emdash\/api\/content\/posts\/post_1\/terms\/(\w+)$/.exec(path!)?.[1];
		if (chosenIn) {
			if (method !== "POST") server.assignedReads++;
			await (method === "POST" ? server.beforeAssignment : server.beforeAssignedRead);
			if (method === "POST") {
				if (server.refuseAssignment)
					return json({ code: "TERMS_SET_ERROR", message: "No room" }, 500);
				const missing = body.termIds.find(
					(id: string) => !termsIn(chosenIn).some((candidate) => candidate.id === id),
				);
				if (missing) return json({ code: "NOT_FOUND", message: `No ${missing}` }, 404);
				assigned = body.termIds;
				assignments.push(assigned);
			}
			return json({
				terms: termsIn(chosenIn).filter(({ id }) => assigned.includes(id)),
				unresolved: [],
				entryLocale: "fr",
			});
		}
		return json({ items: [], translations: [], threads: [] });
	}) as typeof fetch;
	return Object.assign(server, { creates, assignments });
}

function renderAdmin(
	router: ReturnType<typeof createAdminRouter>,
	queryClient: ReturnType<typeof createTestQueryClient>,
) {
	return render(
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
}

/** Opens the page for a new French post. */
async function openNewPost({
	beforeTaxonomies,
	...options
}: Parameters<typeof serve>[0] & { beforeTaxonomies?: Promise<void> } = {}) {
	const server = serve(options);
	if (beforeTaxonomies) server.beforeTaxonomies = beforeTaxonomies;
	const queryClient = createTestQueryClient();
	const router = createAdminRouter(queryClient);
	await router.navigate({
		to: "/content/$collection/new",
		params: { collection: "posts" },
		search: { locale: "fr" },
	});
	const screen = await renderAdmin(router, queryClient);
	const openMenu = async () => {
		await screen.getByRole("combobox", { name: /^Add (tag|category or tag)$/ }).click();
		const input = screen.getByRole("dialog").getByRole("combobox");
		await expect.element(input).toHaveFocus();
		await expect.element(screen.getByRole("option", { name: /Cuisine/ })).toBeInTheDocument();
		return input;
	};
	const save = async () => {
		await screen.getByRole("textbox", { name: "Title" }).fill("Bonjour");
		await screen.getByRole("button", { name: "Save", exact: true }).click();
	};
	const opened = () =>
		vi.waitFor(() => expect(router.state.location.pathname).toContain("/post_1"));
	const { creates, assignments } = server;
	return { screen, router, server, creates, assignments, openMenu, save, opened };
}

/** Opens the page of the French post, which has the term "Cuisine". */
async function openSavedPost(
	prepare?: (server: ReturnType<typeof serve>) => void,
	options?: Parameters<typeof serve>[0],
) {
	const server = serve({ assigned: ["term_cuisine_fr"], ...options });
	prepare?.(server);
	const queryClient = createTestQueryClient();
	const router = createAdminRouter(queryClient);
	await router.navigate({
		to: "/content/$collection/$id",
		params: { collection: "posts", id: "post_1" },
		search: { locale: "fr" },
	});
	const screen = await renderAdmin(router, queryClient);
	return {
		screen,
		router,
		server,
		title: screen.getByRole("textbox", { name: "Title" }),
		removeCuisine: screen
			.getByRole("toolbar", { name: "Tags" })
			.getByRole("button", { name: "Remove Cuisine" }),
	};
}

it("creates an entry with the terms chosen and created before its first save", async () => {
	const { screen, creates, assignments, openMenu, save, opened } = await openNewPost();
	const input = await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await input.fill("Paris");
	await screen.getByRole("option", { name: "Create “Paris”" }).click();
	await expect.element(input).toHaveValue("");
	await userEvent.keyboard("{Escape}");
	await save();
	await opened();

	expect(creates).toEqual([
		expect.objectContaining({ locale: "fr", taxonomies: { tag: ["cuisine", "paris"] } }),
	]);
	expect(assignments).toEqual([]);
	await expect
		.element(screen.getByRole("button", { name: "Remove Paris" }).first())
		.toBeInTheDocument();
});

it("keeps terms of two taxonomies in the order they were chosen through the first save", async () => {
	const { screen, server, creates, openMenu, save, opened } = await openNewPost({
		taxonomies: [CATEGORIES, TAGS],
	});
	const line = screen.getByRole("toolbar", { name: "Categories and Tags" });
	const chosen = () =>
		line
			.getByRole("button", { name: /^Remove / })
			.elements()
			.map((remove) => remove.getAttribute("aria-label"));
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await screen.getByRole("option", { name: /Guides/ }).click();
	await userEvent.keyboard("{Escape}");
	expect(chosen()).toEqual(["Remove Cuisine", "Remove Guides"]);
	await save();
	await opened();

	expect(creates[0]?.taxonomies).toEqual({ category: ["guides"], tag: ["cuisine"] });
	await vi.waitFor(() => expect(server.entryReads).toBeGreaterThan(0));
	await expect.element(line).toBeVisible();
	expect(chosen()).toEqual(["Remove Cuisine", "Remove Guides"]);
});

it("assigns a term the entry's language doesn't have once the entry exists", async () => {
	const { screen, creates, assignments, openMenu, save, opened } = await openNewPost();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await userEvent.keyboard("{Escape}");
	await save();
	await opened();

	expect(creates).toEqual([expect.objectContaining({ taxonomies: { tag: ["cuisine"] } })]);
	await vi.waitFor(() => expect(assignments).toEqual([["term_cuisine_fr", "term_travel_en"]]));
});

it("shows a new entry's term in its editor while that's still being saved", async () => {
	const { screen, server, assignments, openMenu, save, opened } = await openNewPost();
	const assignment = hold();
	server.beforeAssignment = assignment.held;
	await openMenu();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await userEvent.keyboard("{Escape}");
	await save();
	await opened();

	await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
	await expect
		.element(screen.getByRole("button", { name: "Remove Travel" }).first())
		.toBeInTheDocument();
	expect(assignments).toEqual([]);
	assignment.release();
	await vi.waitFor(() => expect(assignments).toEqual([["term_travel_en"]]));
	await expect.element(screen.getByRole("button", { name: "Saving..." })).not.toBeInTheDocument();
});

it("assigns a term that was still being created when the entry was saved", async () => {
	const { screen, server, creates, assignments, openMenu, save, opened } = await openNewPost();
	const paris = hold();
	server.beforeTermCreate = paris.held;
	const input = await openMenu();
	await input.fill("Paris");
	await screen.getByRole("option", { name: "Create “Paris”" }).click();
	await userEvent.keyboard("{Escape}");
	await save();
	await vi.waitFor(() => expect(creates).toHaveLength(1));
	paris.release();
	await opened();

	await vi.waitFor(() => expect(assignments).toEqual([["term_paris_fr"]]));
	await expect
		.element(screen.getByRole("button", { name: "Remove Paris" }).first())
		.toBeInTheDocument();
});

it("asks before a reload while a new entry's term is still being created, wherever the person is", async () => {
	const { screen, router, server, assignments, openMenu, save, opened } = await openNewPost();
	const paris = hold();
	server.beforeTermCreate = paris.held;
	const input = await openMenu();
	await input.fill("Paris");
	await screen.getByRole("option", { name: "Create “Paris”" }).click();
	await userEvent.keyboard("{Escape}");
	await save();
	await opened();
	await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeVisible();
	expect(reloadIsBlocked()).toBe(true);

	await router.navigate({ to: "/content/$collection", params: { collection: "posts" } });
	expect(reloadIsBlocked()).toBe(true);

	paris.release();
	await vi.waitFor(() => expect(assignments).toEqual([["term_paris_fr"]]));
	await expect.poll(reloadIsBlocked).toBe(false);
});

it("assigns a term chosen while the entry was being created", async () => {
	const { screen, server, creates, assignments, openMenu, save, opened } = await openNewPost();
	const entry = hold();
	server.beforeEntryCreate = entry.held;
	await save();
	await vi.waitFor(() => expect(creates).toHaveLength(1));
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	entry.release();
	await opened();

	await vi.waitFor(() => expect(assignments).toEqual([["term_cuisine_fr"]]));
	await expect
		.element(screen.getByRole("button", { name: "Remove Cuisine" }).first())
		.toBeInTheDocument();
});

it("assigns a term of a taxonomy that arrived while the entry was being created", async () => {
	const taxonomies = hold();
	const { screen, server, creates, assignments, openMenu, save, opened } = await openNewPost({
		beforeTaxonomies: taxonomies.held,
	});
	const entry = hold();
	server.beforeEntryCreate = entry.held;
	await save();
	await vi.waitFor(() => expect(creates).toHaveLength(1));
	taxonomies.release();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	entry.release();
	await opened();

	await vi.waitFor(() => expect(assignments).toEqual([["term_cuisine_fr"]]));
	await expect
		.element(screen.getByRole("button", { name: "Remove Cuisine" }).first())
		.toBeInTheDocument();
});

it("assigns terms whose names were still being looked up when the entry was saved", async () => {
	const { screen, server, assignments, save, opened } = await openNewPost();
	const list = hold();
	const assignment = hold();
	server.beforeTermList = list.held;
	server.beforeAssignment = assignment.held;
	await screen.getByRole("combobox", { name: "Add tag" }).click();
	await expect.element(screen.getByRole("dialog").getByRole("combobox")).toHaveFocus();
	await userEvent.keyboard("cuisine{Enter}Paris{Enter}{Escape}");
	await save();
	await opened();
	await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeVisible();
	expect(reloadIsBlocked()).toBe(true);

	list.release();
	await expect
		.element(screen.getByRole("button", { name: "Remove Cuisine" }).first())
		.toBeInTheDocument();
	await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
	expect(assignments).toEqual([]);
	assignment.release();
	await vi.waitFor(() => expect(assignments.at(-1)).toEqual(["term_cuisine_fr", "term_paris_fr"]));
	await expect
		.element(screen.getByRole("button", { name: "Remove Paris" }).first())
		.toBeInTheDocument();
	await expect.poll(reloadIsBlocked).toBe(false);
});

it("saves an entry whose term was renamed since it was chosen, with the term", async () => {
	const { screen, server, creates, assignments, openMenu, save, opened } = await openNewPost();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await userEvent.keyboard("{Escape}");
	server.terms = [{ ...term("cuisine", "Cooking", "fr"), slug: "cooking" }];
	await save();
	await opened();

	expect(creates.map(({ taxonomies }) => taxonomies)).toEqual([{ tag: ["cuisine"] }, undefined]);
	await vi.waitFor(() => expect(assignments).toEqual([["term_cuisine_fr"]]));
	await expect
		.element(screen.getByRole("button", { name: "Remove Cooking" }).first())
		.toBeInTheDocument();
	expect(screen.getByText("Unknown taxonomy term").query()).toBeNull();
});

it("saves an entry whose term was deleted since it was chosen, and says it couldn't be added", async () => {
	const { screen, server, openMenu, save, opened } = await openNewPost();
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await userEvent.keyboard("{Escape}");
	server.terms = [];
	await save();
	await opened();

	await expect.element(screen.getByText("Couldn’t add Cuisine")).toBeVisible();
	await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Remove Cuisine" }).query()).toBeNull();
});

it("saves the terms that still exist when another one was deleted since it was chosen", async () => {
	const { screen, server, assignments, openMenu, save, opened } = await openNewPost();
	const paris = term("paris", "Paris", "fr");
	server.terms = [...server.terms, paris];
	await openMenu();
	await screen.getByRole("option", { name: /Cuisine/ }).click();
	await screen.getByRole("option", { name: /Paris/ }).click();
	await userEvent.keyboard("{Escape}");
	server.terms = [paris];
	await save();
	await opened();

	await vi.waitFor(() => expect(assignments).toEqual([["term_paris_fr"]]));
	await expect.element(screen.getByText("Couldn’t add Cuisine", { exact: true })).toBeVisible();
	await expect.element(screen.getByText("The term no longer exists.")).toBeVisible();
	expect(screen.getByRole("button", { name: "Try again" }).query()).toBeNull();
	await expect
		.element(screen.getByRole("button", { name: "Remove Paris" }).first())
		.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Remove Cuisine" }).query()).toBeNull();
});

it.each(["before", "after"])(
	"says so when the panel's new term is refused %s the new entry opens",
	async (when) => {
		const { screen, server, creates, save, opened } = await openNewPost();
		const answer = hold();
		const entry = hold();
		server.beforeTermCreate = answer.held.then(() => {
			throw new TypeError("Failed to fetch");
		});
		server.beforeTermCreate.catch(() => undefined);
		if (when === "before") server.beforeEntryCreate = entry.held;
		await screen.getByRole("button", { name: "Choose Tags" }).click();
		await screen.getByRole("searchbox", { name: "Search or create Tags" }).fill("Paris");
		await userEvent.keyboard("{Enter}");
		await userEvent.keyboard("{Escape}");
		await save();
		await vi.waitFor(() => expect(creates).toHaveLength(1));
		if (when === "after") {
			await opened();
			await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeVisible();
		}
		answer.release();

		await expect.element(screen.getByText("Couldn’t add “Paris”")).toBeVisible();
		await expect.element(screen.getByText("Check your connection.")).toBeVisible();
		entry.release();
		await opened();
	},
);

it("only offers to create a term to someone who can", async () => {
	const { screen, openMenu } = await openNewPost({ role: 20 });
	const input = await openMenu();
	await input.fill("Paris");
	await expect.element(screen.getByText("No matches")).toBeVisible();
	expect(screen.getByRole("option", { name: "Create “Paris”" }).query()).toBeNull();
});

it("opens the created entry without a term that couldn't be assigned, and offers to try again", async () => {
	const { screen, server, creates, assignments, openMenu, save, opened } = await openNewPost();
	server.refuseAssignment = true;
	await openMenu();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await userEvent.keyboard("{Escape}");
	await save();
	await opened();

	await expect.element(screen.getByText("No room")).toBeInTheDocument();
	expect(creates).toHaveLength(1);
	await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Remove Travel" }).query()).toBeNull();

	server.refuseAssignment = false;
	await screen.getByRole("button", { name: "Try again" }).click();
	await expect
		.element(screen.getByRole("button", { name: "Remove Travel" }).first())
		.toBeInTheDocument();
	expect(assignments).toEqual([["term_travel_en"]]);
	expect(screen.getByText("No room").query()).toBeNull();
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

it("opens an entry with its header's terms already in place", async () => {
	const terms = hold();
	const { server, title, removeCuisine } = await openSavedPost((prepared) => {
		prepared.beforeAssignedRead = terms.held;
	});
	await vi.waitFor(() => expect(server.entryReads).toBeGreaterThan(0));
	await new Promise((resolve) => {
		setTimeout(resolve, 200);
	});
	expect(title.query()).toBeNull();

	terms.release();
	await expect.element(title).toBeVisible();
	expect(removeCuisine.query()).not.toBeNull();
});

it("reads the header's terms along with the entry on a site without translations", async () => {
	const entry = hold();
	const { server, removeCuisine } = await openSavedPost(
		(prepared) => {
			prepared.beforeEntryRead = entry.held;
		},
		{ translated: false },
	);
	await vi.waitFor(() => expect(server.assignedReads).toBe(1));
	entry.release();
	await expect.element(removeCuisine).toBeVisible();
});

it("opens an entry whose terms are slow without them", async () => {
	const terms = hold();
	const { title, removeCuisine } = await openSavedPost((prepared) => {
		prepared.beforeAssignedRead = terms.held;
	});
	await expect.element(title).toBeVisible();
	expect(removeCuisine.query()).toBeNull();

	await title.fill("Bonsoir");
	terms.release();
	await expect.element(removeCuisine).toBeVisible();
	await expect.element(title).toHaveValue("Bonsoir");
});

it("shows a slow save of a term, and asks before a reload that would lose it", async () => {
	const { screen, router, server, title, removeCuisine } = await openSavedPost();
	await expect.element(title).toBeVisible();
	expect(reloadIsBlocked()).toBe(false);

	const save = hold();
	server.beforeAssignment = save.held;
	await removeCuisine.click();
	await expect.poll(reloadIsBlocked).toBe(true);
	await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();

	// The save goes on when only the page changes.
	await router.navigate({ to: "/content/$collection", params: { collection: "posts" } });
	expect(router.state.location.pathname).toMatch(/\/content\/posts$/);
	expect(screen.getByText("Leave without saving?").query()).toBeNull();
	expect(reloadIsBlocked()).toBe(true);

	await router.navigate({
		to: "/content/$collection/$id",
		params: { collection: "posts", id: "post_1" },
		search: { locale: "fr" },
	});
	await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
	expect(removeCuisine.query()).toBeNull();
	save.release();
	await vi.waitFor(() => expect(server.assignments).toEqual([[]]));
	await expect.element(screen.getByRole("button", { name: "Saving..." })).not.toBeInTheDocument();
	expect(removeCuisine.query()).toBeNull();
});

it.each([
	["a quick press", 0],
	["a slow one", 400],
])("gives the focus back to the terms when %s of Try again closes their menu", async (_, delay) => {
	const { screen, server, removeCuisine } = await openSavedPost();
	await expect.element(removeCuisine).toBeVisible();
	server.refuseAssignment = true;
	const add = screen
		.getByRole("toolbar", { name: "Tags" })
		.getByRole("combobox", { name: "Add tag" });
	await add.click();
	await screen.getByRole("option", { name: /Travel/ }).click();
	await expect.element(screen.getByText("Couldn’t add Travel")).toBeVisible();
	server.refuseAssignment = false;
	await screen.getByRole("button", { name: "Try again" }).click({ delay });

	await vi.waitFor(() =>
		expect(server.assignments).toEqual([["term_cuisine_fr", "term_travel_en"]]),
	);
	await expect.element(screen.getByRole("listbox")).not.toBeInTheDocument();
	await expect.element(add).toHaveFocus();
});
