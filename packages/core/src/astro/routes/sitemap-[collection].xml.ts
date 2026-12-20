/**
 * Per-collection sitemap endpoint
 *
 * GET /sitemap-{collection}.xml - First page of a single collection's sitemap.
 * GET /sitemap-{collection}-{n}.xml - Page n (2 and up) of that sitemap.
 *
 * Uses the collection's url_pattern to build URLs. Falls back to
 * /{collection}/{slug} when no pattern is configured.
 *
 * i18n behaviour: when Astro i18n is enabled, the locale prefix is
 * applied via Astro's own `getRelativeLocaleUrl` (which honours
 * `prefixDefaultLocale`, custom `path` mappings, and other `routing`
 * config). Each translation row is emitted as its own `<url>` with
 * `<xhtml:link rel="alternate" hreflang="...">` entries pointing to
 * its siblings (grouped by `translation_group`). The default-locale
 * variant is also linked as `hreflang="x-default"`.
 */

import type { APIRoute } from "astro";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

import { handleSitemapData } from "#api/handlers/seo.js";
import { getPublicSiteUrl } from "#api/public-url.js";
import { getSiteSettingsWithDb } from "#settings/index.js";

import { getI18nConfig, isI18nEnabled } from "../../i18n/config.js";
import { parseCollectionSitemapName } from "../../seo/sitemap-name.js";

export const prerender = false;

const AMP_RE = /&/g;
const LT_RE = /</g;
const GT_RE = />/g;
const QUOT_RE = /"/g;
const APOS_RE = /'/g;

export const GET: APIRoute = async ({ params, locals, url }) => {
	const { emdash } = locals;

	// The middleware skips runtime setup for names no collection can have, so
	// this check must run before the configuration check below.
	const parsed = params.collection ? parseCollectionSitemapName(params.collection) : null;
	if (!parsed) {
		return new Response("<!-- Sitemap not found -->", {
			status: 404,
			headers: { "Content-Type": "application/xml" },
		});
	}
	const { collection: collectionSlug, page } = parsed;

	if (!emdash?.db) {
		return new Response("<!-- EmDash not configured -->", {
			status: 500,
			headers: { "Content-Type": "application/xml" },
		});
	}

	try {
		const settings = await getSiteSettingsWithDb(emdash.db);
		const siteUrl = getPublicSiteUrl(url, emdash.config, settings.url, "");
		const result = await handleSitemapData(emdash.db, collectionSlug, {
			page,
			urls: {
				siteUrl,
				basePath: import.meta.env.BASE_URL,
				trailingSlash: virtualConfig?.trailingSlash,
			},
		});

		if (!result.success || !result.data) {
			return new Response("<!-- Failed to generate sitemap -->", {
				status: 500,
				headers: { "Content-Type": "application/xml" },
			});
		}

		const col = result.data.collections[0];
		if (!col) {
			return new Response("<!-- Collection not found or empty -->", {
				status: 404,
				headers: { "Content-Type": "application/xml" },
			});
		}

		const i18nEnabled = isI18nEnabled();
		const i18nConfig = getI18nConfig();

		// Group entries by `translation_group` so each <url> can advertise
		// its sibling translations via xhtml:link. Rows without a group
		// (legacy/single-locale data) are emitted individually.
		type Entry = (typeof col.entries)[number];
		const groups = new Map<string, Entry[]>();
		const ungrouped: Entry[] = [];
		for (const entry of col.entries) {
			if (i18nEnabled && entry.translationGroup) {
				const list = groups.get(entry.translationGroup);
				if (list) list.push(entry);
				else groups.set(entry.translationGroup, [entry]);
			} else {
				ungrouped.push(entry);
			}
		}
		// Translations listed on other pages still count as alternates here.
		const alternatesByGroup = new Map<string, Entry[]>();
		const all = [...col.entries, ...col.translations].toSorted((a, b) =>
			a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		);
		for (const entry of all) {
			if (!i18nEnabled || !entry.translationGroup) continue;
			const list = alternatesByGroup.get(entry.translationGroup);
			if (list) list.push(entry);
			else alternatesByGroup.set(entry.translationGroup, [entry]);
		}

		const useXhtml = i18nEnabled;
		const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
		lines.push(
			useXhtml
				? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
				: '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
		);

		const writeUrl = (entry: Entry, siblings: Entry[] | null) => {
			const loc = entry.url;
			if (!loc) return;

			lines.push("  <url>");
			lines.push(`    <loc>${escapeXml(loc)}</loc>`);
			lines.push(`    <lastmod>${escapeXml(entry.updatedAt)}</lastmod>`);

			// Google image sitemap extension: advertise the entry's SEO
			// image (the same "preferred image" used for og:image) so it
			// can be discovered and indexed for Google Images.
			if (entry.image) {
				lines.push("    <image:image>");
				lines.push(`      <image:loc>${escapeXml(entry.image)}</image:loc>`);
				lines.push("    </image:image>");
			}

			const alternateEntries = siblings ?? (useXhtml ? [entry] : null);
			if (useXhtml && alternateEntries) {
				// Emit one xhtml:link per sibling (including self -- Google
				// recommends including the page's own hreflang annotation).
				// Siblings with unroutable locales are skipped here too.
				for (const sib of alternateEntries) {
					const sibLoc = sib.url;
					if (!sibLoc) continue;
					lines.push(
						`    <xhtml:link rel="alternate" hreflang="${escapeXml(sib.locale)}" href="${escapeXml(sibLoc)}" />`,
					);
				}

				// x-default: prefer the default-locale sibling, otherwise
				// the first routable sibling sorted by locale (same fallback as HTML hreflang).
				const defaultSibling =
					i18nConfig && alternateEntries.find((s) => s.locale === i18nConfig.defaultLocale);
				const xDefaultLoc =
					defaultSibling?.url ??
					alternateEntries.toSorted((a, b) => a.locale.localeCompare(b.locale))[0]?.url;
				if (xDefaultLoc) {
					lines.push(
						`    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(xDefaultLoc)}" />`,
					);
				}
			}

			lines.push("  </url>");
		};

		for (const [group, siblings] of groups) {
			const alternates = alternatesByGroup.get(group) ?? siblings;
			for (const entry of siblings) {
				writeUrl(entry, alternates);
			}
		}
		for (const entry of ungrouped) {
			writeUrl(entry, null);
		}

		lines.push("</urlset>");

		return new Response(lines.join("\n"), {
			status: 200,
			headers: {
				"Content-Type": "application/xml; charset=utf-8",
				"Cache-Control": "public, max-age=3600",
			},
		});
	} catch {
		return new Response("<!-- Internal error generating sitemap -->", {
			status: 500,
			headers: { "Content-Type": "application/xml" },
		});
	}
};

/** Escape special XML characters in a string */
function escapeXml(str: string): string {
	return str
		.replace(AMP_RE, "&amp;")
		.replace(LT_RE, "&lt;")
		.replace(GT_RE, "&gt;")
		.replace(QUOT_RE, "&quot;")
		.replace(APOS_RE, "&apos;");
}
