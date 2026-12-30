/**
 * `emdash/no-barrel-imports`: disallows importing from known barrel entry points
 * that pull client UI modules into server/Worker bundles or create internal
 * self-imports inside `packages/core/src`.
 */

import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const CORE_SRC_PREFIX = "packages/core/src/";
const CORE_ROOT_BARREL = "packages/core/src/index.ts";
const CORE_API_BARREL_ALIASES = new Set(["#api/index", "#api/index.js", "#api/index.ts"]);
const CORE_API_BARREL_PATHS = new Set([
	"packages/core/src/api/index",
	"packages/core/src/api/index.js",
	"packages/core/src/api/index.ts",
	"packages/core/src/api",
]);

const ADMIN_PACKAGE_BARRELS = new Set([
	"@emdash-cms/admin",
	"@emdash-cms/admin/index",
	"@emdash-cms/admin/index.js",
	"@emdash-cms/admin/index.ts",
]);

const ADMIN_LOCALE_BARRELS = new Set([
	"@emdash-cms/admin/locales",
	"@emdash-cms/admin/locales/index",
	"@emdash-cms/admin/locales/index.js",
	"@emdash-cms/admin/locales/index.ts",
]);

function isTypeOnlyImport(node) {
	return node.importKind === "type";
}

function isTypeOnlyExport(node) {
	return node.exportKind === "type";
}

const SPECIFIER_POSTFIX_RE = /(?<=.)[?#].*$/;
const TRAILING_SLASH_RE = /\/+$/;

function normalizeSpecifier(specifier) {
	return specifier.replace(SPECIFIER_POSTFIX_RE, "").replace(TRAILING_SLASH_RE, "");
}

function stringSource(node) {
	if (node?.type === "Literal" && typeof node.value === "string") return node.value;
	if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked;
	}
	return undefined;
}

function isRelativeCoreApiBarrel(filename, relPath, source) {
	if (!source.startsWith(".") || relPath === CORE_ROOT_BARREL) return false;
	const resolved = relative(REPO_ROOT, resolve(dirname(filename), source)).replaceAll("\\", "/");
	return CORE_API_BARREL_PATHS.has(resolved);
}

export default {
	meta: {
		type: "problem",
		docs: {
			description: "Disallow importing from admin and internal core barrel modules",
		},
		messages: {
			adminPackage:
				"Import from a specific @emdash-cms/admin subpath (e.g. @emdash-cms/admin/internal/app, @emdash-cms/admin/locales/config) or @emdash-cms/internal-utils instead of the package barrel.",
			adminLocales:
				"Import from @emdash-cms/admin/locales/config, @emdash-cms/admin/locales/server, or @emdash-cms/admin/locales/emails instead of the locales barrel.",
			coreSelfImport:
				"Do not self-import from 'emdash' inside packages/core/src. Import from the internal module path or # alias directly.",
			coreApiBarrel:
				"Import handlers directly from #api/handlers/<name>.js or #api/error.js instead of the #api/index.js barrel.",
		},
		schema: [
			{
				type: "object",
				properties: {
					checkCoreInternal: { type: "boolean" },
				},
				additionalProperties: false,
			},
		],
	},
	create(context) {
		const relPath = relative(REPO_ROOT, context.filename).replaceAll("\\", "/");
		const checkCoreInternal =
			context.options[0]?.checkCoreInternal ?? relPath.startsWith(CORE_SRC_PREFIX);

		function checkSpecifier(node, rawSource, isTypeOnly) {
			if (!rawSource) return;
			const source = normalizeSpecifier(rawSource);

			if (!isTypeOnly) {
				if (ADMIN_PACKAGE_BARRELS.has(source)) {
					context.report({ node, messageId: "adminPackage" });
					return;
				}
				if (ADMIN_LOCALE_BARRELS.has(source)) {
					context.report({ node, messageId: "adminLocales" });
					return;
				}
			}

			if (!checkCoreInternal) return;

			if (source === "emdash") {
				context.report({ node, messageId: "coreSelfImport" });
				return;
			}
			if (
				CORE_API_BARREL_ALIASES.has(source) ||
				isRelativeCoreApiBarrel(context.filename, relPath, source)
			) {
				context.report({ node, messageId: "coreApiBarrel" });
			}
		}

		return {
			ImportDeclaration(node) {
				checkSpecifier(node, stringSource(node.source), isTypeOnlyImport(node));
			},
			ExportNamedDeclaration(node) {
				if (!node.source) return;
				checkSpecifier(node, stringSource(node.source), isTypeOnlyExport(node));
			},
			ExportAllDeclaration(node) {
				if (!node.source) return;
				checkSpecifier(node, stringSource(node.source), isTypeOnlyExport(node));
			},
			ImportExpression(node) {
				checkSpecifier(node, stringSource(node.source), false);
			},
			TSImportType(node) {
				checkSpecifier(node, stringSource(node.source), true);
			},
		};
	},
};
