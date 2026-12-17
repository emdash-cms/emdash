/**
 * `emdash/no-api-path-cast`: an `ApiPath` must be built by the encoder, never cast into being
 * with `as ApiPath`, an angle-bracket assertion or `satisfies ApiPath`.
 */
export default {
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
