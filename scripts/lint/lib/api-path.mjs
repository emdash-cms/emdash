export const ENCODER_TAGS = new Set(["apiPath", "upstreamPath"]);
export const ENCODER_CALLS = new Set(["pathSegments", "upstreamSegments", "withQuery"]);

export function calleeName(callee) {
	if (callee.type === "Identifier") return callee.name;
	if (callee.type === "MemberExpression" && !callee.computed) return callee.property.name;
	return undefined;
}
