/**
 * EmDash's own lint rules, loaded by oxlint as a JS plugin (`.oxlintrc.json`).
 */

import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const BODY_READ_METHODS = new Set(["json", "text", "formData", "arrayBuffer", "blob", "bytes"]);
const REQUEST_NAME = /^(req|request)$|Request$/;

/**
 * Files that may read `request.body` directly, each with the reason. Everything
 * else reads a request body through `packages/core/src/api/request-body.ts`.
 */
const DIRECT_BODY_READ_ALLOWED = new Map([
	["packages/core/src/api/request-body.ts", "the bounded request body reader itself"],
	[
		"packages/core/src/astro/routes/api/media/[id]/upload.ts",
		"streams the upload straight to storage, counting bytes against the pending item's declared size",
	],
	[
		"packages/core/src/astro/routes/api/admin/transfer/imports/[id]/files/[...path].ts",
		"streams a package file straight to storage; the handler counts bytes against the size the manifest declares",
	],
	[
		"packages/workerd/src/sandbox/bridge-handler.ts",
		"reads bridge calls from a sandboxed plugin's own isolate, not a client request; not yet bounded",
	],
]);

/** Whether `node` names an incoming request: `request`, `req`, `fooRequest`, `x.request` or `x.req`. */
function isRequestExpression(node) {
	if (node.type === "Identifier") return REQUEST_NAME.test(node.name);
	if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
		return node.property.name === "request" || node.property.name === "req";
	}
	return false;
}

function propertyName(node) {
	if (!node.computed && node.property.type === "Identifier") return node.property.name;
	if (node.computed && node.property.type === "Literal") return String(node.property.value);
	return undefined;
}

const noDirectRequestBody = {
	meta: {
		type: "problem",
		docs: {
			description:
				"Read incoming request bodies through the bounded reader in packages/core/src/api/request-body.ts",
		},
		messages: {
			method:
				"Don't call `{{name}}()` on a request. Use parseBody(), readRequestJson(), readRequestText(), readRequestFormData() or readRequestBytes() so the body is read within a size budget.",
			body: "Don't read `request.body` directly. Use the bounded reader in packages/core/src/api/request-body.ts, or add a streaming route to the allow-list in scripts/lint/oxlint-plugin.mjs with its reason.",
		},
		schema: [],
	},
	create(context) {
		const file = relative(REPO_ROOT, context.filename).replaceAll("\\", "/");
		if (DIRECT_BODY_READ_ALLOWED.has(file)) return {};
		return {
			MemberExpression(node) {
				if (!isRequestExpression(node.object)) return;
				const name = propertyName(node);
				if (name === "body") {
					context.report({ node, messageId: "body" });
					return;
				}
				if (
					name !== undefined &&
					BODY_READ_METHODS.has(name) &&
					node.parent?.type === "CallExpression" &&
					node.parent.callee === node
				) {
					context.report({ node, messageId: "method", data: { name } });
				}
			},
		};
	},
};

export default {
	meta: { name: "emdash" },
	rules: {
		"no-direct-request-body": noDirectRequestBody,
	},
};
