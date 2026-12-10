/**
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
 */
import { calleeName, ENCODER_CALLS, ENCODER_TAGS } from "../lib/api-path.mjs";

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

export default {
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
