/**
 * Stable cache tags for EmDash chrome (settings, menus, taxonomies, widget areas).
 *
 * These tags are used by both the public read helpers (cacheHint) and the
 * admin write routes (cache.invalidate), closing the Workers edge cache loop.
 */

const PREFIX = "emdash";

export function siteSettingsTag(): string {
	return `${PREFIX}:settings`;
}

export function menuTag(name: string): string {
	return `${PREFIX}:menu:${name}`;
}

export function taxonomyTag(name: string): string {
	return `${PREFIX}:taxonomy:${name}`;
}

export function widgetAreaTag(name: string): string {
	return `${PREFIX}:widget-area:${name}`;
}

/** The published header or footer of one locale, rendered around every public page. */
export function layoutTag(kind: "header" | "footer", locale: string): string {
	return `${PREFIX}:layout:${kind}:${locale}`;
}
