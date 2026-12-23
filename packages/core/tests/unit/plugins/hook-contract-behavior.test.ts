import { describe, expect, it } from "vitest";

import { HOOK_DECLARATIONS } from "../../../src/plugins/hook-declarations.js";
import { runWithContext } from "../../../src/request-context.js";
import {
	HOST_PARAMETER_VALUE,
	DELIVERY_KINDS,
	HOOK_CASES,
	UNDECLARED_VALUE,
	hookCase,
	hostEntry,
	hostPage,
	runHookCase,
	type HookCaseName,
	type HookRun,
} from "../../utils/hook-cases.js";

const deliveries = DELIVERY_KINDS.flatMap((kind) =>
	HOOK_CASES.filter((entry) => kind === "native" || !entry.nativeOnly).map((entry) => ({
		kind,
		entry,
	})),
);

const ENTRY_HOOKS = HOOK_CASES.filter((entry) => {
	const event = entry.hostEvent();
	return event.content && typeof event.content === "object" && "bylines" in event.content;
});

describe("hook payloads", () => {
	it.each(deliveries)(
		"$kind $entry.name: no undeclared host property reaches the handler",
		async ({ kind, entry }) => {
			const run = await runHookCase(kind, entry);
			expect(run.error).toBeUndefined();
			expect(run.delivered).toBeDefined();
			expect(JSON.stringify(run.delivered)).not.toContain(UNDECLARED_VALUE);
		},
	);

	it.each(ENTRY_HOOKS.flatMap((entry) => DELIVERY_KINDS.map((kind) => ({ kind, entry }))))(
		"$kind $entry.name: entry byline credits need bylines:read",
		async ({ kind, entry }) => {
			const without = await runHookCase(kind, entry);
			const content = (without.delivered as { content: Record<string, unknown> }).content;
			expect(content).not.toHaveProperty("bylines");
			expect(content).not.toHaveProperty("byline");
			expect(content).toMatchObject({
				id: "entry-1",
				draftRevisionId: "rev-draft",
				liveRevisionId: "rev-live",
				data: { title: "Hello" },
			});

			const withBylines = await runHookCase(kind, entry, {
				capabilities: [...entry.capabilities, "bylines:read"],
			});
			const credited = (withBylines.delivered as { content: Record<string, unknown> }).content;
			expect(credited.bylines).toEqual(hostEntry().bylines);
			expect(credited.byline).toEqual(hostEntry().byline);
		},
	);

	it.each(
		DELIVERY_KINDS.flatMap((kind) =>
			(["content:afterSave", "content:beforeSave", "content:beforePublish"] as const).map(
				(name) => ({ kind, name }),
			),
		),
	)("$kind $name: delivers the acting account", async ({ kind, name }) => {
		const run = await runHookCase(kind, hookCase(name));
		expect((run.delivered as { actor: unknown }).actor).toEqual({
			id: "user-1",
			role: 40,
			source: "api",
		});
	});

	it.each(
		DELIVERY_KINDS.flatMap((kind) =>
			(["page:metadata", "page:fragments"] as const)
				.filter((name) => kind === "native" || name !== "page:fragments")
				.map((name) => ({ kind, name })),
		),
	)(
		"$kind $name: page URL keeps its query and the names of host parameters",
		async ({ kind, name }) => {
			const run = await runHookCase(kind, hookCase(name));
			const page = (run.delivered as { page: { url: string; preview: unknown } }).page;
			expect(JSON.stringify(run.delivered)).not.toContain(HOST_PARAMETER_VALUE);
			expect(page.url).toBe("https://example.com/posts/hello?ref=home&_preview=#top");
			expect(new URL(page.url).searchParams.has("_preview")).toBe(true);
			expect(page.preview).toBe(false);
		},
	);

	it.each(
		DELIVERY_KINDS.flatMap((kind) =>
			(["page:metadata", "page:fragments"] as const)
				.filter((name) => kind === "native" || name !== "page:fragments")
				.map((name) => ({ kind, name })),
		),
	)(
		"$kind $name: projects page.authors to public BylineInfo fields and redacts host credentials from page.canonical",
		async ({ kind, name }) => {
			const unsanitizedPage = {
				...hostPage(),
				canonical: `https://example.com/posts/hello?cursor=2&_preview=${HOST_PARAMETER_VALUE}`,
				graphIds: {
					webpage: `https://example.com/posts/hello?cursor=2&_preview=${HOST_PARAMETER_VALUE}#webpage`,
					publisher: "https://example.com/#organization",
				},
				authors: [
					{
						id: "byline-1",
						slug: "ada",
						displayName: "Ada",
						bio: "Bio",
						websiteUrl: "https://ada.example",
						avatarMediaId: "media-1",
						locale: "en",
						translationGroup: "tg-ada",
						userId: "secret-user-id",
						isGuest: false,
						customFields: { internalNote: "do-not-leak" },
						profileLinks: [
							{
								platform: "github",
								value: "https://github.com/ada",
								label: "GitHub",
								sameAs: true,
								secretTag: "leak",
							},
						],
					},
				],
			};

			const run = await runHookCase(kind, hookCase(name), {
				event: { page: unsanitizedPage },
			});
			expect(run.error).toBeUndefined();
			const delivered = run.delivered as {
				page: {
					canonical: string;
					graphIds: Record<string, string>;
					authors: Array<Record<string, unknown>>;
				};
			};
			expect(JSON.stringify(delivered)).not.toContain(HOST_PARAMETER_VALUE);
			expect(JSON.stringify(delivered)).not.toContain("secret-user-id");
			expect(JSON.stringify(delivered)).not.toContain("do-not-leak");
			expect(JSON.stringify(delivered)).not.toContain("secretTag");
			expect(delivered.page.canonical).toBe("https://example.com/posts/hello?cursor=2&_preview=");
			expect(delivered.page.graphIds.webpage).toBe(
				"https://example.com/posts/hello?cursor=2&_preview=#webpage",
			);
			expect(delivered.page.authors).toEqual([
				{
					id: "byline-1",
					slug: "ada",
					displayName: "Ada",
					bio: "Bio",
					websiteUrl: "https://ada.example",
					avatarMediaId: "media-1",
					locale: "en",
					translationGroup: "tg-ada",
					profileLinks: [
						{
							platform: "github",
							value: "https://github.com/ada",
							label: "GitHub",
							sameAs: true,
						},
					],
				},
			]);
		},
	);

	it.each(
		DELIVERY_KINDS.flatMap((kind) => [
			{ kind, editMode: false, preview: { collection: "posts", id: "entry-1" } },
			{ kind, editMode: true, preview: undefined },
		]),
	)(
		"$kind page:metadata with editMode=$editMode and preview=$preview omits draft credits",
		async ({ kind, ...context }) => {
			const page = {
				...hostPage(),
				authors: [
					{
						id: "byline-1",
						slug: "ada",
						displayName: "Ada",
						locale: "en",
						translationGroup: "tg-ada",
					},
				],
				graphIds: {
					webpage: "https://example.com/posts/hello#webpage",
					"author:tg-ada": "https://example.com/authors/ada#person",
				},
			};
			const original = structuredClone(page);
			const dispatch = () => runHookCase(kind, hookCase("page:metadata"), { event: { page } });
			const draft = await runWithContext(context, dispatch);
			expect(draft.error).toBeUndefined();
			expect(draft.delivered).not.toHaveProperty("page.authors");
			expect(draft.delivered).not.toHaveProperty("page.articleMeta.author");
			expect(draft.delivered).toHaveProperty("page.graphIds", { webpage: page.graphIds.webpage });
			expect(draft.delivered).toHaveProperty("page.preview", Boolean(context.preview));
			expect(page).toEqual(original);

			const live = await runWithContext({ editMode: false }, dispatch);
			expect(live.delivered).toMatchObject({
				page: { authors: page.authors, graphIds: page.graphIds, articleMeta: page.articleMeta },
			});
		},
	);

	it.each(DELIVERY_KINDS)(
		"%s media:afterUpload: the storage key URL needs media:bytes:read",
		async (kind) => {
			const entry = hookCase("media:afterUpload");
			const hostEvent = entry.hostEvent();
			const fileUrl = "/_emdash/api/media/file/01STORAGEKEY.png";
			const event = { media: { ...hostEvent.media, url: fileUrl } };

			const without = await runHookCase(kind, entry, { event });
			expect(JSON.stringify(without.delivered)).not.toContain("01STORAGEKEY");
			expect((without.delivered as { media: { url: string } }).media.url).toBe(
				"/_emdash/api/media/asset/media-1/a.png",
			);

			const withBytes = await runHookCase(kind, entry, {
				event,
				capabilities: [...entry.capabilities, "media:bytes:read"],
			});
			expect((withBytes.delivered as { media: { url: string } }).media.url).toBe(fileUrl);
		},
	);

	it.each(
		DELIVERY_KINDS.flatMap((kind) =>
			(["page:metadata", "page:fragments"] as const)
				.filter((name) => kind === "native" || name !== "page:fragments")
				.map((name) => ({ kind, name })),
		),
	)(
		"$kind $name: a handler that changes the page does not change it for others",
		async ({ kind, name }) => {
			const event = { page: hostPage() };
			const run = await runHookCase(kind, hookCase(name), {
				event,
				precedingHandler: (received) => {
					const { page } = received as { page: ReturnType<typeof hostPage> };
					page.title = "Changed";
					page.seo.robots = "noindex";
					page.articleMeta.author = "Someone else";
					page.breadcrumbs.push({ name: "Extra", url: "/extra" });
				},
			});
			const host = hostPage();
			const delivered = (run.delivered as { page: Record<string, unknown> }).page;
			for (const key of ["title", "seo", "articleMeta", "breadcrumbs"] as const) {
				expect(delivered[key], key).toEqual(host[key]);
				expect(event.page[key], key).toEqual(host[key]);
			}
		},
	);
});

interface ResultCase {
	name: HookCaseName;
	/** A result carrying a property the hook does not declare. */
	withUndeclared?: unknown;
	/** Checks the dispatcher applied the declared part and dropped the rest. */
	expectApplied?: (run: HookRun) => void;
	/** A result of the wrong type. */
	wrongType: unknown;
	/** Checks the dispatcher treated the hook as failed and continued. */
	expectContinued: (run: HookRun) => void;
	/** The dispatcher always logs failures and carries on. */
	logsFailures?: boolean;
}

const RESULT_CASES: readonly ResultCase[] = [
	{
		name: "content:beforeSave",
		withUndeclared: { title: "Changed", body: "Text", status: "published", authorId: "user-2" },
		expectApplied: (run) => {
			expect((run.output as { content: unknown }).content).toEqual({
				title: "Changed",
				body: "Text",
			});
		},
		wrongType: "not content",
		expectContinued: (run) => {
			expect((run.output as { content: unknown }).content).toEqual({
				title: "Hello",
				body: "Text",
			});
		},
	},
	{
		name: "content:beforeDelete",
		wrongType: "no",
		expectContinued: (run) => {
			expect((run.output as { allowed: boolean }).allowed).toBe(true);
		},
	},
	...(["content:beforePublish", "content:beforeSchedule", "content:beforeUnpublish"] as const).map(
		(name): ResultCase => ({
			name,
			withUndeclared: { cancel: true, reason: "Blocked", code: "POLICY" },
			expectApplied: (run) => {
				expect((run.output as { cancellation?: unknown }).cancellation).toEqual({
					pluginId: "plugin-under-test",
					reason: "Blocked",
				});
			},
			wrongType: { cancel: "yes", reason: 1 },
			expectContinued: (run) => {
				expect((run.output as { cancellation?: unknown }).cancellation).toBeUndefined();
			},
		}),
	),
	{
		name: "media:beforeUpload",
		withUndeclared: { name: "b.png", type: "image/png", size: 10, storageKey: "elsewhere" },
		expectApplied: (run) => {
			expect((run.output as { file: unknown }).file).toEqual({
				name: "b.png",
				type: "image/png",
				size: 10,
			});
		},
		wrongType: { name: 5, type: "image/png", size: 10 },
		expectContinued: (run) => {
			expect((run.output as { file: unknown }).file).toMatchObject({
				name: "a.png",
				type: "image/png",
				size: 10,
			});
		},
	},
	{
		name: "email:beforeSend",
		withUndeclared: {
			to: "reader@example.com",
			subject: "Changed",
			text: "Hi",
			headers: { Bcc: "x@example.com" },
		},
		expectApplied: (run) => {
			expect((run.output as { message: unknown }).message).toEqual({
				to: "reader@example.com",
				subject: "Changed",
				text: "Hi",
			});
		},
		wrongType: { to: 5, subject: "Hello", text: "Hi" },
		expectContinued: (run) => {
			expect((run.output as { message: { subject: string } }).message.subject).toBe("Hello");
		},
	},
	{
		name: "comment:beforeCreate",
		withUndeclared: {
			comment: { body: "Edited", status: "approved" },
			metadata: { flagged: true },
			status: "approved",
		},
		expectApplied: (run) => {
			const event = run.output as { comment: Record<string, unknown>; metadata: unknown };
			expect(event.comment.body).toBe("Edited");
			expect(event.comment).not.toHaveProperty("status");
			expect(event).not.toHaveProperty("status");
			expect(event.metadata).toEqual({ flagged: true });
		},
		wrongType: { comment: { body: 5 } },
		expectContinued: (run) => {
			expect((run.output as { comment: { body: string } }).comment.body).toBe("Nice post");
		},
	},
	{
		name: "comment:moderate",
		logsFailures: true,
		withUndeclared: { status: "approved", reason: "ok", score: 0.9 },
		expectApplied: (run) => {
			expect((run.output as { result: unknown }).result).toEqual({
				status: "approved",
				reason: "ok",
			});
		},
		wrongType: { status: "maybe" },
		expectContinued: (run) => {
			expect((run.output as { error?: unknown }).error).toBeInstanceOf(Error);
		},
	},
	{
		name: "page:metadata",
		logsFailures: true,
		withUndeclared: [{ kind: "meta", name: "description", content: "x", onload: "run()" }],
		expectApplied: (run) => {
			expect(run.output).toEqual([
				{
					pluginId: "plugin-under-test",
					contributions: [{ kind: "meta", name: "description", content: "x" }],
				},
			]);
		},
		wrongType: [{ kind: "link", rel: "stylesheet", href: "https://example.com/x.css" }],
		expectContinued: (run) => {
			expect(run.output).toEqual([]);
		},
	},
	{
		name: "page:fragments",
		logsFailures: true,
		withUndeclared: [{ kind: "html", placement: "head", html: "<b>x</b>", extra: 1 }],
		expectApplied: (run) => {
			expect(run.output).toEqual([
				{
					pluginId: "plugin-under-test",
					contributions: [{ kind: "html", placement: "head", html: "<b>x</b>" }],
				},
			]);
		},
		wrongType: [{ kind: "html", placement: "footer", html: 5 }],
		expectContinued: (run) => {
			expect(run.output).toEqual([]);
		},
	},
];

function ignoresInvalid(name: ResultCase["name"]): boolean {
	return HOOK_DECLARATIONS[name].invalidResult === "ignore";
}

const resultRuns = DELIVERY_KINDS.flatMap((kind) =>
	RESULT_CASES.filter((result) => kind === "native" || !hookCase(result.name).nativeOnly).map(
		(result) => ({ kind, result }),
	),
);

describe("hook results", () => {
	it.each(resultRuns.filter(({ result }) => result.withUndeclared !== undefined))(
		"$kind $result.name: applies declared properties and drops the rest",
		async ({ kind, result }) => {
			const run = await runHookCase(kind, hookCase(result.name), {
				returns: result.withUndeclared,
			});
			expect(run.error).toBeUndefined();
			result.expectApplied?.(run);
		},
	);

	it.each(resultRuns)(
		"$kind $result.name: a wrong-typed result leaves the operation unchanged under errorPolicy continue",
		async ({ kind, result }) => {
			const run = await runHookCase(kind, hookCase(result.name), {
				returns: result.wrongType,
				errorPolicy: "continue",
			});
			expect(run.error).toBeUndefined();
			result.expectContinued(run);
		},
	);

	it.each(resultRuns.filter(({ result }) => !result.logsFailures && !ignoresInvalid(result.name)))(
		"$kind $result.name: a wrong-typed result fails the hook and errorPolicy abort stops it",
		async ({ kind, result }) => {
			const run = await runHookCase(kind, hookCase(result.name), {
				returns: result.wrongType,
				errorPolicy: "abort",
			});
			expect(run.error).toBeInstanceOf(Error);
		},
	);

	it.each(resultRuns.filter(({ result }) => ignoresInvalid(result.name)))(
		"$kind $result.name: a wrong-typed result is ignored, even under errorPolicy abort",
		async ({ kind, result }) => {
			const run = await runHookCase(kind, hookCase(result.name), {
				returns: result.wrongType,
				errorPolicy: "abort",
			});
			expect(run.error).toBeUndefined();
			result.expectContinued(run);
		},
	);

	it.each(DELIVERY_KINDS)("%s content:beforeSave: a returned slug is reported", async (kind) => {
		const run = await runHookCase(kind, hookCase("content:beforeSave"), {
			returns: { title: "Hello", body: "Text", slug: "renamed" },
		});
		expect(run.output).toMatchObject({
			content: { title: "Hello", body: "Text" },
			slug: "renamed",
		});
	});

	it.each(DELIVERY_KINDS)(
		"%s content:beforeSave: without a field list, only received keys and slug are applied",
		async (kind) => {
			const run = await runHookCase(kind, hookCase("content:beforeSave"), {
				returns: { title: "Changed", body: "Text", subtitle: "New", slug: "renamed" },
			});
			expect(run.output).toMatchObject({
				content: { title: "Changed", body: "Text" },
				slug: "renamed",
			});
			expect((run.output as { content: object }).content).not.toHaveProperty("subtitle");
		},
	);

	it.each(DELIVERY_KINDS)(
		"%s content:beforeSave: with a field list, a returned field is applied",
		async (kind) => {
			const run = await runHookCase(kind, hookCase("content:beforeSave"), {
				returns: { title: "Changed", body: "Text", subtitle: "New", internal: "x" },
				fieldSlugs: new Set(["title", "body", "subtitle"]),
			});
			expect((run.output as { content: object }).content).toEqual({
				title: "Changed",
				body: "Text",
				subtitle: "New",
			});
		},
	);
});
