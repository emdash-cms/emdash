/**
 * EmDash's own lint rules, loaded by `.oxlintrc.json` as a JS plugin.
 *
 * `no-request-origin`: server code must not take the site's origin from the
 * incoming request. Use `getSiteOrigin()` from `packages/core/src/api/site-origin.ts`
 * for values that leave the request, and `getBrowserOrigin()` for request checks.
 * A site that legitimately needs the request's own origin disables the rule on
 * that line with the reason. `Astro.site` is flagged too: it skips EmDash's
 * `siteUrl` and `EMDASH_SITE_URL`.
 *
 * The rule follows names, not types, so it misses a request URL that reaches
 * code under another name: a URL passed through a call or stored on an object,
 * a parameter not named `url` or `requestUrl`, nested destructuring such as
 * `({ url: { origin } })`, and a header name held in a variable.
 */

const ORIGIN_PROPERTIES = new Set(["origin", "host", "hostname"]);
const HOST_HEADERS = new Set([
	"host",
	"x-forwarded-host",
	"x-forwarded-proto",
	"forwarded",
	"origin",
]);
const REQUEST_URL_PARAMS = new Set(["url", "requestUrl"]);

function isUrlTypeAnnotation(annotation) {
	const type = annotation?.typeAnnotation;
	return (
		type?.type === "TSTypeReference" &&
		type.typeName.type === "Identifier" &&
		type.typeName.name === "URL"
	);
}

function propertyName(node) {
	if (!node) return undefined;
	if (node.type === "Identifier") return node.name;
	if (node.type === "Literal" && typeof node.value === "string") return node.value;
	return undefined;
}

function memberProperty(node) {
	if (node?.type !== "MemberExpression") return undefined;
	return node.computed ? propertyName(node.property) : node.property.name;
}

/** `<x>.url`: the URL of an Astro or API context (`Astro.url`, `context.url`, `opts.url`). */
function isUrlMember(node) {
	return memberProperty(node) === "url";
}

/** `new URL(<x>.url)`: parsing the request (or page) URL. */
function isParsedRequestUrl(node) {
	return (
		node?.type === "NewExpression" &&
		node.callee.type === "Identifier" &&
		node.callee.name === "URL" &&
		node.arguments.length === 1 &&
		isUrlMember(node.arguments[0])
	);
}

/** A string literal argument, such as a header name. Identifiers are not followed. */
function stringLiteral(node) {
	if (node?.type === "Literal" && typeof node.value === "string") return node.value;
	if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked;
	}
	return undefined;
}

/** `headers`, or `<x>.headers`. */
function isHeaders(node) {
	const target = unwrap(node);
	return (
		(target?.type === "Identifier" && target.name === "headers") ||
		memberProperty(target) === "headers"
	);
}

function unwrap(node) {
	let current = node;
	while (current?.type === "ChainExpression" || current?.type === "TSNonNullExpression") {
		current = current.expression;
	}
	return current;
}

/** Whether an identifier is bound to the request URL in its scope. */
function isRequestUrlIdentifier(context, node) {
	if (node.type !== "Identifier") return false;
	const scope = context.sourceCode.getScope(node);
	let variable;
	for (let s = scope; s && !variable; s = s.upper) variable = s.set.get(node.name);
	if (!variable) return false;
	for (const def of variable.defs) {
		const defNode = def.node;
		if (def.type === "Parameter") {
			// `({ url }) => ...`: the `url` field of an Astro or API context.
			const parent = def.name.parent;
			if (parent?.type === "Property" && propertyName(parent.key) === "url") return true;
			// `(url: URL) => ...`: a helper handed the request URL.
			if (REQUEST_URL_PARAMS.has(def.name.name) && isUrlTypeAnnotation(def.name.typeAnnotation)) {
				return true;
			}
			continue;
		}
		if (def.type !== "Variable" || defNode.type !== "VariableDeclarator") continue;
		if (defNode.id.type === "ObjectPattern") {
			const parent = def.name.parent;
			if (parent?.type === "Property" && propertyName(parent.key) === "url") return true;
			continue;
		}
		const init = unwrap(defNode.init);
		if (isParsedRequestUrl(init) || isUrlMember(init)) return true;
	}
	return false;
}

function isRequestUrl(context, node) {
	const target = unwrap(node);
	return (
		isParsedRequestUrl(target) || isUrlMember(target) || isRequestUrlIdentifier(context, target)
	);
}

const noRequestOrigin = {
	meta: {
		type: "problem",
		docs: {
			description: "Disallow deriving the site's origin from the incoming request",
		},
		messages: {
			requestOrigin:
				"Do not take the site origin from the request URL. Use getSiteOrigin() for values that leave the request or getBrowserOrigin() for request checks (api/site-origin.ts).",
			hostHeader:
				"Do not read the {{header}} header for the site origin. Use getSiteOrigin() or getBrowserOrigin() (api/site-origin.ts).",
			astroSite:
				"Astro.site skips EmDash's siteUrl and EMDASH_SITE_URL. Use getSiteOrigin() (api/site-origin.ts).",
		},
		schema: [],
	},
	create(context) {
		return {
			MemberExpression(node) {
				const property = memberProperty(node);
				if (ORIGIN_PROPERTIES.has(property) && isRequestUrl(context, node.object)) {
					context.report({ node, messageId: "requestOrigin" });
					return;
				}
				// `req.headers.host`: Node's incoming headers object.
				if (typeof property === "string" && HOST_HEADERS.has(property) && isHeaders(node.object)) {
					context.report({ node, messageId: "hostHeader", data: { header: property } });
					return;
				}
				if (
					property === "site" &&
					node.object.type === "Identifier" &&
					node.object.name === "Astro"
				) {
					context.report({ node, messageId: "astroSite" });
				}
			},
			VariableDeclarator(node) {
				if (node.id.type !== "ObjectPattern" || !node.init) return;
				if (!isRequestUrl(context, node.init)) return;
				for (const property of node.id.properties) {
					if (property.type === "Property" && ORIGIN_PROPERTIES.has(propertyName(property.key))) {
						context.report({ node: property, messageId: "requestOrigin" });
					}
				}
			},
			CallExpression(node) {
				const callee = unwrap(node.callee);
				if (memberProperty(callee) !== "get" || !isHeaders(callee.object)) return;
				const header = stringLiteral(node.arguments[0]);
				if (header === undefined || !HOST_HEADERS.has(header.toLowerCase())) return;
				context.report({ node, messageId: "hostHeader", data: { header } });
			},
		};
	},
};

export default {
	meta: { name: "emdash" },
	rules: { "no-request-origin": noRequestOrigin },
};
