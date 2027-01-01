/**
 * Stable cache tags for EmDash chrome (settings, menus, taxonomies, widget areas).
 *
 * These tags are used by both the public read helpers (cacheHint) and the
 * admin write routes (cache.invalidate), closing the Workers edge cache loop.
 */

import type { BylineSummary } from "../database/repositories/types.js";
import { resolveConfiguredLocale } from "../i18n/config.js";

const PREFIX = "emdash";

export function bylineUserTag(userId: string, locale: string): string {
	return `${PREFIX}:byline-user:${resolveConfiguredLocale(locale)}:${encodeURIComponent(userId)}`;
}

export function bylineGroupTag(group: string): string {
	return `${PREFIX}:byline-group:${group}`;
}

export function bylineSaveTags(byline: BylineSummary): string[] {
	const tags = [bylineTag(byline.id), bylineGroupTag(byline.translationGroup ?? byline.id)];
	if (byline.userId) tags.push(bylineUserTag(byline.userId, byline.locale));
	return tags;
}

export function bylineTag(id: string): string {
	return `${PREFIX}:byline:${id}`;
}

export function translationGroupTag(collection: string, group: string): string {
	return `${PREFIX}:translations:${collection}:${group}`;
}

export function collectionSchemaTag(slug: string): string {
	return `${PREFIX}:schema:${slug}`;
}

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
