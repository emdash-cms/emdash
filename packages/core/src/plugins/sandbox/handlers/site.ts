import { createBylineAccess } from "../../byline-access.js";
import {
	createCommentAccess,
	createRedirectAccess,
	createSchemaAccess,
	RedirectAccessError,
} from "../../context.js";
import {
	isRecord,
	commentCountOptions,
	commentListOptions,
	requireCommentStatus,
	optionalLimit,
	optionalString,
	requireCollection,
	requireRedirectCreateInput,
	requireRedirectListOptions,
	requireRedirectUpdateInput,
	requireString,
	requireStringArray,
	requireTaxonomyTermCreateInput,
	validateCollectionName,
} from "./args.js";
import type { PluginOperationContext, PluginOperationHandler } from "./types.js";

type RedirectResult<T> =
	| { ok: true; value: T }
	| { ok: false; error: { code: string; message: string } };

async function redirectResult<T>(action: () => Promise<T>): Promise<RedirectResult<T>> {
	try {
		return { ok: true, value: await action() };
	} catch (error) {
		if (error instanceof RedirectAccessError) {
			return { ok: false, error: { code: error.code, message: error.message } };
		}
		throw error;
	}
}

function parseJsonObject(value: string | null): Record<string, unknown> | null {
	if (!value) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function parseStringArray(value: string | null): string[] {
	if (!value) return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed)
			? parsed.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}

function rowToTaxonomyTerm(row: {
	id: string;
	name: string;
	slug: string;
	label: string;
	parent_id: string | null;
	data: string | null;
	locale: string;
	translation_group: string | null;
}) {
	return {
		id: row.id,
		taxonomy: row.name,
		slug: row.slug,
		label: row.label,
		parentId: row.parent_id,
		data: parseJsonObject(row.data),
		locale: row.locale,
		translationGroup: row.translation_group,
	};
}

function requireTaxonomyWrite({ host }: PluginOperationContext) {
	const access = host.taxonomyWrite();
	if (!access) throw new Error("Taxonomy mutations are not available");
	return access;
}

function rowToUser(row: {
	id: string;
	email: string;
	name: string | null;
	role: number;
	created_at: string;
}) {
	return {
		id: row.id,
		email: row.email,
		name: row.name,
		role: row.role,
		createdAt: row.created_at,
	};
}

export const siteHandlers = {
	"schema/listCollections": (_args, { host }) => createSchemaAccess(host.db).listCollections(),
	"schema/getCollection": (args, { host }) => {
		const slug = requireString(args, "slug");
		validateCollectionName(slug);
		return createSchemaAccess(host.db).getCollection(slug);
	},

	"comments/get": (args, { host }) => createCommentAccess(host.db).get(requireString(args, "id")),
	"comments/list": (args, { host }) => createCommentAccess(host.db).list(commentListOptions(args)),
	"comments/count": (args, { host }) =>
		createCommentAccess(host.db).count(commentCountOptions(args)),
	"comments/setStatus": (args, { plugin, host }) => {
		const id = requireString(args, "id");
		const status = requireCommentStatus(args, "status");
		const expectedStatus = requireCommentStatus(args, "expectedStatus");
		const moderate = host.commentModerate();
		if (!moderate) throw new Error("Comment moderation is unavailable");
		return moderate(plugin.pluginId, id, status, expectedStatus);
	},

	"taxonomy/list": async (args, { host }) => {
		const locale = optionalString(args, "locale");
		let query = host.db.selectFrom("_emdash_taxonomy_defs").selectAll();
		if (locale !== undefined) query = query.where("locale", "=", locale);
		const rows = await query.orderBy("name", "asc").execute();
		return rows.map((row) => ({
			name: row.name,
			label: row.label,
			labelSingular: row.label_singular,
			hierarchical: row.hierarchical === 1,
			collections: parseStringArray(row.collections),
			locale: row.locale,
		}));
	},
	"taxonomy/terms": async (args, { host }) => {
		const taxonomy = requireString(args, "taxonomy");
		const locale = optionalString(args, "locale");
		// Manual order first, then label with `id asc` as a stable tiebreaker for
		// terms sharing both, matching TaxonomyRepository.findByName.
		let query = host.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("name", "=", taxonomy)
			.orderBy("sort_order", "asc")
			.orderBy("label", "asc")
			.orderBy("id", "asc");
		if (locale !== undefined) query = query.where("locale", "=", locale);
		return (await query.execute()).map(rowToTaxonomyTerm);
	},
	"taxonomy/entryTerms": async (args, { host }) => {
		const collection = requireString(args, "collection");
		const entryId = requireString(args, "entryId");
		const taxonomy = optionalString(args, "taxonomy");
		const locale = optionalString(args, "locale");
		// The pivot stores the term's translation_group in taxonomy_id, so the
		// join resolves an assignment into each locale's term row.
		let query = host.db
			.selectFrom("content_taxonomies")
			.innerJoin("taxonomies", "taxonomies.translation_group", "content_taxonomies.taxonomy_id")
			.selectAll("taxonomies")
			.where("content_taxonomies.collection", "=", collection)
			.where("content_taxonomies.entry_id", "=", entryId)
			.orderBy("taxonomies.locale", "asc");
		if (taxonomy !== undefined) query = query.where("taxonomies.name", "=", taxonomy);
		if (locale !== undefined) query = query.where("taxonomies.locale", "=", locale);
		return (await query.execute()).map(rowToTaxonomyTerm);
	},
	"taxonomy/createTerm": (args, context) => {
		const taxonomy = requireString(args, "taxonomy");
		const input = requireTaxonomyTermCreateInput(args, "input");
		return requireTaxonomyWrite(context).createTerm(taxonomy, input);
	},
	"taxonomy/addEntryTerms": (args, context) => {
		const collection = requireCollection(args);
		return requireTaxonomyWrite(context).addEntryTerms(
			collection,
			requireString(args, "entryId"),
			requireString(args, "taxonomy"),
			requireStringArray(args, "termIds"),
		);
	},
	"taxonomy/removeEntryTerms": (args, context) => {
		const collection = requireCollection(args);
		return requireTaxonomyWrite(context).removeEntryTerms(
			collection,
			requireString(args, "entryId"),
			requireString(args, "taxonomy"),
			requireStringArray(args, "termIds"),
		);
	},

	"bylines/get": (args, { host }) => createBylineAccess(host.db).get(requireString(args, "id")),
	"bylines/list": (args, { host }) =>
		createBylineAccess(host.db).list({
			locale: optionalString(args, "locale"),
			limit: optionalLimit(args),
			cursor: optionalString(args, "cursor"),
		}),
	"bylines/entriesBylines": (args, { host }) => {
		const collection = requireCollection(args);
		const entryIds = args.entryIds;
		if (!Array.isArray(entryIds) || !entryIds.every((id) => typeof id === "string")) {
			throw new Error("entryIds must be an array of strings");
		}
		return createBylineAccess(host.db).getEntriesBylines(collection, entryIds);
	},

	"redirect/list": (args, { host }) => {
		const options = requireRedirectListOptions(args);
		return redirectResult(() => createRedirectAccess(host.db).list(options));
	},
	"redirect/get": (args, { host }) => {
		const id = requireString(args, "id");
		return redirectResult(() => createRedirectAccess(host.db).get(id));
	},
	"redirect/create": (args, { host }) => {
		const input = requireRedirectCreateInput(args);
		return redirectResult(() => createRedirectAccess(host.db, true).create(input));
	},
	"redirect/update": (args, { host }) => {
		const id = requireString(args, "id");
		const input = requireRedirectUpdateInput(args);
		return redirectResult(() => createRedirectAccess(host.db, true).update(id, input));
	},
	"redirect/delete": (args, { host }) => {
		const id = requireString(args, "id");
		const revision = requireString(args, "revision");
		return redirectResult(() => createRedirectAccess(host.db, true).delete(id, { _rev: revision }));
	},

	"users/get": async (args, { host }) => {
		const row = await host.db
			.selectFrom("users")
			.where("id", "=", requireString(args, "id"))
			.select(["id", "email", "name", "role", "created_at"])
			.executeTakeFirst();
		return row ? rowToUser(row) : null;
	},
	"users/getByEmail": async (args, { host }) => {
		const row = await host.db
			.selectFrom("users")
			.where("email", "=", requireString(args, "email").toLowerCase())
			.select(["id", "email", "name", "role", "created_at"])
			.executeTakeFirst();
		return row ? rowToUser(row) : null;
	},
	"users/list": async (args, { host }) => {
		const limit = Math.max(1, Math.min(Number(args.limit) || 50, 100));
		let query = host.db
			.selectFrom("users")
			.select(["id", "email", "name", "role", "created_at"])
			.orderBy("id", "desc");
		if (args.role !== undefined) query = query.where("role", "=", Number(args.role));
		if (typeof args.cursor === "string" && args.cursor) query = query.where("id", "<", args.cursor);
		const rows = await query.limit(limit + 1).execute();
		const items = rows.slice(0, limit).map(rowToUser);
		return {
			items,
			nextCursor: rows.length > limit && items.length > 0 ? items.at(-1)!.id : undefined,
		};
	},
} satisfies Record<string, PluginOperationHandler>;
