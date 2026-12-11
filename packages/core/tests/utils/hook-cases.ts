/**
 * One case per plugin hook: a host event that populates every property the
 * host object has, plus properties no hook declares, and how to dispatch the
 * hook through `HookPipeline`. Shared by the hook payload and result tests.
 */

import { Kysely, SqliteDialect } from "kysely";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import type { Database as DbSchema } from "../../src/database/types.js";
import { HookPipeline } from "../../src/plugins/hooks.js";
import { createSandboxedPluginProxy } from "../../src/plugins/sandbox/proxy.js";
import type { SandboxedPluginInstance } from "../../src/plugins/sandbox/types.js";
import type { PluginManifest, ResolvedPlugin } from "../../src/plugins/types.js";

/** Value of every property the host carries that no hook declares. */
export const UNDECLARED_VALUE = "undeclared-host-value";
/** Value of a query parameter the host defines for its own credentials, in the page URL. */
export const HOST_PARAMETER_VALUE = "host-parameter-value";

const undeclared = { undeclaredHostProperty: UNDECLARED_VALUE };

export type HookCaseName =
	| "plugin:install"
	| "plugin:activate"
	| "plugin:deactivate"
	| "plugin:uninstall"
	| "content:beforeSave"
	| "content:afterSave"
	| "content:beforeDelete"
	| "content:afterDelete"
	| "content:beforePublish"
	| "content:beforeSchedule"
	| "content:beforeUnpublish"
	| "content:afterPublish"
	| "content:afterUnpublish"
	| "content:afterRestore"
	| "content:afterSchedule"
	| "content:afterUnschedule"
	| "media:beforeUpload"
	| "media:afterUpload"
	| "cron"
	| "email:beforeSend"
	| "email:deliver"
	| "email:afterSend"
	| "comment:beforeCreate"
	| "comment:moderate"
	| "comment:afterCreate"
	| "comment:afterModerate"
	| "byline:afterSave"
	| "byline:afterDelete"
	| "page:metadata"
	| "page:fragments";

type AnyEvent = Record<string, any>;

export interface HookCase {
	name: HookCaseName;
	/** Capabilities that let a plugin register the hook. */
	capabilities: string[];
	/** Dispatched to the selected provider only. */
	exclusive?: boolean;
	/** Not available to sandboxed plugins. */
	nativeOnly?: boolean;
	/** The event the host builds for the hook, before projection. */
	hostEvent: () => AnyEvent;
	/** Declared payload fields this dispatcher never sets. */
	hostOmits?: string[];
	dispatch: (
		pipeline: HookPipeline,
		event: AnyEvent,
		pluginId: string,
		fieldSlugs?: ReadonlySet<string>,
	) => Promise<unknown>;
}

const actor = () => ({ id: "user-1", role: 40, source: "api" as const, ...undeclared });

const bylineRecord = () => ({
	id: "byline-1",
	slug: "ada",
	displayName: "Ada",
	bio: null,
	websiteUrl: null,
	avatarMediaId: null,
	locale: "en",
	translationGroup: "byline-1",
	userId: "user-1",
	isGuest: false,
});

/** A stored entry as the host hands it to content hooks. */
export const hostEntry = () => ({
	id: "entry-1",
	type: "posts",
	slug: "hello",
	status: "draft",
	data: { title: "Hello" },
	authorId: "user-1",
	primaryBylineId: "byline-1",
	byline: bylineRecord(),
	bylines: [{ byline: bylineRecord(), sortOrder: 0, roleLabel: null, source: "explicit" }],
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-02T00:00:00.000Z",
	publishedAt: null,
	scheduledAt: null,
	liveRevisionId: "rev-live",
	draftRevisionId: "rev-draft",
	version: 3,
	locale: "en",
	translationGroup: "entry-1",
	seo: { title: null, description: null, image: null, canonical: null, noIndex: false },
	liveData: { title: "Hello (live)" },
	references: {},
	...undeclared,
});

const emailMessage = () => ({
	to: "reader@example.com",
	cc: ["cc@example.com"],
	replyTo: "editor@example.com",
	subject: "Hello",
	text: "Hi",
	html: "<p>Hi</p>",
	...undeclared,
});

const commentSubmission = () => ({
	collection: "posts",
	contentId: "entry-1",
	parentId: null,
	authorName: "Grace",
	authorEmail: "grace@example.com",
	authorUserId: null,
	body: "Nice post",
	ipHash: "hash",
	userAgent: "agent",
	...undeclared,
});

const storedComment = () => ({
	id: "comment-1",
	collection: "posts",
	contentId: "entry-1",
	parentId: null,
	authorName: "Grace",
	authorEmail: "grace@example.com",
	authorUserId: null,
	body: "Nice post",
	status: "approved",
	moderationMetadata: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...undeclared,
});

/** A page context as a theme builds it, with a host-defined query parameter in its URL. */
export const hostPage = () => ({
	url: `https://example.com/posts/hello?ref=home&_preview=${HOST_PARAMETER_VALUE}#top`,
	path: "/posts/hello",
	locale: "en",
	kind: "content",
	pageType: "article",
	title: "Hello | Site",
	pageTitle: "Hello",
	description: "A post",
	canonical: "https://example.com/posts/hello",
	image: null,
	content: { collection: "posts", id: "entry-1", slug: "hello", ...undeclared },
	seo: { ogTitle: null, ogDescription: null, ogImage: null, robots: null },
	articleMeta: { publishedTime: null, modifiedTime: null, author: "Ada" },
	siteName: "Site",
	breadcrumbs: [{ name: "Home", url: "/" }],
	siteUrl: "https://example.com",
	...undeclared,
});

const saveDetails = (event: AnyEvent) => ({
	locale: event.locale,
	translationOf: event.translationOf,
	editedBy: event.editedBy,
});

const lifecycle = (
	name: "plugin:install" | "plugin:activate" | "plugin:deactivate",
	run: (pipeline: HookPipeline, pluginId: string) => Promise<unknown>,
): HookCase => ({
	name,
	capabilities: [],
	hostEvent: () => ({}),
	dispatch: (pipeline, _event, pluginId) => run(pipeline, pluginId),
});

const policy = (
	name: "content:beforePublish" | "content:beforeSchedule" | "content:beforeUnpublish",
): HookCase => ({
	name,
	capabilities: ["hooks.content-policy:register"],
	hostEvent: () => ({
		content: hostEntry(),
		collection: "posts",
		origin: { source: "api", ...undeclared },
		actor: actor(),
		...(name === "content:beforeSchedule" ? { scheduledAt: "2026-02-01T00:00:00.000Z" } : {}),
		...undeclared,
	}),
	dispatch: (pipeline, event) => pipeline.runContentPolicy(name, event as never),
});

const stateChange = (
	name:
		| "content:afterPublish"
		| "content:afterUnpublish"
		| "content:afterRestore"
		| "content:afterSchedule"
		| "content:afterUnschedule",
): HookCase => ({
	name,
	capabilities: ["content:read"],
	hostEvent: () => ({ content: hostEntry(), collection: "posts", actor: actor() }),
	dispatch: (pipeline, event) => {
		switch (name) {
			case "content:afterPublish":
				return pipeline.runContentAfterPublish(event.content, event.collection, event.actor);
			case "content:afterUnpublish":
				return pipeline.runContentAfterUnpublish(event.content, event.collection, event.actor);
			case "content:afterRestore":
				return pipeline.runContentAfterRestore(event.content, event.collection, event.actor);
			case "content:afterSchedule":
				return pipeline.runContentAfterSchedule(event.content, event.collection, event.actor);
			case "content:afterUnschedule":
				return pipeline.runContentAfterUnschedule(event.content, event.collection, event.actor);
		}
	},
});

const exclusive = (pipeline: HookPipeline, name: string, event: AnyEvent, pluginId: string) => {
	pipeline.setExclusiveSelection(name, pluginId);
	return pipeline.invokeExclusiveHook(name, event);
};

export const HOOK_CASES: readonly HookCase[] = [
	lifecycle("plugin:install", (pipeline, id) => pipeline.runPluginInstall(id)),
	lifecycle("plugin:activate", (pipeline, id) => pipeline.runPluginActivate(id)),
	lifecycle("plugin:deactivate", (pipeline, id) => pipeline.runPluginDeactivate(id)),
	{
		name: "plugin:uninstall",
		capabilities: [],
		hostEvent: () => ({ deleteData: true }),
		dispatch: (pipeline, event, id) => pipeline.runPluginUninstall(id, event.deleteData),
	},
	{
		name: "content:beforeSave",
		capabilities: ["content:write"],
		hostEvent: () => ({
			content: { title: "Hello", body: "Text" },
			collection: "posts",
			isNew: false,
			id: "entry-1",
			actor: actor(),
			locale: "en",
			translationOf: "entry-0",
			editedBy: ["user-1"],
		}),
		dispatch: (pipeline, event, _pluginId, fieldSlugs) =>
			pipeline.runContentBeforeSave(
				event.content,
				event.collection,
				event.isNew,
				event.id,
				event.actor,
				saveDetails(event),
				fieldSlugs,
			),
	},
	{
		name: "content:afterSave",
		capabilities: ["content:read"],
		hostEvent: () => ({
			content: hostEntry(),
			collection: "posts",
			isNew: true,
			actor: actor(),
			locale: "en",
			translationOf: "entry-0",
			editedBy: ["user-1"],
		}),
		hostOmits: ["id"],
		dispatch: (pipeline, event) =>
			pipeline.runContentAfterSave(
				event.content,
				event.collection,
				event.isNew,
				event.actor,
				undefined,
				saveDetails(event),
			),
	},
	{
		name: "content:beforeDelete",
		capabilities: ["content:read"],
		hostEvent: () => ({ id: "entry-1", collection: "posts", permanent: false, actor: actor() }),
		dispatch: (pipeline, event) =>
			pipeline.runContentBeforeDelete(event.id, event.collection, event.actor),
	},
	{
		name: "content:afterDelete",
		capabilities: ["content:read"],
		hostEvent: () => ({ id: "entry-1", collection: "posts", permanent: true, actor: actor() }),
		dispatch: (pipeline, event) =>
			pipeline.runContentAfterDelete(event.id, event.collection, event.permanent, event.actor),
	},
	policy("content:beforePublish"),
	policy("content:beforeSchedule"),
	policy("content:beforeUnpublish"),
	stateChange("content:afterPublish"),
	stateChange("content:afterUnpublish"),
	stateChange("content:afterRestore"),
	stateChange("content:afterSchedule"),
	stateChange("content:afterUnschedule"),
	{
		name: "media:beforeUpload",
		capabilities: ["media:write"],
		hostEvent: () => ({ file: { name: "a.png", type: "image/png", size: 10, ...undeclared } }),
		dispatch: (pipeline, event) => pipeline.runMediaBeforeUpload(event.file),
	},
	{
		name: "media:afterUpload",
		capabilities: ["media:read"],
		hostEvent: () => ({
			actor: actor(),
			media: {
				id: "media-1",
				filename: "a.png",
				mimeType: "image/png",
				size: 10,
				url: "/media/media-1/a.png",
				createdAt: "2026-01-01T00:00:00.000Z",
				width: 1,
				height: 1,
				alt: null,
				caption: null,
				focalX: null,
				focalY: null,
				blurhash: null,
				dominantColor: null,
				folderId: null,
				status: "ready",
				storageKey: UNDECLARED_VALUE,
			},
		}),
		dispatch: (pipeline, event) => pipeline.runMediaAfterUpload(event.media, event.actor),
	},
	{
		name: "cron",
		capabilities: [],
		hostEvent: () => ({
			name: "daily",
			data: { count: 1 },
			scheduledAt: "2026-01-01T00:00:00.000Z",
			...undeclared,
		}),
		dispatch: (pipeline, event, id) => pipeline.invokeCronHook(id, event as never),
	},
	{
		name: "email:beforeSend",
		capabilities: ["hooks.email-events:register"],
		hostEvent: () => ({ message: emailMessage(), source: "plugin-a" }),
		dispatch: (pipeline, event) => pipeline.runEmailBeforeSend(event.message, event.source),
	},
	{
		name: "email:deliver",
		capabilities: ["hooks.email-transport:register"],
		exclusive: true,
		hostEvent: () => ({ message: emailMessage(), source: "plugin-a", ...undeclared }),
		dispatch: (pipeline, event, id) => exclusive(pipeline, "email:deliver", event, id),
	},
	{
		name: "email:afterSend",
		capabilities: ["hooks.email-events:register"],
		hostEvent: () => ({ message: emailMessage(), source: "plugin-a" }),
		dispatch: (pipeline, event) => pipeline.runEmailAfterSend(event.message, event.source),
	},
	{
		name: "comment:beforeCreate",
		capabilities: ["users:read"],
		hostEvent: () => ({ comment: commentSubmission(), metadata: { score: 1 }, ...undeclared }),
		dispatch: (pipeline, event) => pipeline.runCommentBeforeCreate(event as never),
	},
	{
		name: "comment:moderate",
		capabilities: ["users:read"],
		exclusive: true,
		hostEvent: () => ({
			comment: commentSubmission(),
			metadata: { score: 1 },
			collectionSettings: {
				commentsEnabled: true,
				commentsModeration: "all",
				commentsClosedAfterDays: 0,
				commentsAutoApproveUsers: false,
				...undeclared,
			},
			priorApprovedCount: 2,
			...undeclared,
		}),
		dispatch: (pipeline, event, id) => exclusive(pipeline, "comment:moderate", event, id),
	},
	{
		name: "comment:afterCreate",
		capabilities: ["users:read"],
		hostEvent: () => ({
			comment: storedComment(),
			metadata: { score: 1 },
			content: { id: "entry-1", collection: "posts", slug: "hello", title: "Hello", ...undeclared },
			contentAuthor: { id: "user-1", name: "Ada", email: "ada@example.com", ...undeclared },
			...undeclared,
		}),
		dispatch: (pipeline, event) => pipeline.runCommentAfterCreate(event as never),
	},
	{
		name: "comment:afterModerate",
		capabilities: ["users:read"],
		hostEvent: () => ({
			comment: storedComment(),
			previousStatus: "pending",
			newStatus: "approved",
			moderator: { id: "user-1", name: "Ada", ...undeclared },
			origin: { source: "admin", userId: "user-1", ...undeclared },
			...undeclared,
		}),
		dispatch: (pipeline, event) => pipeline.runCommentAfterModerate(event as never),
	},
	{
		name: "byline:afterSave",
		capabilities: ["bylines:read"],
		hostEvent: () => ({ byline: bylineRecord(), isNew: true }),
		dispatch: (pipeline, event) => pipeline.runBylineAfterSave(event.byline, event.isNew),
	},
	{
		name: "byline:afterDelete",
		capabilities: ["bylines:read"],
		hostEvent: () => ({ byline: bylineRecord() }),
		dispatch: (pipeline, event) => pipeline.runBylineAfterDelete(event.byline),
	},
	{
		name: "page:metadata",
		capabilities: [],
		hostEvent: () => ({ page: hostPage() }),
		dispatch: (pipeline, event) => pipeline.runPageMetadata(event as never),
	},
	{
		name: "page:fragments",
		capabilities: ["hooks.page-fragments:register"],
		nativeOnly: true,
		hostEvent: () => ({ page: hostPage() }),
		dispatch: (pipeline, event) => pipeline.runPageFragments(event as never),
	},
];

export function hookCase(name: HookCaseName): HookCase {
	const found = HOOK_CASES.find((entry) => entry.name === name);
	if (!found) throw new Error(`No hook case for ${name}`);
	return found;
}

export type DeliveryKind = "native" | "sandboxed";
export const DELIVERY_KINDS: readonly DeliveryKind[] = ["native", "sandboxed"];

export interface HookRun {
	/** The payload the plugin's handler received. */
	delivered: unknown;
	/** What the dispatcher returned, or the error it threw. */
	output?: unknown;
	error?: unknown;
}

function testDb(): Kysely<DbSchema> {
	return new Kysely<DbSchema>({
		dialect: new SqliteDialect({ database: new Database(":memory:") }),
	});
}

/**
 * Register one plugin for the case's hook, dispatch the case's host event,
 * and return what the handler received and what the dispatcher produced.
 */
export async function runHookCase(
	kind: DeliveryKind,
	entry: HookCase,
	options: {
		capabilities?: string[];
		returns?: unknown;
		errorPolicy?: "continue" | "abort";
		event?: AnyEvent;
		fieldSlugs?: ReadonlySet<string>;
		/** A handler of another native plugin, run before the plugin under test. */
		precedingHandler?: (event: unknown) => unknown;
	} = {},
): Promise<HookRun> {
	const pluginId = "plugin-under-test";
	const capabilities = options.capabilities ?? entry.capabilities;
	const errorPolicy = options.errorPolicy ?? "continue";
	const exclusiveHook = entry.exclusive ?? false;
	let delivered: unknown;

	let plugin: ResolvedPlugin;
	if (kind === "native") {
		plugin = {
			id: pluginId,
			version: "1.0.0",
			capabilities: capabilities as ResolvedPlugin["capabilities"],
			allowedHosts: [],
			storage: {},
			admin: { pages: [], widgets: [] },
			routes: {},
			hooks: {
				[entry.name]: {
					pluginId,
					priority: 100,
					timeout: 5000,
					dependencies: [],
					errorPolicy,
					exclusive: exclusiveHook,
					handler: async (event: unknown) => {
						delivered = event;
						return options.returns;
					},
				},
			},
		};
	} else {
		const instance = {
			id: `${pluginId}:1.0.0`,
			invokeHook: async (_name: string, event: unknown) => {
				delivered = JSON.parse(JSON.stringify(event));
				return options.returns === undefined
					? undefined
					: JSON.parse(JSON.stringify(options.returns));
			},
		} as unknown as SandboxedPluginInstance;
		const manifest = {
			id: pluginId,
			version: "1.0.0",
			capabilities,
			allowedHosts: [],
			storage: {},
			hooks: [{ name: entry.name, errorPolicy, exclusive: exclusiveHook }],
			routes: [],
			admin: {},
		} as unknown as PluginManifest;
		plugin = createSandboxedPluginProxy(manifest, instance);
	}

	const plugins = [plugin];
	if (options.precedingHandler) {
		const precedingId = "preceding-plugin";
		plugins.unshift({
			...plugin,
			id: precedingId,
			capabilities: entry.capabilities as ResolvedPlugin["capabilities"],
			hooks: {
				[entry.name]: {
					pluginId: precedingId,
					priority: 10,
					timeout: 5000,
					dependencies: [],
					errorPolicy: "abort",
					exclusive: false,
					handler: options.precedingHandler,
				},
			},
		});
	}
	const pipeline = new HookPipeline(plugins, { db: testDb() });
	try {
		const output = await entry.dispatch(
			pipeline,
			options.event ?? entry.hostEvent(),
			pluginId,
			options.fieldSlugs,
		);
		return { delivered, output };
	} catch (error) {
		return { delivered, error };
	}
}
