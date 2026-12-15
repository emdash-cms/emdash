import { createBylineAccess } from "../../byline-access.js";
import {
	createCommentAccess,
	createRedirectAccess,
	createSchemaAccess,
	RedirectAccessError,
} from "../../context.js";
import { isRecord } from "./input.js";
import type { PluginOperationContext, PluginOperationHandlers } from "./types.js";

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
	"schema/listCollections": (_input, { host }) => createSchemaAccess(host.db).listCollections(),
	"schema/getCollection": ({ slug }, { host }) => createSchemaAccess(host.db).getCollection(slug),

	"comments/get": ({ id }, { host }) => createCommentAccess(host.db).get(id),
	"comments/list": (input, { host }) => createCommentAccess(host.db).list(input),
	"comments/count": (input, { host }) => createCommentAccess(host.db).count(input),
	"comments/setStatus": ({ id, status, expectedStatus }, { plugin, host }) => {
		const moderate = host.commentModerate();
		if (!moderate) throw new Error("Comment moderation is unavailable");
		return moderate(plugin.pluginId, id, status, expectedStatus);
	},

	"taxonomy/list": async ({ locale }, { host }) => {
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
	"taxonomy/terms": async ({ taxonomy, locale }, { host }) => {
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
	"taxonomy/entryTerms": async ({ collection, entryId, taxonomy, locale }, { host }) => {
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
	"taxonomy/createTerm": ({ taxonomy, input }, context) =>
		requireTaxonomyWrite(context).createTerm(taxonomy, input),
	"taxonomy/addEntryTerms": ({ collection, entryId, taxonomy, termIds }, context) =>
		requireTaxonomyWrite(context).addEntryTerms(collection, entryId, taxonomy, termIds),
	"taxonomy/removeEntryTerms": ({ collection, entryId, taxonomy, termIds }, context) =>
		requireTaxonomyWrite(context).removeEntryTerms(collection, entryId, taxonomy, termIds),

	"bylines/get": ({ id }, { host }) => createBylineAccess(host.db).get(id),
	"bylines/list": (input, { host }) => createBylineAccess(host.db).list(input),
	"bylines/entriesBylines": ({ collection, entryIds }, { host }) =>
		createBylineAccess(host.db).getEntriesBylines(collection, entryIds),

	"redirect/list": (options, { host }) =>
		redirectResult(() => createRedirectAccess(host.db).list(options)),
	"redirect/get": ({ id }, { host }) => redirectResult(() => createRedirectAccess(host.db).get(id)),
	"redirect/create": ({ input }, { host }) =>
		redirectResult(() => createRedirectAccess(host.db, true).create(input)),
	"redirect/update": ({ id, input }, { host }) =>
		redirectResult(() => createRedirectAccess(host.db, true).update(id, input)),
	"redirect/delete": ({ id, revision }, { host }) =>
		redirectResult(() => createRedirectAccess(host.db, true).delete(id, { _rev: revision })),

	"users/get": async ({ id }, { host }) => {
		const row = await host.db
			.selectFrom("users")
			.where("id", "=", id)
			.select(["id", "email", "name", "role", "created_at"])
			.executeTakeFirst();
		return row ? rowToUser(row) : null;
	},
	"users/getByEmail": async ({ email }, { host }) => {
		const row = await host.db
			.selectFrom("users")
			.where("email", "=", email.toLowerCase())
			.select(["id", "email", "name", "role", "created_at"])
			.executeTakeFirst();
		return row ? rowToUser(row) : null;
	},
	"users/list": async ({ role, limit, cursor }, { host }) => {
		let query = host.db
			.selectFrom("users")
			.select(["id", "email", "name", "role", "created_at"])
			.orderBy("id", "desc");
		if (role !== undefined) query = query.where("role", "=", role);
		if (cursor) query = query.where("id", "<", cursor);
		const rows = await query.limit(limit + 1).execute();
		const items = rows.slice(0, limit).map(rowToUser);
		return {
			items,
			nextCursor: rows.length > limit && items.length > 0 ? items.at(-1)!.id : undefined,
		};
	},
} satisfies Partial<PluginOperationHandlers>;
