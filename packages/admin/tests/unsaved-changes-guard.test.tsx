import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "../src/components/ThemeProvider.js";
import type { AdminManifest } from "../src/lib/api/index.js";
import { createAdminRouter } from "../src/router.js";
import { render } from "./utils/render.js";
import { createMockFetch, createTestQueryClient } from "./utils/test-helpers.js";

const MANIFEST: AdminManifest = {
	version: "1.0.0",
	hash: "abc123",
	authMode: "passkey",
	collections: {
		posts: {
			label: "Posts",
			labelSingular: "Post",
			supports: ["drafts"],
			hasSeo: false,
			fields: { title: { kind: "string", label: "Title" } },
		},
		pages: {
			label: "Pages",
			labelSingular: "Page",
			supports: ["drafts"],
			hasSeo: false,
			fields: { title: { kind: "string", label: "Title" } },
		},
	},
	plugins: {},
	taxonomies: [],
	i18n: undefined,
};

const CREATED = {
	id: "post_new",
	type: "posts",
	slug: "unsaved-title",
	status: "draft",
	locale: "en",
	translationGroup: null,
	data: { title: "Unsaved title" },
	authorId: null,
	primaryBylineId: null,
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
	publishedAt: null,
	scheduledAt: null,
	liveRevisionId: null,
	draftRevisionId: null,
};

const OTHER = { ...CREATED, id: "post_other", slug: "other", data: { title: "Other title" } };

const PAGE = { ...OTHER, id: "page_other", type: "pages" };

const PUBLISHED = {
	...CREATED,
	status: "published",
	publishedAt: "2026-01-01T00:00:00Z",
	liveRevisionId: "revision-live",
};

const SCHEDULED = { ...CREATED, status: "scheduled", scheduledAt: "2030-01-01T09:00:00.000Z" };

const ENTRY_PATH = `/_emdash/api/content/posts/${CREATED.id}`;
/** The server's answer to a room join while co-editing is off. */
const SINGLE_EDITOR = { data: { mode: "single-editor" } };

const CONFLICT = { error: { code: "CONFLICT", message: "This entry changed somewhere else." } };
const LOCKED = {
	error: {
		code: "ENTRY_LOCKED",
		message: "Someone else is editing this entry.",
		details: { userId: "user_02" },
	},
};

async function renderEditor(
	open: (
		router: ReturnType<typeof createAdminRouter>,
		queryClient: ReturnType<typeof createTestQueryClient>,
	) => Promise<void>,
) {
	const queryClient = createTestQueryClient();
	const router = createAdminRouter(queryClient);
	if (!i18n.locale) i18n.loadAndActivate({ locale: "en", messages: {} });

	function TestApp() {
		return (
			<I18nProvider i18n={i18n}>
				<ThemeProvider defaultTheme="light">
					<Toasty>
						<QueryClientProvider client={queryClient}>
							<RouterProvider router={router} />
						</QueryClientProvider>
					</Toasty>
				</ThemeProvider>
			</I18nProvider>
		);
	}

	await open(router, queryClient);
	const screen = await render(<TestApp />);
	const title = screen.getByRole("textbox", { name: "Title", exact: true });
	await expect.element(title).toBeVisible();
	return { queryClient, router, screen, title };
}

function renderNewEntry() {
	return renderEditor((router) =>
		router.navigate({ to: "/content/$collection/new", params: { collection: "posts" } }),
	);
}

function renderSavedEntry() {
	return renderEditor((router) =>
		router.navigate({
			to: "/content/$collection/$id",
			params: { collection: "posts", id: CREATED.id },
		}),
	);
}

/** Collects the body of every PUT sent from now on. */
function recordPuts() {
	const bodies: Array<{ data?: unknown }> = [];
	const send = globalThis.fetch;
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		if (init?.method === "PUT" && typeof init.body === "string") bodies.push(JSON.parse(init.body));
		return send(input, init);
	}) as typeof fetch;
	return bodies;
}

/** Holds the answer to every read of an entry, the saved one by default, until `release`. */
function holdEntryReads(id = CREATED.id, collection = "posts") {
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const send = globalThis.fetch;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const answer = await send(input, init);
		const read = typeof input === "string" && input.includes(`/content/${collection}/${id}`);
		if (read && (init?.method ?? "GET") === "GET") await released;
		return answer;
	}) as typeof fetch;
	return { release };
}

/** Holds every `method` request from now on until `release`; `requested` settles once one is sent, `answered` once one has its response. */
function holdWrites(method: string) {
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let request = () => {};
	const requested = new Promise<void>((resolve) => {
		request = resolve;
	});
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const send = globalThis.fetch;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		if (init?.method !== method) return send(input, init);
		request();
		await released;
		const response = await send(input, init);
		answer();
		return response;
	}) as typeof fetch;
	return { release, requested, answered };
}

const holdPuts = () => holdWrites("PUT");

function reloadIsBlocked() {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

function leaveForPostList(router: ReturnType<typeof createAdminRouter>) {
	return router.navigate({ to: "/content/$collection", params: { collection: "posts" } });
}

function openPost(router: ReturnType<typeof createAdminRouter>, id: string, collection = "posts") {
	return router.navigate({ to: "/content/$collection/$id", params: { collection, id } });
}

type Screen = Awaited<ReturnType<typeof render>>;

/** Collects every write sent to an entry from now on, leaving out its edit lock and its co-editing room. */
function recordEntryWrites() {
	const writes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
	const send = globalThis.fetch;
	globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		if (
			typeof input === "string" &&
			input.includes("/content/") &&
			!input.includes("/lock") &&
			!input.includes("/room") &&
			method !== "GET"
		) {
			const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
			writes.push({ method, path: input, body });
		}
		return send(input, init);
	}) as typeof fetch;
	return writes;
}

/** Answers every publication date change of the saved entry with a conflict, held until `release`. */
function refuseDateChanges() {
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const send = globalThis.fetch;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		if (
			typeof input === "string" &&
			input.startsWith(ENTRY_PATH) &&
			init?.method === "PUT" &&
			typeof init.body === "string" &&
			"publishedAt" in JSON.parse(init.body)
		) {
			await released;
			const headers = { "Content-Type": "application/json" };
			return new Response(JSON.stringify(CONFLICT), { status: 409, headers });
		}
		return send(input, init);
	}) as typeof fetch;
	return { release };
}

async function publishNow(screen: Screen) {
	screen.getByRole("button", { name: "Publish now", exact: true }).element().click();
	const confirm = screen.getByRole("dialog", { name: "Publish now?" });
	await expect.element(confirm).toBeVisible();
	confirm.getByRole("button", { name: "Publish now", exact: true }).element().click();
}

async function unpublish(screen: Screen) {
	screen
		.getByRole("button", { name: /^Unpublish (Post|Page)$/ })
		.element()
		.click();
	const confirm = screen.getByRole("dialog", { name: /^Unpublish (Post|Page)\?$/ });
	await expect.element(confirm).toBeVisible();
	confirm.getByRole("button", { name: "Unpublish", exact: true }).element().click();
}

async function changePublicationDate(screen: Screen) {
	screen
		.getByRole("button", { name: /Change publication date/ })
		.element()
		.click();
	const dialog = screen.getByRole("dialog", { name: "Change publication date" });
	await dialog.getByRole("textbox", { name: "Minute" }).fill("07");
	dialog.getByRole("button", { name: "Save date", exact: true }).element().click();
}

function localDateKey(date: Date) {
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
}

const ACTIONS: Array<{
	title: string;
	item: object;
	act: (screen: Screen) => Promise<void> | void;
	write: Record<string, unknown>;
}> = [
	{
		title: "publishes the entry Publish was clicked on",
		item: CREATED,
		act: publishNow,
		write: { method: "POST", path: `${ENTRY_PATH}/publish?locale=en`, body: { _rev: "rev-2" } },
	},
	{
		title: "unpublishes the entry Unpublish was clicked on",
		item: PUBLISHED,
		act: unpublish,
		write: { method: "POST", path: `${ENTRY_PATH}/unpublish?locale=en`, body: { _rev: "rev-2" } },
	},
	{
		title: "schedules the entry the schedule was set on",
		item: CREATED,
		act: async (screen) => {
			screen.getByRole("button", { name: "Schedule", exact: true }).element().click();
			const dialog = screen.getByRole("dialog", { name: "Schedule publication" });
			await expect.element(dialog).toBeVisible();
			const tomorrow = new Date();
			tomorrow.setDate(tomorrow.getDate() + 1);
			const day = dialog
				.element()
				.querySelector<HTMLButtonElement>(`[data-day="${localDateKey(tomorrow)}"] button`);
			expect(day).not.toBeNull();
			day!.click();
			await dialog.getByRole("textbox", { name: "Hour" }).fill("09");
			await dialog.getByRole("textbox", { name: "Minute" }).fill("00");
			dialog.getByRole("button", { name: "Schedule", exact: true }).element().click();
		},
		write: { method: "POST", path: `${ENTRY_PATH}/schedule?locale=en` },
	},
	{
		title: "removes the schedule from the entry it was removed on",
		item: SCHEDULED,
		act: (screen) => {
			screen.getByRole("button", { name: "Remove schedule" }).element().click();
		},
		write: { method: "DELETE", path: `${ENTRY_PATH}/schedule?locale=en` },
	},
	{
		title: "changes the publication date of the entry it was set on",
		item: PUBLISHED,
		act: changePublicationDate,
		write: {
			method: "PUT",
			path: `${ENTRY_PATH}?locale=en`,
			body: { publishedAt: expect.any(String), _rev: "rev-2" },
		},
	},
];

describe("leaving the content editor", () => {
	let mockFetch: ReturnType<typeof createMockFetch>;

	beforeEach(() => {
		mockFetch = createMockFetch();
		mockFetch
			.on("GET", "/_emdash/api/manifest", { data: MANIFEST })
			.on("GET", "/_emdash/api/auth/me", { data: { id: "user_01", role: 50 } })
			.on("GET", "/_emdash/api/bylines", { data: { items: [], nextCursor: null } })
			.on("GET", "/_emdash/api/content/posts?", { data: { items: [], nextCursor: null } })
			.on("POST", "/_emdash/api/content/posts", { data: { item: CREATED, _rev: "rev-1" } })
			.on("GET", "/_emdash/api/content/posts/post_new", { data: { item: CREATED } });
	});

	afterEach(() => {
		mockFetch.restore();
	});

	it("leaves an untouched new entry without asking", async () => {
		const { router, screen } = await renderNewEntry();

		await leaveForPostList(router);

		expect(router.state.location.pathname).toMatch(/\/content\/posts$/);
		expect(screen.container.ownerDocument.querySelector('[role="dialog"]')).toBeNull();
	});

	it("asks before discarding typed content, and stays when told to", async () => {
		const { router, screen, title } = await renderNewEntry();
		await title.fill("Unsaved title");

		// A navigation the blocker cancels never settles, so it is not awaited.
		void leaveForPostList(router);
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toHaveTextContent("Leave without saving?");
		screen.getByRole("button", { name: "Stay" }).element().click();
		await expect.element(dialog).not.toBeInTheDocument();

		expect(router.state.location.pathname).toMatch(/\/content\/posts\/new$/);
		await expect.element(title).toHaveValue("Unsaved title");

		const left = leaveForPostList(router);
		await expect.element(screen.getByRole("dialog")).toBeVisible();
		screen.getByRole("button", { name: "Leave" }).element().click();
		await left;

		expect(router.state.location.pathname).toMatch(/\/content\/posts$/);
	});

	it("asks the browser to confirm a reload once the entry has changes", async () => {
		const { title } = await renderNewEntry();

		expect(reloadIsBlocked()).toBe(false);
		await title.fill("Unsaved title");
		await expect.poll(reloadIsBlocked).toBe(true);
	});

	it("opens the created entry after Save without asking", async () => {
		const { router, screen, title } = await renderNewEntry();
		await title.fill("Unsaved title");

		screen.getByRole("button", { name: "Save" }).element().click();

		await expect.poll(() => router.state.location.pathname).toMatch(/\/content\/posts\/post_new$/);
		expect(screen.container.ownerDocument.querySelector('[role="dialog"]')).toBeNull();
	});

	it("saves a saved entry's edits on leaving before the autosave runs", async () => {
		const puts = recordPuts();
		const { router, screen, title } = await renderSavedEntry();
		await title.fill("Edited title");
		expect(puts).toHaveLength(0);

		await leaveForPostList(router);

		expect(router.state.location.pathname).toMatch(/\/content\/posts$/);
		expect(screen.container.ownerDocument.querySelector('[role="dialog"]')).toBeNull();
		await expect.poll(() => puts.at(-1)?.data).toEqual({ title: "Edited title" });
	});

	it("counts a saved entry's edits as saved once Save succeeds, before the entry is read again", async () => {
		mockFetch.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
			data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
		});
		const { screen, title } = await renderSavedEntry();
		await title.fill("Edited title");
		await expect.poll(reloadIsBlocked).toBe(true);

		holdEntryReads();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();

		await expect.poll(reloadIsBlocked).toBe(false);
	});

	it("keeps what a Save stored in an entry opened by its slug, before the entry is read again", async () => {
		const path = `/_emdash/api/content/posts/${CREATED.slug}`;
		mockFetch
			.on("GET", path, { data: { item: CREATED, _rev: "rev-1" } })
			.on("POST", `${path}/room`, SINGLE_EDITOR)
			.on("PUT", `${path}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
		const { screen, title } = await renderEditor((router) => openPost(router, CREATED.slug));
		await title.fill("Edited title");
		await expect.poll(reloadIsBlocked).toBe(true);

		holdEntryReads(CREATED.slug);
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.poll(reloadIsBlocked).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));

		await expect.element(title).toHaveValue("Edited title");
	});

	it("keeps what a Save stored while its schedule is removed before the entry is read again", async () => {
		const data = { title: "Edited title" };
		const unscheduled = { data: { item: { ...CREATED, data }, _rev: "rev-3" } };
		mockFetch
			.on("GET", ENTRY_PATH, { data: { item: SCHEDULED, _rev: "rev-1" } })
			.on("DELETE", `${ENTRY_PATH}/schedule?locale=en`, unscheduled);
		const { queryClient, screen, title } = await renderEditor((router) =>
			openPost(router, CREATED.id),
		);
		await title.fill("Edited title");
		await expect.poll(reloadIsBlocked).toBe(true);
		const writes = recordEntryWrites();

		mockFetch.on("GET", ENTRY_PATH, { data: { item: { ...SCHEDULED, data }, _rev: "rev-2" } });
		const reads = holdEntryReads();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.poll(reloadIsBlocked).toBe(false);
		mockFetch.on("GET", ENTRY_PATH, unscheduled);
		screen.getByRole("button", { name: "Remove schedule" }).element().click();
		await expect.poll(() => writes.length).toBe(2);
		await expect.poll(() => queryClient.isMutating()).toBe(0);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await expect.element(title).toHaveValue("Edited title");

		reads.release();
		await expect
			.element(screen.getByRole("button", { name: "Schedule", exact: true }))
			.toBeVisible();
		await expect.element(title).toHaveValue("Edited title");
	});

	it("publishes an entry whose failed Save was undone", async () => {
		mockFetch
			.on("GET", ENTRY_PATH, { data: { item: CREATED, _rev: "rev-1" } })
			.on(
				"PUT",
				`${ENTRY_PATH}?locale=en`,
				{ error: { code: "INTERNAL", message: "The server is down." } },
				500,
			);
		const { screen, title } = await renderSavedEntry();
		const writes = recordEntryWrites();
		await title.fill("Edited title");
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.element(screen.getByText("The server is down.").first()).toBeVisible();
		await title.fill(CREATED.data.title);
		await publishNow(screen);

		await expect.poll(() => writes.length).toBe(2);
		expect(writes[1]).toMatchObject({
			method: "POST",
			path: `${ENTRY_PATH}/publish?locale=en`,
		});
	});

	it("shows that the schedule is gone when a read from before its removal arrives after another entry is opened", async () => {
		const unscheduled = { data: { item: CREATED, _rev: "rev-3" } };
		mockFetch
			.on("GET", ENTRY_PATH, { data: { item: SCHEDULED, _rev: "rev-1" } })
			.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
			.on("POST", `/_emdash/api/content/posts/${OTHER.id}/room`, SINGLE_EDITOR)
			.on("PUT", `${ENTRY_PATH}?locale=en`, { data: { item: SCHEDULED, _rev: "rev-2" } })
			.on("DELETE", `${ENTRY_PATH}/schedule?locale=en`, unscheduled);
		const { queryClient, router, screen, title } = await renderEditor((start, client) => {
			client.setQueryDefaults(["content"], { gcTime: Infinity, staleTime: Infinity });
			return openPost(start, CREATED.id);
		});
		await title.fill("Edited title");
		await expect.poll(reloadIsBlocked).toBe(true);
		const reads = holdEntryReads();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.poll(reloadIsBlocked).toBe(false);
		mockFetch.on("GET", ENTRY_PATH, unscheduled);
		const removal = holdWrites("DELETE");
		screen.getByRole("button", { name: "Remove schedule" }).element().click();
		await removal.requested;
		await openPost(router, OTHER.id);
		await expect.element(title).toHaveValue("Other title");
		removal.release();
		await removal.answered;
		await expect.poll(() => queryClient.isMutating()).toBe(0);
		reads.release();
		await new Promise((resolve) => setTimeout(resolve, 50));
		await openPost(router, CREATED.id);

		await expect
			.element(screen.getByRole("button", { name: "Schedule", exact: true }))
			.toBeVisible();
	});

	it("leaves a saved entry moved to the trash without saving or asking", async () => {
		mockFetch.on("DELETE", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, { data: {} });
		const puts = recordPuts();
		const { router, screen, title } = await renderSavedEntry();
		await title.fill("Edited title");

		screen.getByRole("button", { name: "Move to Trash" }).element().click();
		const confirm = screen.getByRole("dialog", { name: "Move to Trash?" });
		await expect.element(confirm).toBeVisible();
		confirm.getByRole("button", { name: "Move to Trash" }).element().click();

		await expect.poll(() => router.state.location.pathname).toMatch(/\/content\/posts$/);
		expect(screen.getByRole("dialog", { name: "Leave without saving?" }).query()).toBeNull();
		expect(puts).toHaveLength(0);
	});

	it("keeps the next entry clean when a Save sent from the previous one lands after the switch", async () => {
		mockFetch
			.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
			.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
		// Kept in the cache, so switching entries keeps the editor mounted.
		const { router, screen, title } = await renderEditor((start, queryClient) => {
			queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, OTHER.id);
		});
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		const save = holdPuts();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
		await openPost(router, OTHER.id);
		await expect.element(title).toHaveValue("Other title");
		save.release();
		await save.answered;
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(reloadIsBlocked()).toBe(false);
	});

	it("asks before leaving an entry whose edits match a Publish still running on the previous one", async () => {
		const twin = { ...CREATED, id: "post_twin" };
		mockFetch.on("GET", `/_emdash/api/content/posts/${twin.id}`, { data: { item: twin } });
		const { router, screen, title } = await renderEditor((start, queryClient) => {
			queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, twin.id);
		});
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		holdPuts();
		screen.getByRole("button", { name: "Publish now", exact: true }).element().click();
		const confirm = screen.getByRole("dialog", { name: "Publish now?" });
		await expect.element(confirm).toBeVisible();
		confirm.getByRole("button", { name: "Publish now", exact: true }).element().click();
		await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
		await openPost(router, twin.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		void leaveForPostList(router);

		await expect
			.element(screen.getByRole("dialog", { name: "Leave without saving?" }))
			.toBeVisible();
	});

	it("saves an entry's edits on leaving when they match an autosave that landed on the previous one", async () => {
		const twin = { ...CREATED, id: "post_twin" };
		mockFetch
			.on("GET", `/_emdash/api/content/posts/${twin.id}`, { data: { item: twin } })
			.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			})
			.on("PUT", `/_emdash/api/content/posts/${twin.id}?locale=en`, {
				data: { item: { ...twin, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
		const { router, title } = await renderEditor((start, queryClient) => {
			queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, twin.id);
		});
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		const puts = recordPuts();
		await title.fill("Edited title");
		await expect.poll(() => puts.length, { timeout: 5000 }).toBe(1);
		await expect.poll(reloadIsBlocked).toBe(false);
		await openPost(router, twin.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		await leaveForPostList(router);

		expect(puts.map((put) => put.data)).toEqual([
			{ title: "Edited title" },
			{ title: "Edited title" },
		]);
	});

	it("keeps an entry reopened while its Save was on the way from sending its old content", async () => {
		mockFetch
			.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
			.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
		const { router, screen, title } = await renderEditor((start, queryClient) => {
			queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, OTHER.id);
		});
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		const puts = recordPuts();
		const save = holdPuts();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
		await openPost(router, OTHER.id);
		await expect.element(title).toHaveValue("Other title");
		holdEntryReads();
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		save.release();
		await save.answered;
		await new Promise((resolve) => setTimeout(resolve, 50));

		await leaveForPostList(router);

		expect(puts.map((put) => put.data)).toEqual([{ title: "Edited title" }]);
	});

	it.each([
		["leaves at once", true],
		["stays past the autosave delay", false],
	])(
		"keeps an entry reopened while its autosave was on the way from sending its old content when the writer %s",
		async (_writer, leave) => {
			mockFetch
				.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
				.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
					data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
				});
			const { router, title } = await renderEditor((start, queryClient) => {
				queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
				return openPost(start, OTHER.id);
			});
			await openPost(router, CREATED.id);
			await expect.element(title).toHaveValue("Unsaved title");

			const autosave = holdPuts();
			const puts = recordPuts();
			await title.fill("Edited title");
			await expect.poll(() => puts.length, { timeout: 5000 }).toBe(1);
			await openPost(router, OTHER.id);
			await expect.element(title).toHaveValue("Other title");
			holdEntryReads();
			await openPost(router, CREATED.id);
			await expect.element(title).toHaveValue("Unsaved title");
			autosave.release();
			await expect.element(title).toHaveValue("Edited title");

			if (leave) await leaveForPostList(router);
			else await new Promise((resolve) => setTimeout(resolve, 3000));

			expect(puts.map((put) => put.data)).toEqual([{ title: "Edited title" }]);
		},
		10_000,
	);

	it("after switching entries, saves a revert made while the autosave is on its way", async () => {
		mockFetch
			.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
			.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
		const { router, title } = await renderEditor((start, queryClient) => {
			queryClient.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, CREATED.id);
		});
		await openPost(router, OTHER.id);
		await expect.element(title).toHaveValue("Other title");
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");

		const autosave = holdPuts();
		const puts = recordPuts();
		await title.fill("Edited title");
		await expect.poll(() => puts.length, { timeout: 5000 }).toBe(1);
		await title.fill("Unsaved title");
		autosave.release();

		await expect.poll(() => puts.length, { timeout: 5000 }).toBe(2);
		expect(puts.at(-1)?.data).toEqual({ title: "Unsaved title" });
		await expect.element(title).toHaveValue("Unsaved title");
	}, 10_000);

	it.each([
		["an autosave", "a conflict", CONFLICT, "Autosave failed"],
		["an autosave", "another editor's lock", LOCKED, "Autosave failed"],
		["a Save", "a conflict", CONFLICT, "Failed to save"],
		["a Save", "another editor's lock", LOCKED, "Failed to save"],
	] as const)(
		"reports %s refused because of %s after the editor has closed",
		async (write, _refusal, body, toast) => {
			mockFetch.on("PUT", `/_emdash/api/content/posts/${CREATED.id}?locale=en`, body, 409);
			const { router, screen, title } = await renderSavedEntry();
			await title.fill("Edited title");

			const put = holdPuts();
			if (write === "a Save") {
				screen.getByRole("button", { name: "Save", exact: true }).element().click();
				await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
			}
			await leaveForPostList(router);
			put.release();

			await expect.element(screen.getByText(toast)).toBeVisible();
		},
	);

	describe("after a failed autosave", () => {
		beforeEach(() => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("asks before leaving a saved entry", async () => {
			mockFetch.on(
				"PUT",
				`/_emdash/api/content/posts/${CREATED.id}?locale=en`,
				{ error: { code: "INTERNAL_ERROR", message: "Unavailable" } },
				500,
			);
			const puts = recordPuts();
			const { router, screen, title } = await renderSavedEntry();
			await title.fill("Edited title");
			await vi.advanceTimersByTimeAsync(2500);
			expect(puts).toHaveLength(1);

			void leaveForPostList(router);
			const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
			await expect.element(dialog).toBeVisible();
			screen.getByRole("button", { name: "Stay" }).element().click();

			await expect.element(dialog).not.toBeInTheDocument();
			expect(router.state.location.pathname).toMatch(/\/content\/posts\/post_new$/);
		});

		it("saves on leaving again once a Save has gone through", async () => {
			const url = `/_emdash/api/content/posts/${CREATED.id}?locale=en`;
			mockFetch.on("PUT", url, { error: { code: "INTERNAL_ERROR", message: "Unavailable" } }, 500);
			const puts = recordPuts();
			const { router, screen, title } = await renderSavedEntry();
			await title.fill("Edited title");
			await vi.advanceTimersByTimeAsync(2500);
			expect(puts).toHaveLength(1);

			const saved = { ...CREATED, data: { title: "Saved title" } };
			mockFetch
				.on("PUT", url, { data: { item: saved, _rev: "rev-2" } })
				.on("GET", `/_emdash/api/content/posts/${CREATED.id}`, { data: { item: saved } });
			screen.getByRole("button", { name: "Save", exact: true }).element().click();
			await expect.element(title).toHaveValue("Saved title");
			await title.fill("Edited again");

			void leaveForPostList(router);

			await expect.poll(() => router.state.location.pathname).toMatch(/\/content\/posts$/);
			expect(puts.at(-1)?.data).toEqual({ title: "Edited again" });
		});
	});
});

describe.each([
	["the same collection", OTHER],
	["another collection", PAGE],
])("switching to an entry in %s while a save is on its way", (_, other) => {
	let mockFetch: ReturnType<typeof createMockFetch>;

	beforeEach(() => {
		mockFetch = createMockFetch();
		mockFetch
			.on("GET", "/_emdash/api/manifest", { data: MANIFEST })
			.on("GET", "/_emdash/api/auth/me", { data: { id: "user_01", role: 50 } })
			.on("GET", "/_emdash/api/bylines", { data: { items: [], nextCursor: null } })
			.on("GET", "/_emdash/api/content/posts?", { data: { items: [], nextCursor: null } })
			.on("GET", "/_emdash/api/content/pages?", { data: { items: [], nextCursor: null } })
			.on("POST", `${ENTRY_PATH}/room`, SINGLE_EDITOR)
			.on("POST", `/_emdash/api/content/posts/${OTHER.id}/room`, SINGLE_EDITOR)
			.on("POST", `/_emdash/api/content/pages/${PAGE.id}/room`, SINGLE_EDITOR)
			.on("GET", `/_emdash/api/content/posts/${OTHER.id}`, { data: { item: OTHER } })
			.on("GET", `/_emdash/api/content/pages/${PAGE.id}`, { data: { item: PAGE } })
			.on("PUT", `${ENTRY_PATH}?locale=en`, {
				data: { item: { ...CREATED, data: { title: "Edited title" } }, _rev: "rev-2" },
			});
	});

	afterEach(() => {
		mockFetch.restore();
	});

	/** Opens `item` from `other`, after `prepare` there, edits it, then starts `act` and edits `other` before the save lands. */
	async function actThenSwitch(
		item: object,
		act: (screen: Screen) => Promise<void> | void,
		prepare?: (screen: Screen) => Promise<void>,
	) {
		mockFetch.on("GET", ENTRY_PATH, { data: { item, _rev: "rev-1" } });
		const { queryClient, router, screen, title } = await renderEditor((start, client) => {
			client.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, other.id, other.type);
		});
		await prepare?.(screen);
		const writes = recordEntryWrites();
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");

		const save = holdPuts();
		await act(screen);
		await save.requested;
		await openPost(router, other.id, other.type);
		await expect.element(title).toHaveValue("Other title");
		await title.fill("Edited other title");
		save.release();
		await save.answered;

		await expect.poll(() => writes.length).toBe(2);
		return { queryClient, screen, title, writes };
	}

	for (const { title: action, item, act, write } of ACTIONS) {
		it(`${action} once its save lands`, async () => {
			const { writes } = await actThenSwitch(item, act);

			expect(writes[1]).toMatchObject(write);
		});
	}

	/** Opens the saved entry from `other`, edits it, and holds the autosave that sends the edit. */
	async function holdAutosave() {
		mockFetch
			.on("GET", ENTRY_PATH, { data: { item: CREATED, _rev: "rev-1" } })
			.on("POST", `${ENTRY_PATH}/publish?locale=en`, { data: { item: PUBLISHED } });
		const editor = await renderEditor((start, client) => {
			client.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, other.id, other.type);
		});
		await openPost(editor.router, CREATED.id);
		await expect.element(editor.title).toHaveValue("Unsaved title");
		const autosave = holdPuts();
		const writes = recordEntryWrites();
		await editor.title.fill("Edited title");
		await expect.poll(() => writes.length, { timeout: 5000 }).toBe(1);
		return { ...editor, autosave, writes };
	}

	it("publishes the entry Publish was clicked on when its save waited for an autosave", async () => {
		const { router, screen, title, autosave, writes } = await holdAutosave();
		await title.fill("Edited again");
		await publishNow(screen);
		await openPost(router, other.id, other.type);
		await expect.element(title).toHaveValue("Other title");
		autosave.release();

		await expect.poll(() => writes.length).toBe(3);
		expect(writes.slice(1)).toMatchObject([
			{
				method: "PUT",
				path: `${ENTRY_PATH}?locale=en`,
				body: { data: { title: "Edited again" }, _rev: "rev-2" },
			},
			{ method: "POST", path: `${ENTRY_PATH}/publish?locale=en`, body: { _rev: "rev-2" } },
		]);
	}, 10_000);

	it("publishes what an autosave is still sending when its entry is opened again", async () => {
		const { router, screen, title, autosave, writes } = await holdAutosave();
		const saved = { ...CREATED, data: { title: "Edited title" } };
		await openPost(router, other.id, other.type);
		await expect.element(title).toHaveValue("Other title");
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await expect.element(title).toBeEnabled();
		await publishNow(screen);
		mockFetch
			.on("GET", ENTRY_PATH, { data: { item: saved, _rev: "rev-2" } })
			.on("POST", `${ENTRY_PATH}/publish?locale=en`, {
				data: { item: { ...PUBLISHED, data: saved.data }, _rev: "rev-3" },
			});
		autosave.release();

		await expect.poll(() => writes.length).toBe(2);
		expect(writes[1]).toMatchObject({
			method: "POST",
			path: `${ENTRY_PATH}/publish?locale=en`,
			body: { _rev: "rev-2" },
		});
		await expect.element(title).toHaveValue("Edited title");
	}, 10_000);

	/** Edits `item`, clicks Save, and opens it again from `other` while the save is held. */
	async function reopenDuringSave(item: object) {
		mockFetch.on("GET", ENTRY_PATH, { data: { item, _rev: "rev-1" } });
		const editor = await renderEditor((start, client) => {
			client.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, other.id, other.type);
		});
		const { router, screen, title } = editor;
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await title.fill("Edited title");
		const writes = recordEntryWrites();
		const save = holdPuts();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();
		await expect.element(screen.getByRole("button", { name: "Saving..." })).toBeVisible();
		await openPost(router, other.id, other.type);
		await expect.element(title).toHaveValue("Other title");
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		await expect.element(title).toBeEnabled();
		return { ...editor, save, writes };
	}

	for (const { title: action, item, act, write } of ACTIONS) {
		it(`${action} without sending its old content when it is opened again during its Save`, async () => {
			const { screen, title, save, writes } = await reopenDuringSave(item);
			await act(screen);
			const saved = { ...item, data: { title: "Edited title" } };
			const answer = { data: { item: saved, _rev: "rev-3" } };
			mockFetch
				.on("GET", ENTRY_PATH, { data: { item: saved, _rev: "rev-3" } })
				.on("POST", `${ENTRY_PATH}/publish?locale=en`, answer)
				.on("POST", `${ENTRY_PATH}/unpublish?locale=en`, answer)
				.on("POST", `${ENTRY_PATH}/schedule?locale=en`, answer)
				.on("DELETE", `${ENTRY_PATH}/schedule?locale=en`, answer);
			save.release();

			await expect.poll(() => writes.length).toBe(2);
			expect(writes[1]).toMatchObject(write);
			await expect.element(title).toHaveValue("Edited title");
		});
	}

	for (const { title: action, item, act } of ACTIONS) {
		it(`only ${action} if the Save it waits for succeeds`, async () => {
			const { screen, save, writes } = await reopenDuringSave(item);
			await act(screen);
			mockFetch.on(
				"PUT",
				`${ENTRY_PATH}?locale=en`,
				{ error: { code: "INTERNAL", message: "The server is down." } },
				500,
			);
			save.release();

			await expect.element(screen.getByText("The server is down.").first()).toBeVisible();
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(writes).toHaveLength(1);
		});
	}

	it("shows what an autosave saved when its entry is opened again before the other one has loaded", async () => {
		mockFetch.on("GET", ENTRY_PATH, { data: { item: CREATED, _rev: "rev-1" } });
		const { router, title } = await renderEditor((start, client) => {
			client.setQueryDefaults(["content"], { gcTime: Infinity });
			return openPost(start, CREATED.id);
		});
		const autosave = holdPuts();
		const writes = recordEntryWrites();
		await title.fill("Edited title");
		await expect.poll(() => writes.length, { timeout: 5000 }).toBe(1);
		holdEntryReads(other.id, other.type);
		await openPost(router, other.id, other.type);
		await expect.element(title).not.toBeInTheDocument();
		await openPost(router, CREATED.id);
		await expect.element(title).toHaveValue("Unsaved title");
		autosave.release();

		await expect.element(title).toHaveValue("Edited title");
	}, 10_000);

	it("shows what an autosave saved when its entry is opened again before it is read", async () => {
		const { queryClient, router, title, autosave } = await holdAutosave();
		await openPost(router, other.id, other.type);
		await expect.element(title).toHaveValue("Other title");
		autosave.release();
		await expect.poll(() => queryClient.isMutating()).toBe(0);

		holdEntryReads();
		await openPost(router, CREATED.id);

		await expect.element(title).toHaveValue("Edited title");
	}, 10_000);

	for (const {
		action,
		button,
		landedButton,
		expectOtherActionHeld,
		item,
		act,
		endpoint,
		landed,
		notice,
	} of [
		{
			action: "Publish",
			button: /Publish now$/,
			landedButton: /Unpublish (Post|Page)$/,
			expectOtherActionHeld: async (screen: Screen) => {
				await expect
					.element(screen.getByRole("button", { name: "Schedule", exact: true }))
					.toBeDisabled();
			},
			item: CREATED,
			act: publishNow,
			endpoint: "publish",
			landed: PUBLISHED,
			notice: "Content is now live",
		},
		{
			action: "Unpublish",
			button: /Unpublish (Post|Page)$/,
			landedButton: /Publish now$/,
			expectOtherActionHeld: async (screen: Screen) => {
				await changePublicationDate(screen);
				const dialog = screen.getByRole("dialog", { name: "Change publication date" });
				await expect
					.element(dialog.getByText("A publishing action is already in progress"))
					.toBeVisible();
				dialog.getByRole("button", { name: "Cancel", exact: true }).element().click();
				await expect.element(dialog).not.toBeInTheDocument();
			},
			item: PUBLISHED,
			act: unpublish,
			endpoint: "unpublish",
			landed: CREATED,
			notice: "Content removed from public view",
		},
	]) {
		it(`leaves the entry now open as it was once ${action} lands`, async () => {
			const otherPath = `/_emdash/api/content/${other.type}/${other.id}`;
			mockFetch
				.on("GET", otherPath, { data: { item: other, _rev: "rev-other" } })
				.on("PUT", `${otherPath}?locale=en`, { data: { item: other, _rev: "rev-other" } })
				.on("POST", `${otherPath}/${endpoint}?locale=en`, CONFLICT, 409)
				.on("POST", `${ENTRY_PATH}/${endpoint}?locale=en`, {
					data: { item: { ...landed, data: { title: "Edited title" } }, _rev: "rev-3" },
				});
			const { screen, title, writes } = await actThenSwitch(item, act);
			await expect.element(screen.getByText(notice)).toBeVisible();
			await expect.element(title).toHaveValue("Edited other title");

			screen.getByRole("button", { name: "Save", exact: true }).element().click();

			await expect.poll(() => writes.length).toBe(3);
			expect(writes[2]).toMatchObject({
				method: "PUT",
				path: `${otherPath}?locale=en`,
				body: { _rev: "rev-other" },
			});
		});

		it(`sends ${action} for an entry opened while ${action} still runs on the previous one`, async () => {
			const otherPath = `/_emdash/api/content/${other.type}/${other.id}`;
			const opened = {
				...item,
				id: other.id,
				type: other.type,
				slug: other.slug,
				data: other.data,
			};
			mockFetch
				.on("GET", ENTRY_PATH, { data: { item, _rev: "rev-1" } })
				.on("POST", `${ENTRY_PATH}/${endpoint}?locale=en`, { data: { item: landed } })
				.on("GET", otherPath, { data: { item: opened, _rev: "rev-other" } })
				.on("PUT", `${otherPath}?locale=en`, { data: { item: opened, _rev: "rev-other-2" } })
				.on("POST", `${otherPath}/${endpoint}?locale=en`, { data: { item: opened } });
			// The other entry isn't cached, so the editor mounts again for it.
			const { router, screen, title } = await renderEditor((start) => openPost(start, CREATED.id));
			const writes = recordEntryWrites();
			await title.fill("Edited title");
			const save = holdPuts();
			await act(screen);
			await save.requested;
			await openPost(router, other.id, other.type);
			await expect.element(title).toHaveValue("Other title");

			await title.fill("Edited other title");
			await act(screen);
			save.release();

			await expect.poll(() => writes.length).toBe(4);
			expect(writes.slice(2)).toMatchObject([
				{ method: "PUT", path: `${otherPath}?locale=en` },
				{
					method: "POST",
					path: `${otherPath}/${endpoint}?locale=en`,
					body: { _rev: "rev-other-2" },
				},
			]);
		});

		it(`keeps publishing actions from starting on an entry reopened while its ${action} still runs`, async () => {
			const saved = { ...landed, data: { title: "Edited title" } };
			mockFetch
				.on("GET", ENTRY_PATH, { data: { item, _rev: "rev-1" } })
				.on("POST", `${ENTRY_PATH}/${endpoint}?locale=en`, {
					data: { item: saved, _rev: "rev-3" },
				});
			const { router, screen, title } = await renderEditor((start) => openPost(start, CREATED.id));
			const writes = recordEntryWrites();
			await title.fill("Edited title");
			const save = holdPuts();
			await act(screen);
			await save.requested;
			await openPost(router, other.id, other.type);
			await expect.element(title).toHaveValue("Other title");
			await openPost(router, CREATED.id);
			await expect.element(title).toHaveValue("Unsaved title");
			await expect.element(screen.getByRole("button", { name: button })).toBeDisabled();
			await expectOtherActionHeld(screen);

			mockFetch.on("GET", ENTRY_PATH, { data: { item: saved, _rev: "rev-3" } });
			save.release();

			await expect.element(title).toHaveValue("Edited title");
			await expect.element(screen.getByRole("button", { name: landedButton })).toBeEnabled();
			expect(writes).toHaveLength(2);
		});
	}

	it("keeps the conflict notice of the entry now open when the previous entry's date change conflicts", async () => {
		const otherPath = `/_emdash/api/content/${other.type}/${other.id}`;
		const datedOther = { ...other, status: "published", publishedAt: PUBLISHED.publishedAt };
		mockFetch
			.on("GET", otherPath, { data: { item: datedOther, _rev: "rev-other" } })
			.on("PUT", `${otherPath}?locale=en`, CONFLICT, 409);
		const dateChange = refuseDateChanges();
		const { queryClient, screen } = await actThenSwitch(
			PUBLISHED,
			changePublicationDate,
			async (start) => {
				await changePublicationDate(start);
				const dialog = start.getByRole("dialog", { name: "Change publication date" });
				await expect.element(dialog.getByText("This entry changed somewhere else.")).toBeVisible();
				const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
				await expect.element(cancel).toBeEnabled();
				cancel.element().click();
				await expect
					.element(start.getByRole("button", { name: "Save anyway", exact: true }))
					.toBeVisible();
			},
		);
		const saveAnyway = screen.getByRole("button", { name: "Save anyway", exact: true });
		await expect.element(saveAnyway).toBeVisible();

		dateChange.release();
		await expect.poll(() => queryClient.isMutating()).toBe(0);

		await expect.element(saveAnyway).toBeVisible();
	});
});
