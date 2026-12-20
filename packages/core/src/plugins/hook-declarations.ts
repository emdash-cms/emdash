/**
 * One declaration per plugin hook. See `hook-contract.ts` for how the
 * pipeline uses them.
 */

import { z } from "zod";

import type { ContentItem as HostContentItem } from "../database/repositories/types.js";
import { type PublicPageAuthorInput, sanitizePublicAuthor } from "../page/context.js";
import { isRecord } from "../plugin-utils.js";
import { getRequestContext } from "../request-context.js";
import {
	contributionList,
	definePluginHook,
	field,
	type FieldsOf,
	type NestedField,
	type PayloadOf,
} from "./hook-contract.js";
import { mediaAssetUrl } from "./media.js";
import type {
	ActorInfo,
	BylineInfo,
	CollectionCommentSettings,
	CommentSubmission,
	ContentActionOrigin,
	EmailMessage,
	MediaItem,
	PublicPageContext,
	StoredComment,
} from "./types.js";

const anyValue: NestedField = {};

/** Delivered as a copy, so a handler that changes it does not affect the host or other plugins. */
const copiedValue: NestedField = { deliver: (value) => structuredClone(value) };

// ── Shared payload fields ────────────────────────────────────────────────────

const actorFields = {
	id: anyValue,
	role: anyValue,
	source: anyValue,
} as const satisfies FieldsOf<ActorInfo>;

const bylineValue: NestedField = { requires: "bylines:read" };

const entryFields = {
	id: anyValue,
	type: anyValue,
	slug: anyValue,
	status: anyValue,
	data: anyValue,
	authorId: anyValue,
	primaryBylineId: anyValue,
	byline: bylineValue,
	bylines: bylineValue,
	createdAt: anyValue,
	updatedAt: anyValue,
	publishedAt: anyValue,
	scheduledAt: anyValue,
	liveRevisionId: anyValue,
	draftRevisionId: anyValue,
	version: anyValue,
	locale: anyValue,
	translationGroup: anyValue,
	seo: anyValue,
	liveData: anyValue,
	references: anyValue,
} as const satisfies FieldsOf<HostContentItem>;

const contentRecord = z.custom<Record<string, unknown>>();

const contentSaveDetails = {
	collection: field(z.string()),
	isNew: field(z.boolean()),
	/**
	 * ID of the existing item on `content:beforeSave` for an update. Absent on
	 * creates, where the ID is assigned when the save completes, and on
	 * `content:afterSave`, where `content.id` carries it.
	 */
	id: field(z.string().optional()),
	/**
	 * The acting user for this save. Carries the same authenticated identity
	 * used to set the revision author, so plugins (e.g. audit logs) can record
	 * who made the change.
	 */
	actor: field(z.custom<ActorInfo>().optional(), { fields: actorFields }),
	/**
	 * Locale of the entry being saved: the resolved target locale on a create,
	 * the stored entry's locale on an update.
	 */
	locale: field(z.string().optional()),
	/**
	 * ID of the source entry when a create comes from the translation flow.
	 * Absent on updates and on creates that start a new translation group.
	 */
	translationOf: field(z.string().optional()),
	/**
	 * Users whose edits this save holds, latest first. An ordinary save lists
	 * only its actor. A hook that checks the actor's role before accepting
	 * content must check everyone here. Absent when the save names no editors,
	 * such as an internal write without an authenticated user.
	 */
	editedBy: field(z.custom<readonly string[]>().optional()),
} as const;

const contentDeletePayload = {
	id: field(z.string()),
	collection: field(z.string()),
	/** `true` when the content is permanently deleted (not just trashed). */
	permanent: field(z.boolean()),
	actor: field(z.custom<ActorInfo>().optional(), { fields: actorFields }),
} as const;

const contentStateChangePayload = {
	/** The entry: field values in `data`, plus its slug, status, locale and metadata. */
	content: field(contentRecord, { fields: entryFields }),
	collection: field(z.string()),
	actor: field(z.custom<ActorInfo>().optional(), { fields: actorFields }),
} as const;

const contentActionOriginFields = {
	source: anyValue,
	pluginId: anyValue,
} as const satisfies FieldsOf<ContentActionOrigin>;

const contentPolicyPayload = {
	...contentStateChangePayload,
	/** What started the action: a user through the API, MCP or visual editor, a plugin, the scheduler, or the system. */
	origin: field(z.custom<ContentActionOrigin>(), { fields: contentActionOriginFields }),
	/** The acting user, when a user started the action. */
	actor: field(z.custom<ActorInfo>().optional(), { fields: actorFields }),
} as const;

const contentPolicyDecision = z.object({ cancel: z.literal(true), reason: z.string() }).optional();

const mediaItemFields = {
	id: anyValue,
	filename: anyValue,
	mimeType: anyValue,
	size: anyValue,
	url: anyValue,
	createdAt: anyValue,
	width: anyValue,
	height: anyValue,
	alt: anyValue,
	caption: anyValue,
	focalX: anyValue,
	focalY: anyValue,
	blurhash: anyValue,
	dominantColor: anyValue,
	folderId: anyValue,
	status: anyValue,
} as const satisfies FieldsOf<MediaItem>;

/**
 * The host's media URL can name the storage key, which serves the file
 * without authentication. Plugins that cannot read media bytes receive the
 * asset route URL that `ctx.media.get()` returns instead.
 */
function withoutStorageKeyUrl(value: unknown, capabilities: ReadonlySet<string>): unknown {
	if (capabilities.has("media:bytes:read")) return value;
	if (typeof value !== "object" || value === null) return value;
	const id = "id" in value ? value.id : undefined;
	const filename = "filename" in value ? value.filename : undefined;
	if (typeof id !== "string" || typeof filename !== "string") return { ...value, url: "" };
	return { ...value, url: mediaAssetUrl({ id, filename }) };
}

const emailMessageFields = {
	to: anyValue,
	cc: copiedValue,
	replyTo: anyValue,
	subject: anyValue,
	text: anyValue,
	html: anyValue,
} as const satisfies FieldsOf<EmailMessage>;

const emailPayload = {
	message: field(z.custom<EmailMessage>(), { fields: emailMessageFields }),
	/** Where the email originated — "system" for auth emails, plugin ID for plugin emails */
	source: field(z.string()),
} as const;

const emailMessage = z.object({
	to: z.string(),
	cc: z.array(z.string()).optional(),
	replyTo: z.string().optional(),
	subject: z.string(),
	text: z.string(),
	html: z.string().optional(),
});

const person: NestedField = { requires: "users:read" };

const commentSubmissionFields = {
	collection: anyValue,
	contentId: anyValue,
	parentId: anyValue,
	authorName: person,
	authorEmail: person,
	authorUserId: person,
	body: anyValue,
	ipHash: person,
	userAgent: person,
} as const satisfies FieldsOf<CommentSubmission>;

const storedCommentFields = {
	id: anyValue,
	collection: anyValue,
	contentId: anyValue,
	parentId: anyValue,
	authorName: person,
	authorEmail: person,
	authorUserId: person,
	body: anyValue,
	status: anyValue,
	moderationMetadata: anyValue,
	createdAt: anyValue,
	updatedAt: anyValue,
} as const satisfies FieldsOf<StoredComment>;

const collectionCommentSettingsFields = {
	commentsEnabled: anyValue,
	commentsModeration: anyValue,
	commentsClosedAfterDays: anyValue,
	commentsAutoApproveUsers: anyValue,
} as const satisfies FieldsOf<CollectionCommentSettings>;

const commentMetadata = field(z.custom<Record<string, unknown>>());

const bylineInfoFields = {
	id: anyValue,
	slug: anyValue,
	displayName: anyValue,
	bio: anyValue,
	websiteUrl: anyValue,
	avatarMediaId: anyValue,
	locale: anyValue,
	translationGroup: anyValue,
	jobTitle: anyValue,
	profileLinks: copiedValue,
} as const satisfies FieldsOf<BylineInfo>;

/** Query parameters the host defines for its own credentials. */
export const HOST_CREDENTIAL_QUERY_PARAMS: ReadonlySet<string> = new Set(["_preview"]);

function decodeQueryName(raw: string): string {
	try {
		return decodeURIComponent(raw.replaceAll("+", " "));
	} catch {
		return raw;
	}
}

/**
 * The URL with the value of every host credential parameter removed. The
 * parameter keeps its name, so `searchParams.has()` answers as before.
 */
export function withoutHostCredentials(value: unknown): unknown {
	if (typeof value !== "string") return value;
	const queryStart = value.indexOf("?");
	if (queryStart === -1) return value;
	const hashStart = value.indexOf("#", queryStart);
	const queryEnd = hashStart === -1 ? value.length : hashStart;
	let changed = false;
	const parts = value
		.slice(queryStart + 1, queryEnd)
		.split("&")
		.map((part) => {
			const separator = part.indexOf("=");
			if (separator === -1 || separator === part.length - 1) return part;
			const rawName = part.slice(0, separator);
			if (!HOST_CREDENTIAL_QUERY_PARAMS.has(decodeQueryName(rawName))) return part;
			changed = true;
			return `${rawName}=`;
		});
	if (!changed) return value;
	return `${value.slice(0, queryStart + 1)}${parts.join("&")}${value.slice(queryEnd)}`;
}

function isPreviewRender(): boolean {
	return getRequestContext()?.preview !== undefined;
}

/** The page context as page hooks receive it. */
export type HookPageContext = PublicPageContext & {
	/** `true` when the page renders a draft through a preview link. */
	preview: boolean;
};

function sanitizeDeliveredAuthors(value: unknown): unknown {
	if (!Array.isArray(value)) return value;
	const projected: BylineInfo[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- runtime object guard above; sanitizePublicAuthor projects only allowlisted public BylineInfo fields
		projected.push(sanitizePublicAuthor(item as PublicPageAuthorInput));
	}
	return projected;
}

function sanitizeDeliveredGraphIds(value: unknown): unknown {
	if (!value || typeof value !== "object" || Array.isArray(value)) return value;
	const projected: Record<string, string> = {};
	for (const [key, idValue] of Object.entries(value)) {
		if (typeof idValue === "string") {
			projected[key] = String(withoutHostCredentials(idValue));
		}
	}
	return projected;
}

const pageContentFields = {
	collection: anyValue,
	id: anyValue,
	slug: anyValue,
} as const satisfies FieldsOf<NonNullable<PublicPageContext["content"]>>;

const pageContextFields = {
	url: { deliver: withoutHostCredentials },
	path: anyValue,
	locale: anyValue,
	kind: anyValue,
	pageType: anyValue,
	title: anyValue,
	pageTitle: anyValue,
	description: anyValue,
	canonical: { deliver: withoutHostCredentials },
	image: anyValue,
	content: { fields: pageContentFields },
	seo: copiedValue,
	articleMeta: copiedValue,
	siteName: anyValue,
	breadcrumbs: copiedValue,
	siteUrl: anyValue,
	canonicalQueryParams: copiedValue,
	authors: { deliver: sanitizeDeliveredAuthors },
	access: copiedValue,
	graphIds: { deliver: sanitizeDeliveredGraphIds },
	preview: { compute: isPreviewRender },
} as const satisfies FieldsOf<HookPageContext>;

function omitDraftCredits(page: unknown): unknown {
	const context = getRequestContext();
	if (!context?.editMode && context?.preview === undefined) return page;
	if (!isRecord(page)) return page;

	// The projection owns these copies. The authorized render still needs the full graph.
	delete page.authors;
	if (isRecord(page.articleMeta)) delete page.articleMeta.author;
	if (isRecord(page.graphIds)) {
		for (const key of Object.keys(page.graphIds)) {
			if (key.startsWith("author:")) delete page.graphIds[key];
		}
	}
	return page;
}

const pagePayload = {
	page: field(z.custom<HookPageContext>(), {
		fields: pageContextFields,
		deliver: omitDraftCredits,
	}),
} as const;

const optionalKey = z.string().optional();

const pageMetadataContribution = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("meta"), name: z.string(), content: z.string(), key: optionalKey }),
	z.object({
		kind: z.literal("property"),
		property: z.string(),
		content: z.string(),
		key: optionalKey,
	}),
	z.object({
		kind: z.literal("link"),
		rel: z.enum(["canonical", "alternate", "author", "license", "nlweb", "site.standard.document"]),
		href: z.string(),
		hreflang: z.string().optional(),
		key: optionalKey,
	}),
	z.object({
		kind: z.literal("jsonld"),
		id: z.string().optional(),
		graph: z.union([z.record(z.string(), z.unknown()), z.array(z.record(z.string(), z.unknown()))]),
	}),
	z.object({
		kind: z.literal("jsonld-node"),
		id: z.string().min(1),
		node: z.record(z.string(), z.unknown()).optional(),
		mode: z.enum(["replace", "merge", "remove"]),
	}),
]);

const placement = z.enum(["head", "body:start", "body:end"]);
const fragmentAttributes = z.record(z.string(), z.string()).optional();

const pageFragmentContribution = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("external-script"),
		placement,
		src: z.string(),
		async: z.boolean().optional(),
		defer: z.boolean().optional(),
		attributes: fragmentAttributes,
		key: optionalKey,
	}),
	z.object({
		kind: z.literal("inline-script"),
		placement,
		code: z.string(),
		attributes: fragmentAttributes,
		key: optionalKey,
	}),
	z.object({ kind: z.literal("html"), placement, html: z.string(), key: optionalKey }),
]);

// ── Declarations ─────────────────────────────────────────────────────────────

const pluginInstall = definePluginHook({
	name: "plugin:install",
	register: null,
	payload: {},
	result: null,
});

const pluginActivate = definePluginHook({
	name: "plugin:activate",
	register: null,
	payload: {},
	result: null,
});

const pluginDeactivate = definePluginHook({
	name: "plugin:deactivate",
	register: null,
	payload: {},
	result: null,
});

const pluginUninstall = definePluginHook({
	name: "plugin:uninstall",
	register: null,
	payload: {
		/** `true` when the administrator chose to delete the plugin's data. */
		deleteData: field(z.boolean()),
	},
	result: null,
});

const contentBeforeSave = definePluginHook({
	name: "content:beforeSave",
	register: "content:write",
	payload: {
		/** The field values being saved, keyed by field slug. */
		content: field(contentRecord),
		...contentSaveDetails,
	},
	/** Field values to save in place of the ones received, plus an optional `slug`. */
	result: z.record(z.string(), z.unknown()).nullish(),
});

const contentAfterSave = definePluginHook({
	name: "content:afterSave",
	register: "content:read",
	payload: {
		/** The saved entry: field values in `data`, plus its slug, status, locale and metadata. */
		content: field(contentRecord, { fields: entryFields }),
		...contentSaveDetails,
	},
	result: null,
});

const contentBeforeDelete = definePluginHook({
	name: "content:beforeDelete",
	register: "content:read",
	payload: contentDeletePayload,
	/** `false` stops the deletion. */
	result: z.boolean().nullish(),
	invalidResult: "ignore",
});

const contentAfterDelete = definePluginHook({
	name: "content:afterDelete",
	register: "content:read",
	payload: contentDeletePayload,
	result: null,
});

const contentBeforePublish = definePluginHook({
	name: "content:beforePublish",
	register: "hooks.content-policy:register",
	payload: contentPolicyPayload,
	result: contentPolicyDecision,
});

const contentBeforeSchedule = definePluginHook({
	name: "content:beforeSchedule",
	register: "hooks.content-policy:register",
	payload: {
		...contentPolicyPayload,
		/** When the entry is to be published. */
		scheduledAt: field(z.string()),
	},
	result: contentPolicyDecision,
});

const contentBeforeUnpublish = definePluginHook({
	name: "content:beforeUnpublish",
	register: "hooks.content-policy:register",
	payload: contentPolicyPayload,
	result: contentPolicyDecision,
});

const contentAfterPublish = definePluginHook({
	name: "content:afterPublish",
	register: "content:read",
	payload: contentStateChangePayload,
	result: null,
});

const contentAfterUnpublish = definePluginHook({
	name: "content:afterUnpublish",
	register: "content:read",
	payload: contentStateChangePayload,
	result: null,
});

const contentAfterRestore = definePluginHook({
	name: "content:afterRestore",
	register: "content:read",
	payload: contentStateChangePayload,
	result: null,
});

const contentAfterSchedule = definePluginHook({
	name: "content:afterSchedule",
	register: "content:read",
	payload: contentStateChangePayload,
	result: null,
});

const contentAfterUnschedule = definePluginHook({
	name: "content:afterUnschedule",
	register: "content:read",
	payload: contentStateChangePayload,
	result: null,
});

/** The file being uploaded: its name, MIME type and size in bytes. */
type UploadFile = { name: string; type: string; size: number };

const uploadFileFields = {
	name: anyValue,
	type: anyValue,
	size: anyValue,
} as const satisfies FieldsOf<UploadFile>;

const mediaBeforeUpload = definePluginHook({
	name: "media:beforeUpload",
	register: "media:write",
	payload: {
		file: field(z.custom<UploadFile>(), { fields: uploadFileFields }),
	},
	/** File information to use in place of the one received. */
	result: z.object({ name: z.string(), type: z.string(), size: z.number() }).nullish(),
});

const mediaAfterUpload = definePluginHook({
	name: "media:afterUpload",
	register: "media:read",
	payload: {
		media: field(z.custom<MediaItem>(), {
			fields: mediaItemFields,
			deliver: withoutStorageKeyUrl,
		}),
		actor: field(z.custom<ActorInfo>().optional(), { fields: actorFields }),
	},
	result: null,
});

const cron = definePluginHook({
	name: "cron",
	register: null,
	payload: {
		/** The task name the plugin scheduled. */
		name: field(z.string()),
		/** The data the plugin stored with the task. */
		data: field(z.custom<Record<string, unknown>>().optional()),
		scheduledAt: field(z.string()),
	},
	result: null,
});

const emailBeforeSend = definePluginHook({
	name: "email:beforeSend",
	register: "hooks.email-events:register",
	payload: emailPayload,
	/** A message to send in place of the one received, or `false` to cancel. */
	result: z.union([z.literal(false), emailMessage]).nullish(),
	invalidResult: "ignore",
});

const emailDeliver = definePluginHook({
	name: "email:deliver",
	register: "hooks.email-transport:register",
	payload: emailPayload,
	result: null,
});

const emailAfterSend = definePluginHook({
	name: "email:afterSend",
	register: "hooks.email-events:register",
	payload: emailPayload,
	result: null,
});

const commentBeforeCreate = definePluginHook({
	name: "comment:beforeCreate",
	register: "users:read",
	payload: {
		comment: field(z.custom<CommentSubmission>(), { fields: commentSubmissionFields }),
		/** Metadata bag — plugins can attach signals for the moderator */
		metadata: commentMetadata,
	},
	/**
	 * The event with changes, or `false` to reject the comment. Only
	 * `comment.authorName`, `comment.authorEmail`, `comment.body` and
	 * `metadata` are applied.
	 */
	result: z
		.union([
			z.literal(false),
			z.object({
				comment: z
					.object({
						collection: z.unknown(),
						contentId: z.unknown(),
						parentId: z.unknown(),
						authorName: z.string(),
						authorEmail: z.string(),
						authorUserId: z.unknown(),
						body: z.string(),
						ipHash: z.unknown(),
						userAgent: z.unknown(),
					})
					.partial()
					.optional(),
				metadata: z.record(z.string(), z.unknown()).optional(),
			}),
		])
		.nullish(),
	invalidResult: "ignore",
});

const commentModerate = definePluginHook({
	name: "comment:moderate",
	register: "users:read",
	payload: {
		comment: field(z.custom<CommentSubmission>(), { fields: commentSubmissionFields }),
		metadata: commentMetadata,
		collectionSettings: field(z.custom<CollectionCommentSettings>(), {
			fields: collectionCommentSettingsFields,
		}),
		/** Number of prior approved comments from this email address */
		priorApprovedCount: field(z.number()),
	},
	/** The comment's initial status and an optional reason. */
	result: z.object({
		status: z.enum(["approved", "pending", "spam"]),
		reason: z.string().optional(),
	}),
});

const commentAfterCreate = definePluginHook({
	name: "comment:afterCreate",
	register: "users:read",
	payload: {
		comment: field(z.custom<StoredComment>(), { fields: storedCommentFields }),
		metadata: commentMetadata,
		/** The content item the comment is on */
		content: field(z.custom<{ id: string; collection: string; slug: string; title?: string }>(), {
			fields: { id: anyValue, collection: anyValue, slug: anyValue, title: anyValue },
		}),
		/** The content author (for notifications) */
		contentAuthor: field(
			z.custom<{ id: string; name: string | null; email: string }>().optional(),
			{
				fields: { id: person, name: person, email: person },
			},
		),
	},
	result: null,
});

type CommentModerationOrigin =
	| { source: "admin"; userId: string }
	| { source: "plugin"; pluginId: string };

const commentModerationOriginFields = {
	source: anyValue,
	userId: person,
	pluginId: anyValue,
} as const satisfies FieldsOf<CommentModerationOrigin>;

const commentAfterModerate = definePluginHook({
	name: "comment:afterModerate",
	register: "users:read",
	payload: {
		comment: field(z.custom<StoredComment>(), { fields: storedCommentFields }),
		previousStatus: field(z.string()),
		newStatus: field(z.string()),
		/** The admin who moderated */
		moderator: field(z.custom<{ id: string; name: string | null }>(), {
			fields: { id: person, name: person },
		}),
		/** Identifies whether an administrator or a plugin initiated the transition. */
		origin: field(z.custom<CommentModerationOrigin>().optional(), {
			fields: commentModerationOriginFields,
		}),
	},
	result: null,
});

const bylineAfterSave = definePluginHook({
	name: "byline:afterSave",
	register: "bylines:read",
	payload: {
		byline: field(z.custom<BylineInfo>(), { fields: bylineInfoFields }),
		isNew: field(z.boolean()),
	},
	result: null,
});

const bylineAfterDelete = definePluginHook({
	name: "byline:afterDelete",
	register: "bylines:read",
	payload: {
		byline: field(z.custom<BylineInfo>(), { fields: bylineInfoFields }),
	},
	result: null,
});

const pageMetadata = definePluginHook({
	name: "page:metadata",
	register: null,
	payload: pagePayload,
	...contributionList(pageMetadataContribution),
});

const pageFragments = definePluginHook({
	name: "page:fragments",
	register: "hooks.page-fragments:register",
	payload: pagePayload,
	...contributionList(pageFragmentContribution),
});

export const HOOK_DECLARATIONS = {
	"plugin:install": pluginInstall,
	"plugin:activate": pluginActivate,
	"plugin:deactivate": pluginDeactivate,
	"plugin:uninstall": pluginUninstall,
	"content:beforeSave": contentBeforeSave,
	"content:afterSave": contentAfterSave,
	"content:beforeDelete": contentBeforeDelete,
	"content:afterDelete": contentAfterDelete,
	"content:beforePublish": contentBeforePublish,
	"content:beforeSchedule": contentBeforeSchedule,
	"content:beforeUnpublish": contentBeforeUnpublish,
	"content:afterPublish": contentAfterPublish,
	"content:afterUnpublish": contentAfterUnpublish,
	"content:afterRestore": contentAfterRestore,
	"content:afterSchedule": contentAfterSchedule,
	"content:afterUnschedule": contentAfterUnschedule,
	"media:beforeUpload": mediaBeforeUpload,
	"media:afterUpload": mediaAfterUpload,
	cron,
	"email:beforeSend": emailBeforeSend,
	"email:deliver": emailDeliver,
	"email:afterSend": emailAfterSend,
	"comment:beforeCreate": commentBeforeCreate,
	"comment:moderate": commentModerate,
	"comment:afterCreate": commentAfterCreate,
	"comment:afterModerate": commentAfterModerate,
	"byline:afterSave": bylineAfterSave,
	"byline:afterDelete": bylineAfterDelete,
	"page:metadata": pageMetadata,
	"page:fragments": pageFragments,
} as const;

export type DeclaredHookName = keyof typeof HOOK_DECLARATIONS;

/** The payload a plugin registered for hook `N` receives. */
export type HookEvent<N extends DeclaredHookName> = PayloadOf<(typeof HOOK_DECLARATIONS)[N]>;
