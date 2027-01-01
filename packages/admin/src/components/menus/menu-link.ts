import type { MenuItem, UpdateMenuItemInput } from "../../lib/api";
import { isHeadingUrl } from "./menu-item-target.js";

/** The entry, listing page or term a menu item points at. */
export interface LinkTarget {
	type: string;
	referenceCollection: string | null;
	referenceId: string | null;
	/** The label a new item takes when none was typed. */
	title: string;
	/** The path the site links it to, when known. */
	detail?: string;
}

/** What a menu item links to: a typed URL, or something on the site that keeps its own URL. */
export type MenuLink = { kind: "url"; url: string } | { kind: "target"; target: LinkTarget };

export function contentItemType(collection: string) {
	return collection === "pages" ? "page" : collection === "posts" ? "post" : "collection";
}

export function linkFromItem(item: MenuItem): MenuLink {
	if (item.type === "custom") {
		return { kind: "url", url: isHeadingUrl(item.customUrl) ? "" : (item.customUrl ?? "") };
	}
	return {
		kind: "target",
		target: {
			type: item.type,
			referenceCollection: item.referenceCollection,
			referenceId: item.referenceId,
			title: item.label,
		},
	};
}

export function sameLink(a: MenuLink, b: MenuLink): boolean {
	if (a.kind === "url" || b.kind === "url") {
		return a.kind === "url" && b.kind === "url" && a.url.trim() === b.url.trim();
	}
	return (
		a.target.type === b.target.type &&
		a.target.referenceCollection === b.target.referenceCollection &&
		a.target.referenceId === b.target.referenceId
	);
}

/** The update that makes an item link to `link`, clearing whatever it linked to before. */
export function linkUpdate(link: MenuLink): UpdateMenuItemInput {
	if (link.kind === "url") {
		return {
			type: "custom",
			referenceCollection: null,
			referenceId: null,
			customUrl: link.url.trim(),
		};
	}
	return {
		type: link.target.type,
		referenceCollection: link.target.referenceCollection,
		referenceId: link.target.referenceId,
		customUrl: null,
	};
}

/** The fields a target lends to a raw menu item, so it resolves like a saved one. */
export function targetFields(target: LinkTarget) {
	return {
		type: target.type,
		referenceCollection: target.referenceCollection,
		referenceId: target.referenceId,
		customUrl: null,
		target: null,
	};
}

const TRAILING_SLASHES = /\/+$/;
const QUERY_OR_FRAGMENT = /[?#]/;
const PATTERN_TOKEN = /\{(\w+)\}/g;
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/**
 * The site path a typed URL points at, or null when it points at another site
 * or carries a query or fragment, which the editor may have typed on purpose.
 */
export function sitePath(url: string, origin: string): string | null {
	let path = url.trim();
	if (path === origin || path.startsWith(`${origin}/`)) path = path.slice(origin.length) || "/";
	if (!path.startsWith("/") || path.startsWith("//") || QUERY_OR_FRAGMENT.test(path)) return null;
	return path.length > 1 ? path.replace(TRAILING_SLASHES, "") || "/" : path;
}

/**
 * A path with each segment percent-decoded, so `/posts/%C3%BCber` pasted from
 * the browser compares equal to `/posts/über`. A decoded slash is encoded
 * again, so an encoded slash never stands in for a segment break.
 */
export function decodePath(path: string): string {
	return path
		.split("/")
		.map((segment) => {
			try {
				return decodeURIComponent(segment).replaceAll("/", "%2F");
			} catch {
				return segment;
			}
		})
		.join("/");
}

/**
 * Reads the slug or id back out of a path built from a collection's URL
 * pattern, or `/{collection}/{slug}` when it has none. Date tokens match any
 * segment, since the entry they came from isn't known yet.
 */
export function matchPattern(
	path: string,
	collection: string,
	urlPattern: string | undefined,
): { slug?: string; id?: string } | null {
	const pattern = (urlPattern || `/${collection}/{slug}`).replace(TRAILING_SLASHES, "") || "/";
	let source = "";
	let last = 0;
	for (const token of pattern.matchAll(PATTERN_TOKEN)) {
		source += pattern.slice(last, token.index).replace(REGEXP_SPECIAL, "\\$&");
		source += token[1] === "slug" ? "(?<slug>[^/]+)" : token[1] === "id" ? "(?<id>[^/]+)" : "[^/]+";
		last = token.index + token[0].length;
	}
	source += pattern.slice(last).replace(REGEXP_SPECIAL, "\\$&");
	const groups = new RegExp(`^${source}$`).exec(path)?.groups;
	if (!groups || (!groups.slug && !groups.id)) return null;
	try {
		return {
			slug: groups.slug && decodeURIComponent(groups.slug),
			id: groups.id && decodeURIComponent(groups.id),
		};
	} catch {
		return null;
	}
}
