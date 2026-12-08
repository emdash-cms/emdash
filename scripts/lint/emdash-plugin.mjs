import noDirectRequestBody from "./rules/no-direct-request-body.mjs";
import noRequestOrigin from "./rules/no-request-origin.mjs";
import noRoleComparison from "./rules/no-role-comparison.mjs";
/**
 * Repository-local oxlint rules.
 *
 * `emdash/no-raw-url-path`: in a URL built from a template literal or string concatenation, a
 * value placed directly after a `/` must come from `apiPath`, `upstreamPath`, `pathSegments`,
 * `upstreamSegments` or `withQuery`, which encode it as exactly one path segment. With the
 * `allowEncodeURIComponent` option, an `encodeURIComponent(...)` call is accepted too, for
 * packages that cannot import the encoder. A template literal counts as a URL when it starts
 * with an HTTP scheme, when it starts with a value named like a URL base (`baseUrl`,
 * `apiBase`, `origin`, `endpoint`...) followed by `/`, or when it is the first argument of
 * `fetch`, `new URL`, `new Request` or one of the repository's fetch wrappers. A concatenation
 * counts when its left side is a string literal that starts with `/` or an HTTP scheme and
 * ends with `/`. The authority after `://` is not a path segment and is not checked.
 *
 * It does not catch a URL assembled in a variable and fetched later, a base named unlike a
 * URL, `Array.join` or `String.replace` building a path, a value encoded by some other
 * function, or a plain string passed where an `ApiPath` is expected through a cast to
 * `unknown`.
 *
 * `emdash/no-api-path-cast`: an `ApiPath` must be built by the encoder, never cast into being
 * with `as ApiPath`.
 *
 * `emdash/admin-internal-fetch`: admin code imports `apiFetch` from `lib/api/client`, where it
 * accepts only an `ApiPath`, rather than the package's public `apiFetch`, and never
 * interpolates the string `API_BASE` into an encoder template (it would be encoded as one
 * segment); `API_BASE_PATH` is the `ApiPath` form.
 */

const SCHEME = /^https?:\/\//i;
const PATH_START = /^(?:https?:\/\/|\/)/i;
const URL_BASE_NAME = /(?:url|base|origin|endpoint|host|api)$/i;
const URL_CONSTRUCTORS = new Set(["URL", "Request"]);
const FETCH_FUNCTIONS = new Set([
	"fetch",
	"apiFetch",
	"publicApiFetch",
	"ssrfSafeFetch",
	"fetchWithinOrigin",
	"fetchJson",
]);
const ENCODER_TAGS = new Set(["apiPath", "upstreamPath"]);
const ENCODER_CALLS = new Set(["pathSegments", "upstreamSegments", "withQuery"]);
const CLIENT_MODULE = /\/client(?:\.js)?$/;

function calleeName(callee) {
	if (callee.type === "Identifier") return callee.name;
	if (callee.type === "MemberExpression" && !callee.computed) return callee.property.name;
	return undefined;
}

function isUrlArgument(node) {
	const parent = node.parent;
	if (!parent || parent.arguments?.[0] !== node) return false;
	const name = calleeName(parent.callee);
	if (parent.type === "CallExpression") return FETCH_FUNCTIONS.has(name);
	if (parent.type === "NewExpression") return URL_CONSTRUCTORS.has(name);
	return false;
}

function baseName(expression) {
	if (expression.type === "Identifier") return expression.name;
	if (expression.type === "MemberExpression" && !expression.computed) {
		return expression.property.name;
	}
	if (expression.type === "CallExpression") return calleeName(expression.callee);
	return undefined;
}

function startsWithUrlBase(node) {
	if (node.quasis[0]?.value.raw !== "" || node.expressions.length < 2) return false;
	if (!(node.quasis[1]?.value.raw ?? "").startsWith("/")) return false;
	const name = baseName(node.expressions[0]);
	return name !== undefined && URL_BASE_NAME.test(name);
}

function isEncoded(expression, allowEncodeURIComponent) {
	if (expression.type === "TaggedTemplateExpression") {
		return expression.tag.type === "Identifier" && ENCODER_TAGS.has(expression.tag.name);
	}
	if (expression.type === "CallExpression") {
		const name = calleeName(expression.callee);
		if (ENCODER_CALLS.has(name)) return true;
		if (allowEncodeURIComponent && name === "encodeURIComponent") return true;
		if (name === "String" && expression.arguments.length === 1) {
			return isEncoded(expression.arguments[0], allowEncodeURIComponent);
		}
	}
	return false;
}

function isNumericLiteral(expression) {
	return expression.type === "Literal" && typeof expression.value === "number";
}

const noRawUrlPath = {
	meta: {
		type: "problem",
		docs: {
			description: "Require the path encoder for values placed into URL paths",
		},
		messages: {
			raw: "Build this URL path with apiPath, or upstreamPath for another service, so the value is encoded as one path segment.",
		},
		schema: [
			{
				type: "object",
				properties: { allowEncodeURIComponent: { type: "boolean" } },
				additionalProperties: false,
			},
		],
	},
	create(context) {
		const allowEncodeURIComponent = context.options?.[0]?.allowEncodeURIComponent === true;
		const check = (expression) => {
			if (isEncoded(expression, allowEncodeURIComponent) || isNumericLiteral(expression)) return;
			context.report({ node: expression, messageId: "raw" });
		};
		return {
			TemplateLiteral(node) {
				if (node.parent?.type === "TaggedTemplateExpression") return;
				const first = node.quasis[0]?.value.raw ?? "";
				if (!SCHEME.test(first) && !isUrlArgument(node) && !startsWithUrlBase(node)) return;
				node.expressions.forEach((expression, index) => {
					const before = node.quasis[index]?.value.raw ?? "";
					if (!before.endsWith("/") || before.endsWith("://")) return;
					check(expression);
				});
			},
			BinaryExpression(node) {
				if (node.operator !== "+") return;
				const left = node.left;
				if (left.type !== "Literal" || typeof left.value !== "string") return;
				if (left.value.length < 2 || !PATH_START.test(left.value) || !left.value.endsWith("/"))
					return;
				if (left.value.endsWith("://")) return;
				check(node.right);
			},
		};
	},
};

const noApiPathCast = {
	meta: {
		type: "problem",
		docs: { description: "Disallow casting a value to ApiPath" },
		messages: {
			cast: "Build an ApiPath with apiPath, upstreamPath, pathSegments or withQuery instead of casting.",
		},
		schema: [],
	},
	create(context) {
		const check = (node) => {
			const type = node.typeAnnotation;
			if (type?.type !== "TSTypeReference") return;
			const name = type.typeName?.type === "Identifier" ? type.typeName.name : undefined;
			if (name === "ApiPath") context.report({ node, messageId: "cast" });
		};
		return { TSAsExpression: check, TSTypeAssertion: check, TSSatisfiesExpression: check };
	},
};

const adminInternalFetch = {
	meta: {
		type: "problem",
		docs: { description: "Require the admin's internal apiFetch and API_BASE_PATH" },
		messages: {
			publicFetch:
				"Import apiFetch from lib/api/client, which accepts only an ApiPath, not the package's public apiFetch.",
			stringBase:
				"API_BASE is a string and would be encoded as one segment; interpolate API_BASE_PATH.",
		},
		schema: [],
	},
	create(context) {
		return {
			ImportDeclaration(node) {
				const source = String(node.source.value);
				for (const specifier of node.specifiers) {
					if (specifier.type !== "ImportSpecifier") continue;
					const imported = specifier.imported.name ?? specifier.imported.value;
					if (
						imported === "publicApiFetch" ||
						(imported === "apiFetch" && !CLIENT_MODULE.test(source))
					) {
						context.report({ node: specifier, messageId: "publicFetch" });
					}
				}
			},
			TaggedTemplateExpression(node) {
				if (node.tag.type !== "Identifier" || !ENCODER_TAGS.has(node.tag.name)) return;
				for (const expression of node.quasi.expressions) {
					if (expression.type === "Identifier" && expression.name === "API_BASE") {
						context.report({ node: expression, messageId: "stringBase" });
					}
				}
			},
		};
	},
};

export default {
	meta: { name: "emdash" },
	rules: {
		"no-direct-request-body": noDirectRequestBody,
		"no-request-origin": noRequestOrigin,
		"no-role-comparison": noRoleComparison,
		"no-raw-url-path": noRawUrlPath,
		"no-api-path-cast": noApiPathCast,
		"admin-internal-fetch": adminInternalFetch,
	},
};
