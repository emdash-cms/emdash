import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { fireEvent } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ThemeProvider } from "../src/components/ThemeProvider";
import type { AdminManifest, ContentItem } from "../src/lib/api";
import { createAdminRouter } from "../src/router";
import { render } from "./utils/render.tsx";
import { createTestQueryClient } from "./utils/test-helpers.tsx";

const MANIFEST: AdminManifest = {
	version: "1.0.0",
	hash: "publish-race",
	authMode: "passkey",
	collections: {
		posts: {
			label: "Posts",
			labelSingular: "Post",
			supports: ["drafts", "revisions"],
			hasSeo: false,
			fields: {
				title: { kind: "string", label: "Title" },
				website: { kind: "url", label: "Website" },
			},
		},
	},
	plugins: {},
	taxonomies: [],
	i18n: undefined,
};

type RevisionedContentItem = ContentItem & { _rev: string };

const byline = {
	id: "byline-1",
	slug: "ada",
	displayName: "Ada Lovelace",
	bio: null,
	avatarMediaId: null,
	websiteUrl: null,
	userId: null,
	isGuest: true,
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
	locale: "en",
	translationGroup: null,
};

function makeItem(overrides: Partial<RevisionedContentItem> = {}): RevisionedContentItem {
	return {
		id: "post_1",
		type: "posts",
		slug: "post-one",
		status: "published",
		locale: "en",
		translationGroup: null,
		data: { title: "Draft title", website: "" },
		authorId: null,
		primaryBylineId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-02T00:00:00Z",
		publishedAt: "2026-01-01T00:00:00Z",
		scheduledAt: null,
		liveRevisionId: "revision-live",
		draftRevisionId: "revision-draft",
		_rev: "rev-initial",
		...overrides,
	};
}

interface RecordedRequest {
	method: string;
	url: string;
	body: Record<string, unknown> | undefined;
}

interface MockServerOptions {
	manifest?: AdminManifest;
	initialBylines?: ContentItem["bylines"];
	initialDraftRevisionId?: string | null;
	initialScheduledAt?: string;
	omitScheduleChangeRevision?: boolean;
	onContentGet?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
	onPut?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
	onPublish?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
	onUnpublish?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
	onSchedule?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
	onUnschedule?: (request: RecordedRequest, index: number) => Promise<Response> | Response;
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function errorResponse(code: string, message: string, status: number) {
	return jsonResponse({ error: { code, message } }, status);
}

function contentResponse(item: RevisionedContentItem) {
	const { _rev, ...contentItem } = item;
	return jsonResponse({ data: { item: contentItem, _rev } });
}

function createMockServer(options: MockServerOptions = {}) {
	const originalFetch = globalThis.fetch;
	const requests: RecordedRequest[] = [];
	let contentGetCount = 0;
	let putCount = 0;
	let publishCount = 0;
	let unpublishCount = 0;
	let scheduleCount = 0;
	let unscheduleCount = 0;
	let currentRevision = "rev-initial";
	let currentStatus: ContentItem["status"] = "published";
	let currentLiveRevisionId: string | null = "revision-live";
	let currentDraftRevisionId: string | null =
		options.initialDraftRevisionId !== undefined
			? options.initialDraftRevisionId
			: "revision-draft";
	let currentScheduledAt: string | null = options.initialScheduledAt ?? null;
	const currentBylines = options.initialBylines;

	globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = (init?.method ?? "GET").toUpperCase();
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		const request = { method, url, body };
		requests.push(request);

		if (method === "GET" && url === "/_emdash/api/manifest") {
			return jsonResponse({ data: options.manifest ?? MANIFEST });
		}
		if (method === "GET" && url === "/_emdash/api/auth/me") {
			return jsonResponse({ data: { id: "user_1", role: 40 } });
		}
		if (method === "GET" && url.startsWith("/_emdash/api/bylines")) {
			return jsonResponse({ data: { items: [] } });
		}
		if (method === "GET" && url.startsWith("/_emdash/api/users")) {
			return jsonResponse({ data: { items: [] } });
		}
		if (method === "GET" && url.startsWith("/_emdash/api/content/posts/post_1/revisions/editors")) {
			return jsonResponse({ data: { items: [] } });
		}
		if (isEntryGet(request)) {
			const index = contentGetCount++;
			if (options.onContentGet) return options.onContentGet(request, index);
			const savedData = requests.findLast(
				(candidate) => candidate.method === "PUT" && candidate.body?.data,
			)?.body?.data as Record<string, unknown> | undefined;
			return contentResponse(
				makeItem({
					_rev: currentRevision,
					status: currentStatus,
					liveRevisionId: currentLiveRevisionId,
					draftRevisionId: currentDraftRevisionId,
					bylines: currentBylines,
					data: savedData ?? makeItem().data,
					scheduledAt: currentScheduledAt,
				}),
			);
		}
		if (method === "GET" && url === "/_emdash/api/revisions/revision-draft") {
			const savedData = requests.findLast(
				(candidate) => candidate.method === "PUT" && candidate.body?.data,
			)?.body?.data as Record<string, unknown> | undefined;
			return jsonResponse({
				data: {
					item: {
						id: "revision-draft",
						collection: "posts",
						entryId: "post_1",
						data: savedData ?? { title: "Draft title", website: "" },
						authorId: null,
						createdAt: "2026-01-02T00:00:00Z",
					},
				},
			});
		}
		if (method === "PUT" && url.startsWith("/_emdash/api/content/posts/post_1")) {
			const index = putCount++;
			if (options.onPut) return options.onPut(request, index);
			currentRevision = `rev-save-${index + 1}`;
			return contentResponse(
				makeItem({
					_rev: currentRevision,
					status: currentStatus,
					liveRevisionId: currentLiveRevisionId,
					draftRevisionId: currentDraftRevisionId,
					bylines: currentBylines,
					data: (request.body?.data as Record<string, unknown> | undefined) ?? makeItem().data,
					scheduledAt: currentScheduledAt,
				}),
			);
		}
		if (method === "POST" && url === "/_emdash/api/content/posts/post_1/preview-url") {
			return jsonResponse({ data: { url: "https://example.com/preview", expiresAt: 0 } });
		}
		if (method === "POST" && url.startsWith("/_emdash/api/content/posts/post_1/publish")) {
			const index = publishCount++;
			if (options.onPublish) return options.onPublish(request, index);
			const savedData = requests.findLast(
				(candidate) => candidate.method === "PUT" && candidate.body?.data,
			)?.body?.data as Record<string, unknown> | undefined;
			return contentResponse(
				makeItem({
					_rev: `rev-publish-${index + 1}`,
					data: savedData ?? { title: "Draft title", website: "" },
					liveRevisionId: "revision-draft",
				}),
			);
		}
		if (method === "POST" && url.startsWith("/_emdash/api/content/posts/post_1/unpublish")) {
			const index = unpublishCount++;
			if (options.onUnpublish) return options.onUnpublish(request, index);
			currentRevision = `rev-unpublish-${index + 1}`;
			currentStatus = "draft";
			currentLiveRevisionId = null;
			currentDraftRevisionId = null;
			const savedData = requests.findLast(
				(candidate) => candidate.method === "PUT" && candidate.body?.data,
			)?.body?.data as Record<string, unknown> | undefined;
			return contentResponse(
				makeItem({
					_rev: currentRevision,
					status: currentStatus,
					liveRevisionId: currentLiveRevisionId,
					draftRevisionId: currentDraftRevisionId,
					bylines: currentBylines,
					data: savedData ?? makeItem().data,
					scheduledAt: currentScheduledAt,
				}),
			);
		}
		if (method === "POST" && url.startsWith("/_emdash/api/content/posts/post_1/schedule")) {
			const index = scheduleCount++;
			if (options.onSchedule) return options.onSchedule(request, index);
			currentRevision = `rev-schedule-${index + 1}`;
			currentScheduledAt = String(body?.scheduledAt);
			return contentResponse(
				makeItem({
					_rev: options.omitScheduleChangeRevision ? undefined : currentRevision,
					scheduledAt: currentScheduledAt,
				}),
			);
		}
		if (method === "DELETE" && url.startsWith("/_emdash/api/content/posts/post_1/schedule")) {
			const index = unscheduleCount++;
			if (options.onUnschedule) return options.onUnschedule(request, index);
			currentRevision = `rev-unschedule-${index + 1}`;
			currentScheduledAt = null;
			return contentResponse(
				makeItem({
					_rev: options.omitScheduleChangeRevision ? undefined : currentRevision,
					scheduledAt: null,
				}),
			);
		}

		throw new Error(`Unhandled request: ${method} ${url}`);
	}) as typeof fetch;

	return {
		requests,
		restore() {
			globalThis.fetch = originalFetch;
		},
	};
}

function buildRouter() {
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

	return { queryClient, router, TestApp };
}

async function renderEditPage(
	publishingLabel = "Publish changes",
	onQueryClient?: (queryClient: ReturnType<typeof createTestQueryClient>) => void,
) {
	const { queryClient, router, TestApp } = buildRouter();
	onQueryClient?.(queryClient);
	await router.navigate({
		to: "/content/$collection/$id",
		params: { collection: "posts", id: "post_1" },
	});
	const screen = await render(<TestApp />);
	await expect
		.element(screen.getByRole("button", { name: publishingLabel, exact: true }))
		.toBeVisible();
	return screen;
}

async function getPublishAction(screen: Awaited<ReturnType<typeof render>>) {
	await screen.getByRole("button", { name: "Publish changes", exact: true }).click();
	const action = screen
		.getByRole("dialog", { name: "Publish changes?" })
		.getByRole("button", { name: "Publish changes", exact: true });
	await expect.element(action).toBeVisible();
	return action;
}

async function publishNow(screen: Awaited<ReturnType<typeof render>>) {
	(await getPublishAction(screen)).element().click();
	await vi.advanceTimersByTimeAsync(150);
}

async function unpublishNow(screen: Awaited<ReturnType<typeof render>>) {
	await screen.getByRole("button", { name: "Unpublish Post", exact: true }).click();
	const action = screen
		.getByRole("dialog", { name: "Unpublish Post?" })
		.getByRole("button", { name: "Unpublish", exact: true });
	await expect.element(action).toBeVisible();
	action.element().click();
	await vi.advanceTimersByTimeAsync(150);
}

function isEntryGet(request: RecordedRequest) {
	return (
		request.method === "GET" &&
		(request.url === "/_emdash/api/content/posts/post_1" ||
			request.url.startsWith("/_emdash/api/content/posts/post_1?"))
	);
}

function publicationRequests(requests: RecordedRequest[], action: "publish" | "unpublish") {
	return requests
		.filter(
			(request) =>
				isEntryGet(request) ||
				request.method === "PUT" ||
				(request.method === "POST" && request.url.includes(`/${action}`)),
		)
		.map(({ method }) => method);
}

function localDateKey(date: Date): string {
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
}

async function fillScheduleFields(screen: Awaited<ReturnType<typeof render>>) {
	const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
	const tomorrow = new Date();
	tomorrow.setDate(tomorrow.getDate() + 1);
	const dayButton = dialog
		.element()
		.querySelector<HTMLButtonElement>(`[data-day="${localDateKey(tomorrow)}"] button`);
	expect(dayButton).not.toBeNull();
	fireEvent.click(dayButton!);
	await dialog.getByRole("textbox", { name: "Hour" }).fill("09");
	await dialog.getByRole("textbox", { name: "Minute" }).fill("00");
}

function contentMutations(requests: RecordedRequest[]) {
	return requests.filter(
		(request) =>
			request.method === "PUT" || (request.method === "POST" && request.url.includes("/publish")),
	);
}

/**
 * Advances fake time until the assertion passes. A save or publish settles in a
 * render that fake timers don't drive, so on a slow machine the autosave
 * debounce can start after a single fixed advance has already run.
 */
async function advanceUntil(assertion: () => void) {
	await vi.waitFor(
		async () => {
			await vi.advanceTimersByTimeAsync(500);
			assertion();
		},
		{ timeout: 5000 },
	);
}

function deferredResponse() {
	let resolve!: (response: Response) => void;
	const promise = new Promise<Response>((next) => {
		resolve = next;
	});
	return { promise, resolve };
}

describe("ContentEditPage publish and autosave ordering", () => {
	let server: ReturnType<typeof createMockServer> | undefined;

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		server?.restore();
		server = undefined;
		vi.useRealTimers();
	});

	it("flushes the current payload before publish and cancels the pending debounce", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Latest title");
		await publishNow(screen);
		await vi.advanceTimersByTimeAsync(0);

		const mutations = contentMutations(server.requests);
		expect(mutations.map(({ method }) => method)).toEqual(["PUT", "POST"]);
		expect(mutations[0]?.body).toMatchObject({
			data: { title: "Latest title" },
			_rev: "rev-initial",
		});
		expect(mutations[1]?.body).toEqual({ _rev: "rev-save-1" });

		await vi.advanceTimersByTimeAsync(2500);
		expect(contentMutations(server.requests)).toHaveLength(2);
	});

	it("publishes without sending a redundant PUT when there are no pending edits", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await publishNow(screen);
		await vi.advanceTimersByTimeAsync(0);

		const mutations = contentMutations(server.requests);
		expect(mutations.map(({ method }) => method)).toEqual(["POST"]);
		expect(mutations[0]?.body).toEqual({ _rev: "rev-initial" });
	});

	it("flushes a clean-looking value before publish after an older autosave", async () => {
		const autosave = deferredResponse();
		server = createMockServer({
			onPut: (request, index) =>
				index === 0
					? autosave.promise
					: contentResponse(
							makeItem({
								_rev: "rev-corrective",
								data: request.body?.data as Record<string, unknown>,
							}),
						),
		});
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("Autosave title");
		await vi.advanceTimersByTimeAsync(2000);
		await title.fill("Draft title");
		(await getPublishAction(screen)).element().click();
		await vi.advanceTimersByTimeAsync(0);
		expect(contentMutations(server.requests).map(({ method }) => method)).toEqual(["PUT"]);

		autosave.resolve(
			contentResponse(
				makeItem({
					_rev: "rev-autosave",
					data: { title: "Autosave title", website: "" },
				}),
			),
		);
		await vi.waitFor(() => {
			expect(contentMutations(server!.requests).map(({ method }) => method)).toEqual([
				"PUT",
				"PUT",
				"POST",
			]);
		});
		const mutations = contentMutations(server.requests);
		expect(mutations[1]?.body).toMatchObject({
			data: { title: "Draft title" },
			_rev: "rev-autosave",
		});
		expect(mutations[2]?.body).toEqual({ _rev: "rev-corrective" });
	});

	it.each([
		["refreshes content-derived views after a successful publish", true],
		["keeps views cached after a failed publish", false],
	])("%s", async (_name, succeeds) => {
		let generation = 1;
		const publish = deferredResponse();
		server = createMockServer({ onPublish: () => publish.promise });
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const contentViews = [
			["dashboard-stats"],
			["content", "posts", { page: 1 }],
			["content", "posts", "trash", { page: 1 }],
			["calendar", { from: "2026-01-01", to: "2026-01-31" }],
			["translations", "posts", "other-post"],
			["content-picker", "posts", ""],
			["link-content-search", "post"],
			["command-palette-search", "post"],
		] as const;
		const usersKey = ["users", "sentinel"] as const;
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
			for (const queryKey of contentViews) {
				client.setQueryDefaults(queryKey, {
					queryFn: async () => generation,
					staleTime: Infinity,
					gcTime: Infinity,
				});
				client.setQueryData(queryKey, 1);
			}
			client.setQueryDefaults(usersKey, {
				queryFn: async () => generation,
				staleTime: Infinity,
				gcTime: Infinity,
			});
			client.setQueryData(usersKey, 1);
		});

		(await getPublishAction(screen)).element().click();
		await vi.waitFor(() => {
			expect(
				server!.requests.filter(({ method, url }) => method === "POST" && url.includes("/publish")),
			).toHaveLength(1);
		});

		// The publish flush saves first. Warm the views again so this tests the
		// publish result independently of that successful save's invalidation.
		for (const queryKey of contentViews) {
			await queryClient!.fetchQuery({ queryKey });
		}
		generation = 2;
		publish.resolve(
			succeeds
				? contentResponse(makeItem({ _rev: "rev-published", liveRevisionId: "revision-draft" }))
				: errorResponse("CONTENT_PUBLISH_ERROR", "Publish failed", 500),
		);
		await expect
			.element(
				screen
					.getByText(succeeds ? "Content is now live" : "Publish failed", { exact: true })
					.first(),
			)
			.toBeVisible();

		for (const queryKey of contentViews) {
			const value = await queryClient!.fetchQuery({ queryKey });
			expect(value, JSON.stringify(queryKey)).toBe(succeeds ? 2 : 1);
		}
		expect(await queryClient!.fetchQuery({ queryKey: usersKey })).toBe(1);
	});

	it("marks content views stale after autosave without refetching active translations", async () => {
		server = createMockServer();
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const translationsKey = ["translations", "posts", "other-post"];
		const readTranslations = vi.fn(async () => 2);
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
			client.setQueryDefaults(translationsKey, {
				queryFn: readTranslations,
				staleTime: Infinity,
				gcTime: Infinity,
			});
			client.setQueryData(translationsKey, 1);
		});
		const observer = new QueryObserver(queryClient!, { queryKey: translationsKey });
		const unsubscribe = observer.subscribe(() => {});
		try {
			await screen.getByRole("textbox", { name: "Title" }).fill("Autosaved title");
			await advanceUntil(() => {
				expect(
					queryClient!.getQueryData<ContentItem>([
						"content",
						"posts",
						"post_1",
						{ locale: undefined },
					])?.data.title,
				).toBe("Autosaved title");
			});
			expect(readTranslations).not.toHaveBeenCalled();
			expect(await queryClient!.fetchQuery({ queryKey: translationsKey })).toBe(2);
		} finally {
			unsubscribe();
		}
	});

	it("queues the publish flush behind an in-flight autosave", async () => {
		const autosave = deferredResponse();
		server = createMockServer({
			onPut: (_request, index) => {
				if (index === 0) return autosave.promise;
				return contentResponse(makeItem({ _rev: "rev-flush" }));
			},
		});
		const screen = await renderEditPage();

		const title = screen.getByRole("textbox", { name: "Title" });
		await title.fill("Autosave title");
		await vi.advanceTimersByTimeAsync(2000);
		expect(contentMutations(server.requests)).toHaveLength(1);

		await title.fill("Publish title");
		await publishNow(screen);
		await vi.advanceTimersByTimeAsync(0);
		expect(contentMutations(server.requests)).toHaveLength(1);

		autosave.resolve(contentResponse(makeItem({ _rev: "rev-autosave" })));
		await vi.waitFor(() => {
			expect(contentMutations(server!.requests).map(({ method }) => method)).toEqual([
				"PUT",
				"PUT",
				"POST",
			]);
		});

		const mutations = contentMutations(server.requests);
		expect(mutations[1]?.body).toMatchObject({
			data: { title: "Publish title" },
			_rev: "rev-autosave",
		});
		expect(mutations[2]?.body).toEqual({ _rev: "rev-flush" });
	});

	it.each([
		["network failure", () => Promise.reject(new TypeError("Network unavailable"))],
		["server failure", () => errorResponse("CONTENT_UPDATE_ERROR", "Save failed", 500)],
		["revision conflict", () => errorResponse("CONFLICT", "Content changed", 409)],
	])("does not publish after a %s while flushing", async (_name, failure) => {
		server = createMockServer({ onPut: failure });
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Latest title");
		await publishNow(screen);
		await vi.advanceTimersByTimeAsync(0);

		expect(contentMutations(server.requests).map(({ method }) => method)).toEqual(["PUT"]);
	});

	it("does not save or publish an invalid editor payload", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Website" }).fill("not a URL");
		await screen.getByRole("button", { name: "Publish changes", exact: true }).click();
		await vi.advanceTimersByTimeAsync(2500);

		expect(contentMutations(server.requests)).toEqual([]);
	});

	it("coalesces repeated publish clicks and advances the revision token after save and publish", async () => {
		server = createMockServer();
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("First publish");
		const publish = await getPublishAction(screen);
		publish.element().click();
		publish.element().click();
		await vi.advanceTimersByTimeAsync(0);
		expect(contentMutations(server.requests).map(({ method }) => method)).toEqual(["PUT", "POST"]);

		await title.fill("After publish");
		await advanceUntil(() =>
			expect(contentMutations(server!.requests).map(({ method }) => method)).toEqual([
				"PUT",
				"POST",
				"PUT",
			]),
		);
		const mutations = contentMutations(server.requests);
		expect(mutations[2]?.body).toMatchObject({ _rev: "rev-publish-1" });
	});

	it("keeps edits made while publishing dirty", async () => {
		const save = deferredResponse();
		server = createMockServer({
			onPut: (request, index) => {
				if (index === 0) return save.promise;
				return contentResponse(
					makeItem({
						_rev: "rev-after-publish",
						data: request.body?.data as Record<string, unknown>,
					}),
				);
			},
			onPublish: () =>
				contentResponse(
					makeItem({
						_rev: "rev-published",
						data: { title: "First publish", website: "" },
						liveRevisionId: "revision-draft",
					}),
				),
		});
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("First publish");
		await publishNow(screen);
		await vi.waitFor(() => expect(contentMutations(server!.requests)).toHaveLength(1));
		await title.fill("Second edit");
		await expect
			.element(screen.getByRole("button", { name: "Publish changes", exact: true }))
			.toBeDisabled();

		save.resolve(
			contentResponse(
				makeItem({ _rev: "rev-saved", data: { title: "First publish", website: "" } }),
			),
		);
		await vi.waitFor(() =>
			expect(contentMutations(server!.requests).map(({ method }) => method)).toEqual([
				"PUT",
				"POST",
			]),
		);
		await advanceUntil(() => expect(contentMutations(server!.requests)).toHaveLength(3));

		const mutations = contentMutations(server.requests);
		expect(mutations[2]?.body).toMatchObject({
			data: { title: "Second edit" },
			_rev: "rev-published",
		});
	});

	it("ignores Enter-key form submission while publish is in flight", async () => {
		const publishResponse = deferredResponse();
		server = createMockServer({ onPublish: () => publishResponse.promise });
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("Publish title");
		await publishNow(screen);
		await vi.waitFor(() =>
			expect(contentMutations(server!.requests).map(({ method }) => method)).toEqual([
				"PUT",
				"POST",
			]),
		);

		title.element().focus();
		await userEvent.keyboard("{Enter}");
		await vi.advanceTimersByTimeAsync(0);
		expect(contentMutations(server.requests).map(({ method }) => method)).toEqual(["PUT", "POST"]);

		publishResponse.resolve(contentResponse(makeItem({ _rev: "rev-published" })));
	});

	it("flushes the current payload before scheduling and cancels the pending debounce", async () => {
		server = createMockServer();
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
		});

		await screen.getByRole("textbox", { name: "Title" }).fill("Scheduled title");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);

		await vi.waitFor(() => {
			expect(
				server!.requests
					.filter(
						(request) =>
							request.method === "PUT" ||
							(request.method === "POST" && request.url.includes("/schedule")),
					)
					.map(({ method }) => method),
			).toEqual(["PUT", "POST"]);
		});
		const save = server.requests.find((request) => request.method === "PUT");
		expect(save?.body).toMatchObject({
			data: { title: "Scheduled title" },
			_rev: "rev-initial",
		});
		await vi.waitFor(() => {
			expect(
				queryClient?.getQueryData<ContentItem>([
					"content",
					"posts",
					"post_1",
					{ locale: undefined },
				])?.data,
			).toMatchObject({ title: "Scheduled title" });
		});

		await vi.advanceTimersByTimeAsync(2500);
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);

		await screen.getByRole("textbox", { name: "Title" }).fill("After schedule");
		await advanceUntil(() => {
			expect(server!.requests.filter((request) => request.method === "PUT")).toHaveLength(2);
		});
		const nextSave = server.requests.filter((request) => request.method === "PUT")[1];
		expect(nextSave?.body).toMatchObject({
			data: { title: "After schedule" },
			_rev: "rev-schedule-1",
		});
		await vi.waitFor(() => {
			expect(
				queryClient?.getQueryData<ContentItem>([
					"content",
					"posts",
					"post_1",
					{ locale: undefined },
				])?.data,
			).toMatchObject({ title: "After schedule" });
		});
		await expect
			.element(screen.getByRole("button", { name: "Save", exact: true }))
			.not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Saved", exact: true }).query()).toBeNull();

		const removeSchedule = screen.getByRole("button", { name: "Remove schedule" });
		await expect.element(removeSchedule).toBeInTheDocument();
		fireEvent.click(removeSchedule.element());
		await vi.waitFor(() => {
			expect(server!.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
		});
		await expect
			.element(screen.getByRole("button", { name: "Publish changes", exact: true }))
			.toBeEnabled();
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(2);

		await screen.getByRole("textbox", { name: "Title" }).fill("After unschedule");
		await advanceUntil(() => {
			expect(server!.requests.filter((request) => request.method === "PUT")).toHaveLength(3);
		});
		const saveAfterUnschedule = server.requests.filter((request) => request.method === "PUT")[2];
		expect(saveAfterUnschedule?.body).toMatchObject({
			data: { title: "After unschedule" },
			_rev: "rev-unschedule-1",
		});
	});

	it("flushes the current payload before removing a schedule", async () => {
		server = createMockServer({ initialScheduledAt: "2030-01-01T09:00:00.000Z" });
		const screen = await renderEditPage("Publish changes");

		await screen.getByRole("textbox", { name: "Title" }).fill("Unscheduled title");
		fireEvent.click(screen.getByRole("button", { name: "Remove schedule" }).element());

		await vi.waitFor(() => {
			expect(
				server!.requests
					.filter((request) => request.method === "PUT" || request.method === "DELETE")
					.map(({ method }) => method),
			).toEqual(["PUT", "DELETE"]);
		});
		const save = server.requests.find((request) => request.method === "PUT");
		expect(save?.body).toMatchObject({
			data: { title: "Unscheduled title" },
			_rev: "rev-initial",
		});
	});

	it("flushes the current payload before saving a publication date", async () => {
		server = createMockServer();
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
		});

		await screen.getByRole("textbox", { name: "Title" }).fill("Rescued title");
		await screen.getByRole("button", { name: /Change publication date/ }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("textbox", { name: "Minute" }).fill("07");
		fireEvent.click(dialog.getByRole("button", { name: "Save date", exact: true }).element());

		await vi.waitFor(() => {
			expect(
				server!.requests
					.filter((request) => request.method === "PUT")
					.map((request) => (request.body?.publishedAt ? "date" : "save")),
			).toEqual(["save", "date"]);
		});
		const save = server.requests.find(
			(request) => request.method === "PUT" && !request.body?.publishedAt,
		);
		expect(save?.body).toMatchObject({
			data: { title: "Rescued title" },
			_rev: "rev-initial",
		});

		await vi.waitFor(() => {
			expect(
				queryClient?.getQueryData<ContentItem>([
					"content",
					"posts",
					"post_1",
					{ locale: undefined },
				])?.data,
			).toMatchObject({ title: "Rescued title" });
		});
	});

	it("refuses a publication date change for invalid fields and names the date", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Website" }).fill("not a URL");
		fireEvent.click(screen.getByRole("button", { name: /Change publication date/ }).element());
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("textbox", { name: "Minute" }).fill("07");
		fireEvent.click(dialog.getByRole("button", { name: "Save date", exact: true }).element());

		await expect
			.element(dialog.getByText("Fix invalid fields before changing the publication date"))
			.toBeVisible();
		expect(contentMutations(server.requests)).toEqual([]);
	});

	it("keeps existing bylines after scheduling", async () => {
		server = createMockServer({
			initialBylines: [{ byline, sortOrder: 0, roleLabel: "Author" }],
		});
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
		});
		await expect.element(screen.getByText("Ada Lovelace", { exact: true })).toBeVisible();

		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);

		await expect.element(screen.getByRole("button", { name: "Change schedule" })).toBeVisible();
		expect(
			queryClient?.getQueryData<ContentItem>(["content", "posts", "post_1", { locale: undefined }])
				?.bylines,
		).toEqual([{ byline, sortOrder: 0, roleLabel: "Author" }]);
	});

	it("keeps the schedule result when the preceding save refetch resolves late", async () => {
		const delayedRefresh = deferredResponse();
		server = createMockServer({
			onContentGet: (_request, index) =>
				index === 0 ? contentResponse(makeItem()) : delayedRefresh.promise,
		});
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Scheduled title");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);
		const changeSchedule = screen.getByRole("button", { name: "Change schedule" });
		await expect.element(changeSchedule).toBeVisible();

		delayedRefresh.resolve(contentResponse(makeItem({ _rev: "rev-save-1", scheduledAt: null })));
		await vi.advanceTimersByTimeAsync(0);
		await expect.element(changeSchedule).toBeVisible();
	});

	it("skips intermediate content refetch between save and publish", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Published edit");
		await publishNow(screen);

		await vi.waitFor(() => {
			expect(
				server!.requests.filter(
					(request) => request.method === "POST" && request.url.includes("/publish"),
				),
			).toHaveLength(1);
		});
		await vi.advanceTimersByTimeAsync(2500);

		expect(server.requests.filter(isEntryGet)).toHaveLength(1);
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
	});

	it.each(["publish", "schedule"])(
		"keeps a removed last byline cleared after %s",
		async (action) => {
			const title = "Updated without credits";
			server = createMockServer({
				onContentGet: () =>
					contentResponse(
						makeItem({
							byline,
							primaryBylineId: byline.id,
							bylines: [{ byline, sortOrder: 0, roleLabel: "Author" }],
						}),
					),
				onPut: () =>
					contentResponse(
						makeItem({ _rev: "rev-save-1", byline: null, bylines: [], data: { title } }),
					),
			});
			let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
			const screen = await renderEditPage("Publish changes", (client) => {
				queryClient = client;
			});
			await screen.getByRole("button", { name: "More actions for Ada Lovelace" }).click();
			await vi.advanceTimersByTimeAsync(200);
			await page.getByRole("menuitem", { name: "Remove from post" }).click();
			await vi.advanceTimersByTimeAsync(200);
			await screen.getByRole("textbox", { name: "Title" }).fill(title);
			if (action === "publish") {
				await publishNow(screen);
			} else {
				await screen.getByRole("button", { name: "Schedule" }).click();
				await vi.advanceTimersByTimeAsync(150);
				const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
				await fillScheduleFields(screen);
				fireEvent.click(
					dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
				);
			}

			await vi.waitFor(() => {
				expect(
					server!.requests.some((r) => r.method === "POST" && r.url.includes(`/${action}`)),
				).toBe(true);
			});
			await vi.advanceTimersByTimeAsync(2500);
			expect(server.requests.find((r) => r.method === "PUT")?.body?.bylines).toEqual([]);
			expect(server.requests.filter(isEntryGet)).toHaveLength(1);
			expect(
				queryClient?.getQueryData<ContentItem>([
					"content",
					"posts",
					"post_1",
					{ locale: undefined },
				]),
			).toMatchObject({ byline: null, bylines: [] });
			await expect
				.element(screen.getByText("Ada Lovelace", { exact: true }))
				.not.toBeInTheDocument();
		},
	);

	it("keeps existing bylines after publishing unsaved edits", async () => {
		server = createMockServer({
			initialBylines: [{ byline, sortOrder: 0, roleLabel: "Author" }],
		});
		let queryClient: ReturnType<typeof createTestQueryClient> | undefined;
		const screen = await renderEditPage("Publish changes", (client) => {
			queryClient = client;
		});
		await expect.element(screen.getByText("Ada Lovelace", { exact: true })).toBeVisible();

		await screen.getByRole("textbox", { name: "Title" }).fill("Published with credits");
		await publishNow(screen);

		await vi.waitFor(() => {
			expect(
				server!.requests.filter(
					(request) => request.method === "POST" && request.url.includes("/publish"),
				),
			).toHaveLength(1);
		});
		await vi.advanceTimersByTimeAsync(2500);

		await expect.element(screen.getByText("Ada Lovelace", { exact: true })).toBeVisible();
		expect(
			queryClient?.getQueryData<ContentItem>(["content", "posts", "post_1", { locale: undefined }])
				?.bylines,
		).toEqual([{ byline, sortOrder: 0, roleLabel: "Author" }]);
		expect(server.requests.filter(isEntryGet)).toHaveLength(1);
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
	});

	it("refreshes the saved draft when publish fails after saving unsaved edits", async () => {
		server = createMockServer({
			onPublish: () => errorResponse("PUBLISH_REJECTED", "Policy rejected", 422),
		});
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Saved before rejection");
		await publishNow(screen);

		await vi.waitFor(() => {
			expect(publicationRequests(server!.requests, "publish")).toEqual([
				"GET",
				"PUT",
				"POST",
				"GET",
			]);
		});
		await expect
			.element(screen.getByRole("textbox", { name: "Title" }))
			.toHaveValue("Saved before rejection");
	});

	it("skips intermediate content refetch between save and schedule", async () => {
		server = createMockServer();
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Scheduled edit");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);
		await expect.element(screen.getByRole("button", { name: "Change schedule" })).toBeVisible();
		await vi.advanceTimersByTimeAsync(2500);

		expect(server.requests.filter(isEntryGet)).toHaveLength(1);
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
	});

	it("skips intermediate content refetch between save and unpublish", async () => {
		server = createMockServer({ initialDraftRevisionId: null });
		const screen = await renderEditPage("Unpublish Post");

		await screen.getByRole("textbox", { name: "Title" }).fill("Unpublished edit");
		await unpublishNow(screen);

		await vi.waitFor(() => {
			expect(server!.requests.filter(isEntryGet)).toHaveLength(2);
		});
		await vi.advanceTimersByTimeAsync(2500);

		expect(publicationRequests(server.requests, "unpublish")).toEqual([
			"GET",
			"PUT",
			"POST",
			"GET",
		]);
	});

	it("refreshes the saved draft when unpublish fails after saving unsaved edits", async () => {
		server = createMockServer({
			initialDraftRevisionId: null,
			onUnpublish: () => errorResponse("CONTENT_UNPUBLISH_ERROR", "Unpublish failed", 500),
		});
		const screen = await renderEditPage("Unpublish Post");

		await screen.getByRole("textbox", { name: "Title" }).fill("Saved before unpublish error");
		await unpublishNow(screen);

		await vi.waitFor(() => {
			expect(publicationRequests(server!.requests, "unpublish")).toEqual([
				"GET",
				"PUT",
				"POST",
				"GET",
			]);
		});
		await expect
			.element(screen.getByRole("textbox", { name: "Title" }))
			.toHaveValue("Saved before unpublish error");
	});

	it("skips intermediate content refetch and closes the publication date dialog before refresh finishes", async () => {
		const postDateRefresh = deferredResponse();
		server = createMockServer({
			onContentGet: (_request, index) =>
				index === 0 ? contentResponse(makeItem()) : postDateRefresh.promise,
		});
		const screen = await renderEditPage();

		await screen.getByRole("textbox", { name: "Title" }).fill("Dated edit");
		await screen.getByRole("button", { name: /Change publication date/ }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("textbox", { name: "Minute" }).fill("07");
		fireEvent.click(dialog.getByRole("button", { name: "Save date", exact: true }).element());

		await vi.waitFor(() => {
			expect(
				server!.requests
					.filter((request) => request.method === "PUT")
					.map((request) => (request.body?.publishedAt ? "date" : "save")),
			).toEqual(["save", "date"]);
		});
		await vi.waitFor(() => {
			expect(server!.requests.filter(isEntryGet)).toHaveLength(2);
		});
		await expect
			.element(screen.getByRole("dialog", { name: "Change publication date" }))
			.not.toBeInTheDocument();

		const lifecycle = server.requests
			.filter((request) => isEntryGet(request) || request.method === "PUT")
			.map(({ method }) => method);
		expect(lifecycle).toEqual(["GET", "PUT", "PUT", "GET"]);

		postDateRefresh.resolve(
			contentResponse(makeItem({ _rev: "rev-save-2", data: { title: "Dated edit", website: "" } })),
		);
		await vi.advanceTimersByTimeAsync(2500);
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(2);
	});

	it("does not create a draft revision for clean schedule changes", async () => {
		server = createMockServer({ initialScheduledAt: "2030-01-01T09:00:00.000Z" });
		const screen = await renderEditPage("Publish changes");

		const changeSchedule = screen.getByRole("button", { name: "Change schedule" });
		fireEvent.click(changeSchedule.element());
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Change schedule" });
		await dialog.getByRole("textbox", { name: "Hour" }).fill("10");
		await vi.advanceTimersByTimeAsync(0);
		fireEvent.click(dialog.getByRole("button", { name: "Save schedule", exact: true }).element());
		await vi.advanceTimersByTimeAsync(0);
		await vi.waitFor(() => {
			expect(
				server!.requests.filter(
					(request) => request.method === "POST" && request.url.includes("/schedule"),
				),
			).toHaveLength(1);
		});

		fireEvent.click(screen.getByRole("button", { name: "Remove schedule" }).element());
		await vi.waitFor(() => {
			expect(server!.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
		});
		expect(
			server.requests
				.filter(
					(request) =>
						request.method === "PUT" ||
						((request.method === "POST" || request.method === "DELETE") &&
							request.url.includes("/schedule")),
				)
				.map(({ method }) => method),
		).toEqual(["POST", "DELETE"]);
	});

	it("flushes a clean-looking value after an older autosave", async () => {
		const autosave = deferredResponse();
		server = createMockServer({
			onPut: (request, index) =>
				index === 0
					? autosave.promise
					: contentResponse(
							makeItem({
								_rev: "rev-corrective",
								data: request.body?.data as Record<string, unknown>,
							}),
						),
		});
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("Autosave title");
		await vi.advanceTimersByTimeAsync(2000);
		await title.fill("Draft title");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(
			server.requests
				.filter(
					(request) =>
						request.method === "PUT" ||
						(request.method === "POST" && request.url.includes("/schedule")),
				)
				.map(({ method }) => method),
		).toEqual(["PUT"]);

		autosave.resolve(
			contentResponse(
				makeItem({
					_rev: "rev-autosave",
					data: { title: "Autosave title", website: "" },
				}),
			),
		);
		await vi.waitFor(() => {
			expect(
				server!.requests
					.filter(
						(request) =>
							request.method === "PUT" ||
							(request.method === "POST" && request.url.includes("/schedule")),
					)
					.map(({ method }) => method),
			).toEqual(["PUT", "PUT", "POST"]);
		});
		const correctiveSave = server.requests.filter((request) => request.method === "PUT")[1];
		expect(correctiveSave?.body).toMatchObject({
			data: { title: "Draft title" },
			_rev: "rev-autosave",
		});
	});

	it("refreshes the revision token when a schedule response omits it", async () => {
		server = createMockServer({ omitScheduleChangeRevision: true });
		const screen = await renderEditPage();
		const title = screen.getByRole("textbox", { name: "Title" });

		await title.fill("Scheduled title");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);
		await vi.waitFor(() => {
			expect(
				server!.requests.filter(
					(request) => request.method === "POST" && request.url.includes("/schedule"),
				),
			).toHaveLength(1);
		});

		await title.fill("After schedule");
		await advanceUntil(() => {
			expect(server!.requests.filter((request) => request.method === "PUT")).toHaveLength(2);
		});
		const saveAfterSchedule = server.requests.filter((request) => request.method === "PUT")[1];
		expect(saveAfterSchedule?.body).toMatchObject({
			data: { title: "After schedule" },
			_rev: "rev-schedule-1",
		});
	});

	it("Preview loads its tab only once the autosave it sends has saved", async () => {
		const posts = MANIFEST.collections.posts!;
		const autosave = deferredResponse();
		server = createMockServer({
			manifest: {
				...MANIFEST,
				collections: { posts: { ...posts, supports: [...posts.supports, "preview"] } },
			},
			onPut: () => autosave.promise,
		});
		const tab = { location: { href: "about:blank" }, opener: window, focus: vi.fn() };
		const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
		try {
			const screen = await renderEditPage();
			await screen.getByRole("textbox", { name: "Title" }).fill("Typed just now");
			await screen.getByRole("button", { name: "Preview" }).click();

			await vi.waitFor(() => expect(contentMutations(server!.requests)).toHaveLength(1));
			expect(open).toHaveBeenCalledExactlyOnceWith("", "emdash-preview-posts-post_1");
			await vi.advanceTimersByTimeAsync(100);
			expect(tab.location.href).toBe("about:blank");

			autosave.resolve(contentResponse(makeItem({ _rev: "rev-autosave" })));
			await vi.waitFor(() => expect(tab.location.href).toBe("https://example.com/preview"));
		} finally {
			open.mockRestore();
		}
	});
});

describe("ContentEditPage actions during a save conflict", () => {
	const conflictRefusal =
		"This entry changed somewhere else. Save anyway, or reload to get the newer version.";
	let server: ReturnType<typeof createSharedEntryServer> | undefined;

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		server?.restore();
		server = undefined;
		vi.useRealTimers();
	});

	// One stored entry that refuses a save carrying a stale token, like the real
	// handler. A save without a token is a blind write and goes through.
	function createSharedEntryServer(
		overrides: Partial<RevisionedContentItem> = {},
		options: { holdFirstSave?: Promise<unknown> } = {},
	) {
		const entry = {
			rev: "rev-initial",
			data: { title: "Draft title", website: "" } as Record<string, unknown>,
		};
		let saves = 0;
		const storedItem = () => makeItem({ ...overrides, _rev: entry.rev, data: entry.data });
		const mock = createMockServer({
			onContentGet: () => contentResponse(storedItem()),
			onPut: async (request, index) => {
				if (index === 0) await options.holdFirstSave;
				const body = request.body ?? {};
				if (body._rev && body._rev !== entry.rev) {
					return errorResponse(
						"CONFLICT",
						"Content has been modified since last read (version conflict)",
						409,
					);
				}
				if (body.data) entry.data = body.data as Record<string, unknown>;
				entry.rev = `rev-save-${++saves}`;
				return contentResponse(storedItem());
			},
		});
		// The draft revision holds what the server stored, never a refused payload.
		const serveEntry = globalThis.fetch;
		globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url === "/_emdash/api/revisions/revision-draft") {
				await serveEntry(input, init);
				return jsonResponse({
					data: {
						item: {
							id: "revision-draft",
							collection: "posts",
							entryId: "post_1",
							data: entry.data,
							authorId: null,
							createdAt: "2026-01-02T00:00:00Z",
						},
					},
				});
			}
			return serveEntry(input, init);
		}) as typeof fetch;
		return {
			...mock,
			entry,
			otherWriterSaves(data: Record<string, unknown>) {
				entry.data = data;
				entry.rev = "rev-moved";
			},
		};
	}

	async function enterConflict(screen: Awaited<ReturnType<typeof render>>) {
		server!.otherWriterSaves({ title: "Other writer", website: "" });
		await screen.getByRole("textbox", { name: "Title", exact: true }).fill("Writer copy");
		await vi.advanceTimersByTimeAsync(2500);
		await expect
			.element(screen.getByRole("button", { name: "Save anyway", exact: true }))
			.toBeVisible();
	}

	function serveOneOtherUser() {
		const inner = globalThis.fetch;
		globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("/users")) {
				return jsonResponse({
					data: {
						items: [
							{
								id: "user_2",
								email: "other@example.com",
								name: "Other Writer",
								avatarUrl: null,
								role: 40,
								emailVerified: true,
								disabled: false,
								createdAt: "2026-01-01T00:00:00Z",
								updatedAt: "2026-01-01T00:00:00Z",
								lastLogin: null,
							},
						],
					},
				});
			}
			return inner(input, init);
		}) as typeof fetch;
	}

	function publishRequests() {
		return server!.requests.filter(
			(request) => request.method === "POST" && request.url.includes("/publish"),
		);
	}

	it("refuses a publication date change and keeps the other writer's version", async () => {
		server = createSharedEntryServer();
		const screen = await renderEditPage();
		await enterConflict(screen);

		await screen.getByRole("button", { name: /Change publication date/ }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("textbox", { name: "Minute" }).fill("07");
		fireEvent.click(dialog.getByRole("button", { name: "Save date", exact: true }).element());

		await expect.element(dialog.getByText(conflictRefusal)).toBeVisible();
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
		expect(server.entry.data).toMatchObject({ title: "Other writer" });
	});

	it("disables publishing until the writer decides", async () => {
		server = createSharedEntryServer();
		const screen = await renderEditPage();
		await enterConflict(screen);

		await expect
			.element(screen.getByRole("button", { name: "Publish changes", exact: true }))
			.toBeDisabled();
	});

	it("disables unpublishing until the writer decides", async () => {
		server = createSharedEntryServer({ draftRevisionId: null });
		const screen = await renderEditPage("Unpublish Post");
		await enterConflict(screen);

		await expect
			.element(screen.getByRole("button", { name: "Unpublish Post", exact: true }))
			.toBeDisabled();
	});

	it("does not publish from a confirmation dialog that was open when the conflict arrived", async () => {
		server = createSharedEntryServer();
		const screen = await renderEditPage();
		server.otherWriterSaves({ title: "Other writer", website: "" });
		await screen.getByRole("textbox", { name: "Title" }).fill("Writer copy");
		const publishNowButton = await getPublishAction(screen);

		await vi.advanceTimersByTimeAsync(2500);
		await expect.element(publishNowButton).toBeDisabled();
		fireEvent.click(publishNowButton.element());
		await vi.advanceTimersByTimeAsync(1000);

		expect(publishRequests()).toEqual([]);
		expect(server.entry.data).toMatchObject({ title: "Other writer" });
		fireEvent.click(
			screen
				.getByRole("dialog", { name: "Publish changes?" })
				.getByRole("button", { name: "Cancel", exact: true })
				.element(),
		);
		await vi.advanceTimersByTimeAsync(150);
		await expect
			.element(screen.getByRole("button", { name: "Save anyway", exact: true }))
			.toBeVisible();
	});

	it("does not publish when the conflict arrives while the publish waits for autosave", async () => {
		const autosave = deferredResponse();
		server = createSharedEntryServer({}, { holdFirstSave: autosave.promise });
		const screen = await renderEditPage();
		server.otherWriterSaves({ title: "Other writer", website: "" });
		await screen.getByRole("textbox", { name: "Title", exact: true }).fill("Writer copy");
		await vi.advanceTimersByTimeAsync(2500);

		await publishNow(screen);
		autosave.resolve(new Response());
		await vi.advanceTimersByTimeAsync(1000);

		// Waiting for the conflict also keeps the refused publish from leaking into the next test.
		await expect
			.element(screen.getByRole("button", { name: "Save anyway", exact: true }))
			.toBeVisible();
		expect(publishRequests()).toEqual([]);
		expect(server.entry.data).toMatchObject({ title: "Other writer" });
	});

	it("does not save a submission that waited for the autosave the conflict refused", async () => {
		const autosave = deferredResponse();
		server = createSharedEntryServer({}, { holdFirstSave: autosave.promise });
		const screen = await renderEditPage();
		server.otherWriterSaves({ title: "Other writer", website: "" });
		const title = screen.getByRole("textbox", { name: "Title", exact: true });
		await title.fill("Writer copy");
		await vi.advanceTimersByTimeAsync(2500);

		fireEvent.submit(title.element().closest("form")!);
		autosave.resolve(new Response());
		await vi.advanceTimersByTimeAsync(1000);

		await expect
			.element(screen.getByRole("button", { name: "Save anyway", exact: true }))
			.toBeVisible();
		expect(server.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
		expect(server.entry.data).toMatchObject({ title: "Other writer" });
	});

	it("keeps the conflict when the author changes, so a later edit cannot overwrite", async () => {
		server = createSharedEntryServer();
		serveOneOtherUser();
		const screen = await renderEditPage();
		await enterConflict(screen);

		await screen.getByRole("combobox", { name: "Author" }).click();
		await vi.advanceTimersByTimeAsync(150);
		await page.getByRole("option", { name: /Other Writer/ }).click();
		await vi.advanceTimersByTimeAsync(5000);

		await expect
			.element(screen.getByRole("button", { name: "Save anyway", exact: true }))
			.toBeVisible();

		await expect
			.element(screen.getByRole("textbox", { name: "Title", exact: true }))
			.toHaveValue("Writer copy");

		await screen.getByRole("textbox", { name: "Title", exact: true }).fill("Writer copy 2");
		await vi.advanceTimersByTimeAsync(5000);

		expect(server.entry.data).toMatchObject({ title: "Other writer" });
	});

	it("refuses a schedule from a dialog that was open when the conflict arrived", async () => {
		server = createSharedEntryServer();
		const screen = await renderEditPage();
		server.otherWriterSaves({ title: "Other writer", website: "" });
		await screen.getByRole("textbox", { name: "Title", exact: true }).fill("Writer copy");
		await screen.getByRole("button", { name: "Schedule" }).click();
		await vi.advanceTimersByTimeAsync(150);
		const dialog = screen.getByRole("dialog", { name: "Schedule changes" });
		await fillScheduleFields(screen);
		await vi.advanceTimersByTimeAsync(2500);

		fireEvent.click(
			dialog.getByRole("button", { name: "Schedule changes", exact: true }).element(),
		);

		await expect.element(dialog.getByText(conflictRefusal)).toBeVisible();
		expect(
			server.requests.filter(
				(request) => request.method === "POST" && request.url.includes("/schedule"),
			),
		).toHaveLength(0);
		expect(server.entry.data).toMatchObject({ title: "Other writer" });
	});

	it("publishes again once the writer saves anyway", async () => {
		server = createSharedEntryServer();
		const screen = await renderEditPage();
		await enterConflict(screen);

		await screen.getByRole("button", { name: "Save anyway", exact: true }).click();
		await vi.advanceTimersByTimeAsync(0);
		await expect
			.element(screen.getByRole("button", { name: "Publish changes", exact: true }))
			.toBeEnabled();
		await publishNow(screen);

		await vi.waitFor(() => expect(publishRequests()).toHaveLength(1));
		expect(server.entry.data).toMatchObject({ title: "Writer copy" });
	});
});
