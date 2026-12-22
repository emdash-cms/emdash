/**
 * Lint rule that keeps content entry lookups by caller input inside the entry
 * resolver. Part of the `emdash` oxlint plugin in `scripts/lint/emdash-plugin.mjs`.
 *
 * It cannot catch:
 * - a lookup written by hand from other methods (`findById(x) ?? findBySlug(x)`
 *   on a receiver it does not recognise, or `findMany` with a slug filter);
 * - raw SQL against `ec_*` tables;
 * - a method taken off the object first (`const { findBySlug } = repo`);
 * - `findBySlug` or `findBySlugIncludingTrashed` on a receiver it cannot tell is
 *   a `ContentRepository`, such as `this.repo` or an untyped parameter.
 */

import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The resolver, and the repository that runs its queries. */
const RESOLVER_FILES = new Set([
	"packages/core/src/content/entry-ref.ts",
	"packages/core/src/database/repositories/content.ts",
]);

const LOOKUP_METHODS = new Set([
	"findByIdOrSlug",
	"findByIdOrSlugIncludingTrashed",
	"findManyByIdOrSlug",
	"findByEntryRef",
	"findManyByEntryRefs",
]);

/** Methods other repositories share a name with; matched only on a `ContentRepository`. */
const CONTENT_SLUG_METHODS = new Set(["findBySlug", "findBySlugIncludingTrashed"]);

const CONTENT_REPOSITORY = "ContentRepository";

/**
 * Files that may still look an entry up directly, with how many calls each
 * holds and why it cannot use `resolveEntry`. Counts may only go down: the rule
 * reports a file that holds more than its count, and a file that holds fewer.
 *
 * @type {Map<string, { count: number; reason: string }>}
 */
const ALLOWED_LOOKUPS = new Map([
	[
		"packages/core/src/api/handlers/content.ts",
		{
			count: 1,
			reason:
				"Checks that a staged slug is free in the entry's own locale before publishing; it names no entry from caller input.",
		},
	],
	[
		"packages/core/src/astro/routes/api/import/wordpress/execute.ts",
		{
			count: 1,
			reason:
				"Skips an imported post whose slug already exists in the locale the import writes it in.",
		},
	],
	[
		"packages/core/src/astro/routes/api/import/wordpress-plugin/execute.ts",
		{
			count: 1,
			reason:
				"Skips an imported post whose slug already exists in the locale the import writes it in.",
		},
	],
]);

const TS_WRAPPERS = new Set([
	"TSAsExpression",
	"TSNonNullExpression",
	"TSSatisfiesExpression",
	"TSTypeAssertion",
	"ParenthesizedExpression",
	"ChainExpression",
]);

function unwrap(node) {
	let current = node;
	while (current && TS_WRAPPERS.has(current.type)) current = current.expression;
	return current;
}

function calledMember(node) {
	const callee = unwrap(node.callee);
	if (callee?.type !== "MemberExpression") return undefined;
	let method;
	if (!callee.computed && callee.property.type === "Identifier") method = callee.property.name;
	else if (callee.computed && callee.property.type === "Literal")
		method = String(callee.property.value);
	else return undefined;
	return { method, object: unwrap(callee.object) };
}

function isNewContentRepository(node) {
	return (
		node?.type === "NewExpression" &&
		node.callee.type === "Identifier" &&
		node.callee.name === CONTENT_REPOSITORY
	);
}

function isContentRepositoryType(annotation) {
	const type = annotation?.typeAnnotation;
	return (
		type?.type === "TSTypeReference" &&
		type.typeName.type === "Identifier" &&
		type.typeName.name === CONTENT_REPOSITORY
	);
}

/**
 * Bans calling the repository's entry lookups outside the resolver. Code that
 * names an entry from caller input calls `resolveEntry` or
 * `resolveEntriesForWrite` from `packages/core/src/content/entry-ref.ts`, which
 * say whether the lookup serves a read or a write.
 *
 * `findByIdOrSlug` and the other resolver lookups are matched on any object.
 * `findBySlug` and `findBySlugIncludingTrashed` are matched on
 * `new ContentRepository(...)` and on names the file declares or types as a
 * `ContentRepository`, since other repositories have methods with those names.
 */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Resolve content entries from caller input with resolveEntry()",
		},
		messages: {
			lookup:
				"Don't call {{method}}() outside the entry resolver. Use resolveEntry() or resolveEntriesForWrite() from content/entry-ref.",
			stale:
				"This file now holds {{found}} direct entry lookups. Lower its count in scripts/lint/rules/no-entry-lookup-outside-resolver.mjs from {{allowed}} to {{found}}.",
		},
		schema: [
			{
				type: "object",
				properties: {
					// Replaces the built-in allow-list. Used by the rule's tests.
					existing: { type: "object", additionalProperties: { type: "integer" } },
				},
				additionalProperties: false,
			},
		],
	},
	create(context) {
		const file = relative(REPO_ROOT, context.filename).replaceAll("\\", "/");
		if (RESOLVER_FILES.has(file)) return {};
		const existing = context.options[0]?.existing;
		const allowed = existing ? (existing[file] ?? 0) : (ALLOWED_LOOKUPS.get(file)?.count ?? 0);
		const found = [];
		const repositories = new Set();
		const slugLookups = [];

		return {
			VariableDeclarator(node) {
				if (node.id.type === "Identifier" && isNewContentRepository(unwrap(node.init))) {
					repositories.add(node.id.name);
				}
			},
			Identifier(node) {
				if (isContentRepositoryType(node.typeAnnotation)) repositories.add(node.name);
			},
			CallExpression(node) {
				const member = calledMember(node);
				if (member === undefined) return;
				const { method, object } = member;
				const report = { node, messageId: "lookup", data: { method } };
				if (LOOKUP_METHODS.has(method)) found.push(report);
				else if (CONTENT_SLUG_METHODS.has(method)) {
					if (isNewContentRepository(object)) found.push(report);
					else if (object?.type === "Identifier") slugLookups.push({ name: object.name, report });
				}
			},
			"Program:exit"(node) {
				for (const { name, report } of slugLookups) {
					if (repositories.has(name)) found.push(report);
				}
				if (found.length > allowed) {
					for (const report of found) context.report(report);
				} else if (found.length < allowed) {
					context.report({
						node,
						messageId: "stale",
						data: { found: String(found.length), allowed: String(allowed) },
					});
				}
			},
		};
	},
};
