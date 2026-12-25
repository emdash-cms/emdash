/**
 * `emdash/admin-internal-fetch`: admin code imports `apiFetch` from `lib/api/client`, where it
 * accepts only an `ApiPath`, rather than the package's public `apiFetch`, and never
 * interpolates the string `API_BASE` into an encoder template (it would be encoded as one
 * segment); `API_BASE_PATH` is the `ApiPath` form.
 */
import { ENCODER_TAGS } from "../lib/api-path.mjs";

const CLIENT_MODULE = /\/client(?:\.js)?$/;

export default {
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
