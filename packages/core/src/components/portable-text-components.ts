import type { PortableTextProps } from "astro-portabletext/types";

type Components = PortableTextProps["components"];
const NESTED_COMPONENTS = Symbol.for("emdash.portableText.components");
const CONTAINER_TYPES = new Set(["blockquoteGroup", "table", "columns", "cover"]);

/** Attach render-local components only after cloning and building the list tree. */
export function attachNestedComponents(value: unknown[], components: Components): void {
	for (const node of value) {
		if (!node || typeof node !== "object") continue;
		if ("_type" in node && CONTAINER_TYPES.has(String(node._type))) {
			Object.defineProperty(node, NESTED_COMPONENTS, { value: components });
		}
		// List containers can appear in block children in HTML nesting mode.
		if ("children" in node && Array.isArray(node.children)) {
			attachNestedComponents(node.children, components);
		}
	}
}

export function getNestedComponents(node: unknown): Components {
	return node && typeof node === "object"
		? Object.getOwnPropertyDescriptor(node, NESTED_COMPONENTS)?.value
		: undefined;
}
