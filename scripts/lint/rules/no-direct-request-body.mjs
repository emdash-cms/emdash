import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const BODY_READ_METHODS = new Set(["json", "text", "formData", "arrayBuffer", "blob", "bytes"]);
const REQUEST_NAMES = new Set(["req", "request"]);
const TS_WRAPPERS = new Set([
	"TSAsExpression",
	"TSNonNullExpression",
	"TSSatisfiesExpression",
	"TSTypeAssertion",
	"ParenthesizedExpression",
	"ChainExpression",
]);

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
		"bridge calls from a sandboxed plugin; the production backing service checks the plugin's token and caps the body before calling it, and only the dev runner's in-process path reads it uncapped",
	],
	[
		"packages/core/src/egress/host-fetch.ts",
		"builds outgoing requests; the bodies it reads are ones the server is sending",
	],
	[
		"packages/core/src/egress/node-transport.ts",
		"builds outgoing requests; the bodies it reads are ones the server is sending",
	],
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
 * Whether `node` names an incoming request: `request` or `req`, `x.request`,
 * `x.req`, a request's `.raw` (as in Hono's `c.req.raw`) or `.clone()`, through
 * any TypeScript cast or non-null assertion.
 */
function isRequestExpression(node) {
	const target = unwrap(node);
	if (!target) return false;
	if (target.type === "Identifier") return REQUEST_NAMES.has(target.name);
	if (target.type === "MemberExpression") {
		const name = propertyName(target);
		if (name !== undefined && REQUEST_NAMES.has(name)) return true;
		return name === "raw" && isRequestExpression(target.object);
	}
	if (target.type === "CallExpression") {
		const callee = unwrap(target.callee);
		return (
			callee?.type === "MemberExpression" &&
			propertyName(callee) === "clone" &&
			isRequestExpression(callee.object)
		);
	}
	return false;
}

function isBodyKey(name) {
	return name === "body" || BODY_READ_METHODS.has(name);
}

/**
 * Bans reading an incoming request's body outside the bounded reader.
 *
 * The rule recognises a request by name, so it does not see a request bound to
 * another name (`const r = request`), a request handed to a library that reads
 * the body itself, or a Node `IncomingMessage` read with `for await`. Review
 * those by hand.
 */
export default {
	meta: {
		type: "problem",
		docs: {
			description:
				"Read incoming request bodies through the bounded reader in packages/core/src/api/request-body.ts",
		},
		messages: {
			method:
				"Don't call `{{name}}()` on a request. Use parseBody(), readRequestJson(), readRequestText(), readRequestFormData() or readRequestBytes() so the body is read within a size budget.",
			body: "Don't read `request.body` directly. Use the bounded reader in packages/core/src/api/request-body.ts, or add a streaming route to the allow-list in scripts/lint/rules/no-direct-request-body.mjs with its reason.",
		},
		schema: [],
	},
	create(context) {
		const file = relative(REPO_ROOT, context.filename).replaceAll("\\", "/");
		if (DIRECT_BODY_READ_ALLOWED.has(file)) return {};

		function report(node, name) {
			if (name === "body") context.report({ node, messageId: "body" });
			else context.report({ node, messageId: "method", data: { name } });
		}

		return {
			MemberExpression(node) {
				if (!isRequestExpression(node.object)) return;
				const name = propertyName(node);
				if (name === "body") {
					report(node, name);
					return;
				}
				const call = node.parent?.type === "ChainExpression" ? node.parent.parent : node.parent;
				const callee = node.parent?.type === "ChainExpression" ? node.parent : node;
				if (
					name !== undefined &&
					BODY_READ_METHODS.has(name) &&
					call?.type === "CallExpression" &&
					call.callee === callee
				) {
					report(node, name);
				}
			},
			VariableDeclarator(node) {
				if (node.id.type !== "ObjectPattern" || !isRequestExpression(node.init)) return;
				for (const property of node.id.properties) {
					if (property.type !== "Property" || property.computed) continue;
					const name = property.key.type === "Identifier" ? property.key.name : undefined;
					if (name !== undefined && isBodyKey(name)) report(property, name);
				}
			},
		};
	},
};
