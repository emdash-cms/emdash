/**
 * Lint rule that keeps role-level comparisons inside `packages/auth/src/rbac.ts`.
 * Part of the `emdash` oxlint plugin in `scripts/lint/emdash-plugin.mjs`.
 */

import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const RBAC_FILE = "packages/auth/src/rbac.ts";

/**
 * Files that compared role levels before the rule existed, with how many
 * comparisons each holds. Counts may only go down: the rule reports a file that
 * holds more than its count, and a file that holds fewer, so the count is
 * lowered as call sites move to permission checks.
 */
const EXISTING_ROLE_COMPARISONS = new Map([
	["packages/admin/src/components/AdminCommandPalette.tsx", 1],
	["packages/admin/src/components/ContentEditor.tsx", 1],
	["packages/admin/src/components/ContentSettingsPanel.tsx", 4],
	["packages/admin/src/components/CoreUpdateBanner.tsx", 1],
	["packages/admin/src/components/Dashboard.tsx", 5],
	["packages/admin/src/components/Header.tsx", 1],
	["packages/admin/src/components/MediaLibrary.tsx", 4],
	["packages/admin/src/components/MediaPickerModal.tsx", 3],
	["packages/admin/src/components/PluginManager.tsx", 1],
	["packages/admin/src/components/RegistryPluginDetail.tsx", 1],
	["packages/admin/src/components/RequireAdmin.tsx", 1],
	["packages/admin/src/components/Settings.tsx", 1],
	["packages/admin/src/components/Shell.tsx", 1],
	["packages/admin/src/components/Sidebar.tsx", 2],
	["packages/admin/src/components/WelcomeModal.tsx", 9],
	["packages/admin/src/components/media/useMediaAssetEditor.tsx", 2],
	["packages/admin/src/components/settings/GeneralSettings.tsx", 1],
	["packages/admin/src/components/settings/MediaUsageSettings.tsx", 1],
	["packages/admin/src/components/settings/TransferSettings.tsx", 1],
	["packages/admin/src/components/settings/useAllowedDomainsRolesConfig.ts", 1],
	["packages/admin/src/lib/content-editor-panels.tsx", 1],
	["packages/admin/src/lib/content-list-columns.tsx", 1],
	["packages/admin/src/lib/content-permissions.ts", 1],
	["packages/admin/src/lib/editor-sections.ts", 2],
	["packages/admin/src/router.tsx", 9],
	["packages/admin/src/routes/byline-schema.tsx", 2],
	["packages/admin/src/routes/bylines.tsx", 1],
	["packages/admin/src/routes/users.tsx", 1],
	["packages/auth/src/signup.ts", 1],
	["packages/core/src/astro/middleware/request-context.ts", 1],
	["packages/core/src/astro/routes/api/admin/allowed-domains/[domain].ts", 2],
	["packages/core/src/astro/routes/api/admin/allowed-domains/index.ts", 2],
	["packages/core/src/astro/routes/api/admin/api-tokens/[id].ts", 1],
	["packages/core/src/astro/routes/api/admin/api-tokens/index.ts", 2],
	["packages/core/src/astro/routes/api/admin/oauth-clients/[id].ts", 3],
	["packages/core/src/astro/routes/api/admin/oauth-clients/index.ts", 2],
	["packages/core/src/astro/routes/api/admin/users/[id]/disable.ts", 1],
	["packages/core/src/astro/routes/api/admin/users/[id]/enable.ts", 1],
	["packages/core/src/astro/routes/api/admin/users/[id]/index.ts", 3],
	["packages/core/src/astro/routes/api/admin/users/[id]/send-recovery.ts", 1],
	["packages/core/src/astro/routes/api/admin/users/index.ts", 1],
	["packages/core/src/astro/routes/api/auth/invite/index.ts", 1],
	["packages/core/src/editorial/mentions.ts", 1],
	["packages/core/src/mcp/server.ts", 55],
	["packages/plugins/forms/src/handlers/forms.ts", 1],
	["packages/plugins/forms/src/handlers/submissions.ts", 2],
]);

const COMPARISON_OPERATORS = new Set(["<", "<=", ">", ">=", "+", "-", "*", "/", "%"]);
const ROLE_NAME = /^role$|Role$|^role[A-Z]|RoleLevel|(^|_)ROLE(_|$)/;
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

function propertyName(node) {
	if (!node.computed && node.property.type === "Identifier") return node.property.name;
	if (node.computed && node.property.type === "Literal") return String(node.property.value);
	return undefined;
}

/**
 * Whether `node` reads a role level by name: `role`, `minRole`, `user.role`,
 * `ROLE_ADMIN`, `Role.EDITOR`, or a `Permissions[...]` lookup, including as
 * either side of `??`, `||` or `&&` and either branch of a conditional.
 */
function isRoleLevel(node) {
	const target = unwrap(node);
	if (!target) return false;
	if (target.type === "LogicalExpression") {
		return isRoleLevel(target.left) || isRoleLevel(target.right);
	}
	if (target.type === "ConditionalExpression") {
		return isRoleLevel(target.consequent) || isRoleLevel(target.alternate);
	}
	if (target.type === "Identifier") return ROLE_NAME.test(target.name);
	if (target.type === "MemberExpression") {
		const object = unwrap(target.object);
		if (
			object?.type === "Identifier" &&
			(object.name === "Role" || object.name === "Permissions")
		) {
			return true;
		}
		const name = propertyName(target);
		return name !== undefined && ROLE_NAME.test(name);
	}
	return false;
}

function isRequireRoleCall(node) {
	const callee = unwrap(node.callee);
	if (callee?.type === "Identifier") return callee.name === "requireRole";
	return callee?.type === "MemberExpression" && propertyName(callee) === "requireRole";
}

/**
 * Bans comparing or doing arithmetic on role levels, and calling `requireRole`,
 * outside `packages/auth/src/rbac.ts`. Authorization goes through permission
 * checks, so a role can later hold permissions that its level does not imply.
 *
 * The rule recognises a role level by name, so it does not see a level bound
 * to an unrelated name (`const level = user.role`). Review those by hand.
 */
export default {
	meta: {
		type: "problem",
		docs: {
			description:
				"Check permissions with hasPermission() or requirePerm() instead of comparing role levels",
		},
		messages: {
			comparison:
				"Don't compare role levels outside packages/auth/src/rbac.ts. Check a permission with hasPermission(), canActOnOwn() or requirePerm().",
			requireRole:
				"Don't call requireRole(). Check a permission with hasPermission(), canActOnOwn() or requirePerm().",
			stale:
				"This file now holds {{found}} role comparisons. Lower its count in scripts/lint/rules/no-role-comparison.mjs from {{allowed}} to {{found}}.",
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
		if (file === RBAC_FILE) return {};
		const existing = context.options[0]?.existing;
		const allowed = existing ? (existing[file] ?? 0) : (EXISTING_ROLE_COMPARISONS.get(file) ?? 0);
		const found = [];

		return {
			BinaryExpression(node) {
				if (!COMPARISON_OPERATORS.has(node.operator)) return;
				if (isRoleLevel(node.left) || isRoleLevel(node.right)) {
					found.push({ node, messageId: "comparison" });
				}
			},
			CallExpression(node) {
				if (isRequireRoleCall(node)) found.push({ node, messageId: "requireRole" });
			},
			"Program:exit"(node) {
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
