/**
 * EmDash Visual Builder Chrome Middleware
 *
 * Wraps every public HTML page in the published header and footer, and serves
 * visual builder pages for paths no Astro route answers.
 *
 * - The header goes right after the page's opening `<body>` tag and the footer
 *   right before its closing `</body>`. A site route keeps its own layout,
 *   `<head>` and `<main>`.
 * - An empty or unpublished header or footer adds nothing, not an empty element.
 * - Only published documents are public. A draft page shows only to a signed-in
 *   user who can edit it, on a response that is never cached.
 * - A path an Astro route already answers is never replaced. The fallback runs
 *   only on a 404.
 *
 * Skips `/_emdash`, prerendered, and non-HTML responses, and any fragment that
 * is not a whole HTML document.
 */

import { canActOnOwn } from "@emdash-cms/auth";
import { parseLayout, type LayoutDocument } from "@emdash-cms/visual-builder/document";
import {
	renderLayout,
	type ResolvedMedia,
	type ResolveMedia,
} from "@emdash-cms/visual-builder/render";
import type { APIContext } from "astro";
import { defineMiddleware } from "astro:middleware";
import type { Kysely } from "kysely";

import { stripBasePath } from "#api/public-url.js";

import { layoutTag } from "../../cache/chrome-tags.js";
import { ContentRepository } from "../../database/repositories/content.js";
import { RevisionRepository } from "../../database/repositories/revision.js";
import type { ContentItem } from "../../database/repositories/types.js";
import type { Database } from "../../database/types.js";
import { getI18nConfig } from "../../i18n/config.js";
import { localePathPrefix } from "../../i18n/resolve.js";
import { SchemaRegistry } from "../../schema/registry.js";
import {
	createLayoutStore,
	PAGE_LAYOUT_FIELD,
	type LayoutStore,
} from "../../visual-builder/store.js";
import { markDraftAccess } from "./response-headers.js";

const HEADER_MARKER = "<!--emdash-vb-header-->";
const FOOTER_MARKER = "<!--emdash-vb-footer-->";

/** The query parameter a signed-in editor adds to see a page's draft. */
export const BUILDER_PREVIEW_PARAM = "_builder_preview";

/** The rendered site-wide header and footer. An empty string means none. */
export interface SiteChrome {
	header: string;
	footer: string;
}

const ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

function escapeHtml(value: string): string {
	return value.replaceAll(/[&<>"']/g, (char) => ESCAPES[char]!);
}

/**
 * Resolve an image block's media from the reference the document stores. This
 * keeps the public path free of media queries; a deleted file is not detected.
 */
function mediaResolver(...documents: Array<LayoutDocument | null>): ResolveMedia {
	const media = new Map<string, ResolvedMedia>();
	for (const document of documents) {
		for (const section of document?.sections ?? []) {
			for (const column of section.columns) {
				for (const block of column.blocks) {
					if (block.type === "image") {
						media.set(block.image.id, { src: block.image.src, alt: block.image.alt });
					}
				}
			}
		}
	}
	return (id) => media.get(id) ?? null;
}

/** A document with no sections renders no element at all. */
function renderSiteBlock(
	document: LayoutDocument | null,
	chrome: "header" | "footer",
	marker: string,
): string {
	if (!document || document.sections.length === 0) return "";
	return marker + renderLayout(document, chrome, mediaResolver(document));
}

/**
 * Read the published header and footer of `locale`. Two reads, none for
 * anything a document does not hold.
 */
export async function loadSiteChrome(
	store: Pick<LayoutStore, "readPublished">,
	locale: string,
): Promise<SiteChrome> {
	const [header, footer] = await Promise.all([
		store.readPublished({ kind: "header" }, locale),
		store.readPublished({ kind: "footer" }, locale),
	]);
	return {
		header: renderSiteBlock(header, "header", HEADER_MARKER),
		footer: renderSiteBlock(footer, "footer", FOOTER_MARKER),
	};
}

/** Header, then `bodyHtml`, then footer. A missing header or footer adds nothing. */
export function renderChrome(chrome: SiteChrome, bodyHtml: string): string {
	return chrome.header + bodyHtml + chrome.footer;
}

const DOCUMENT_START_RE = /^\s*<(?:!doctype|html)\b/i;
// An opening `<body>` tag whose quoted attribute values may hold a `>`.
const BODY_OPEN_RE = /<body\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;

/**
 * Put the header after `<body>` and the footer before `</body>`. Anything that
 * is not a whole document with a body, or that already carries the chrome
 * (`Astro.rewrite()` runs this middleware again inside one request), is
 * returned as it is.
 */
export function injectChrome(html: string, chrome: SiteChrome): string {
	if (!DOCUMENT_START_RE.test(html)) return html;
	let result = html;
	if (chrome.footer && !result.includes(FOOTER_MARKER)) {
		const bodyEnd = result.lastIndexOf("</body>");
		if (bodyEnd !== -1) result = result.slice(0, bodyEnd) + chrome.footer + result.slice(bodyEnd);
	}
	if (chrome.header && !result.includes(HEADER_MARKER)) {
		const headEnd = result.indexOf("</head>");
		const body = BODY_OPEN_RE.exec(headEnd === -1 ? result : result.slice(headEnd));
		if (body) {
			const at = (headEnd === -1 ? 0 : headEnd) + body.index + body[0].length;
			result = result.slice(0, at) + chrome.header + result.slice(at);
		}
	}
	return result;
}

function isHtmlResponse(response: Response): boolean {
	return response.headers.get("content-type")?.includes("text/html") ?? false;
}

const chromeByRequest = new WeakMap<Request, Promise<SiteChrome>>();

/** One read of the published header and footer per request. */
function chromeForRequest(request: Request, db: Kysely<Database>, locale: string) {
	let chrome = chromeByRequest.get(request);
	if (!chrome) {
		chrome = loadSiteChrome(createReadStore(db), locale);
		chromeByRequest.set(request, chrome);
	}
	return chrome;
}

/** A published read never writes, so no content handlers are needed. */
function createReadStore(db: Kysely<Database>): LayoutStore {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reads never reach the content handlers
	return createLayoutStore(db, {} as Parameters<typeof createLayoutStore>[1], undefined);
}

/**
 * Tag an HTML response the route already put in the route cache with the header
 * and footer layouts of its locale, so publishing either can purge it. Both tags
 * are set even when nothing is published yet: a page cached before the first
 * header publish has to be purged by that publish. A response the route kept out
 * of the cache stays out: tagging would switch caching back on.
 */
function tagRouteCache(cache: APIContext["cache"] | undefined, locale: string) {
	if (!cache?.enabled) return;
	const { maxAge, tags } = cache.options;
	if (maxAge === undefined && tags.length === 0) return;
	cache.set({ tags: [layoutTag("header", locale), layoutTag("footer", locale)] });
}

// ---------------------------------------------------------------------------
// Builder pages
// ---------------------------------------------------------------------------

const TRAILING_SLASH = /\/$/;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/**
 * The path a collection's URL pattern gives a slug, as a matcher. Only the
 * `{slug}` token is supported; a pattern with `{id}` or a date token does not
 * serve builder pages.
 */
function slugMatcher(pattern: string): RegExp | null {
	const parts = pattern.split("{slug}");
	if (parts.length !== 2 || parts.some((part) => part.includes("{"))) return null;
	const [before, after] = parts.map((part) => part.replaceAll(REGEX_SPECIALS, "\\$&"));
	return new RegExp(`^${before}([^/]+)${after}$`);
}

interface BuilderPageMatch {
	collection: string;
	slug: string;
}

async function findBuilderPageMatches(
	db: Kysely<Database>,
	path: string,
): Promise<BuilderPageMatch[]> {
	const matches: BuilderPageMatch[] = [];
	for (const collection of await new SchemaRegistry(db).listCollectionsWithFields()) {
		// The same test the store applies, so a post collection never reaches the store.
		if (!collection.supports.includes("revisions")) continue;
		if (!collection.fields.some((f) => f.slug === PAGE_LAYOUT_FIELD && f.type === "json")) continue;
		const matcher = slugMatcher(collection.urlPattern ?? `/${collection.slug}/{slug}`);
		const slug = matcher?.exec(path)?.[1];
		if (slug) matches.push({ collection: collection.slug, slug: decodeURIComponent(slug) });
	}
	return matches;
}

function htmlResponse(html: string, init: ResponseInit, headers: Record<string, string> = {}) {
	return new Response(html, {
		...init,
		headers: { "content-type": "text/html; charset=utf-8", ...headers },
	});
}

/**
 * Render the builder page at `path`, or null when none lives there. A page is
 * public once its entry is published; a draft shows only to a signed-in user
 * who can edit it and asks for it with `?_builder_preview`.
 */
async function renderBuilderPage(
	context: APIContext,
	db: Kysely<Database>,
	locale: string,
	loadChrome: () => Promise<SiteChrome>,
): Promise<Response | null> {
	const path = await builderPath(context.url.pathname, locale);
	const matches = await findBuilderPageMatches(db, path);
	if (matches.length === 0) return null;

	const wantsDraft = context.url.searchParams.has(BUILDER_PREVIEW_PARAM);
	const user = context.locals.user;
	const actor = user ? { id: user.id, role: user.role } : null;
	const content = new ContentRepository(db);
	const store = createReadStore(db);

	for (const { collection, slug } of matches) {
		// oxlint-disable-next-line no-await-in-loop -- patterns rarely overlap; stop at the first page
		const entry = await content.findBySlug(collection, slug, locale);
		if (!entry) continue;

		const canPreview =
			wantsDraft &&
			canActOnOwn(actor, entry.authorId ?? "", "content:edit_own", "content:edit_any");
		if (entry.status !== "published" && !canPreview) continue;

		let layout: LayoutDocument | null;
		if (canPreview) {
			// oxlint-disable-next-line no-await-in-loop -- one page is served
			layout = await readDraftLayout(db, entry);
		} else {
			// oxlint-disable-next-line no-await-in-loop -- one page is served
			layout = await store.readPublished({ kind: "page", collection, id: entry.id }, locale);
		}

		// oxlint-disable-next-line no-await-in-loop -- one page is served
		const site = await loadChrome();
		const main = layout ? renderLayout(layout, "main", mediaResolver(layout)) : "<main></main>";
		const title =
			typeof entry.data.title === "string" && entry.data.title !== "" ? entry.data.title : slug;
		const html =
			"<!doctype html>" +
			`<html lang="${escapeHtml(locale)}"><head><meta charset="utf-8">` +
			'<meta name="viewport" content="width=device-width, initial-scale=1">' +
			(canPreview ? '<meta name="robots" content="noindex">' : "") +
			`<title>${escapeHtml(title)}</title></head>` +
			`<body>${renderChrome(site, main)}</body></html>`;

		if (!canPreview) return htmlResponse(html, { status: 200 });
		markDraftAccess(context.locals);
		context.cache?.set(false);
		return htmlResponse(html, { status: 200 }, { "Cache-Control": "private, no-store" });
	}
	return null;
}

/** The path without its locale prefix, and without a trailing slash. */
async function builderPath(pathname: string, locale: string): Promise<string> {
	let path = stripBasePath(pathname);
	const prefix = await localePathPrefix(locale);
	if (prefix && (path === prefix || path.startsWith(`${prefix}/`)))
		path = path.slice(prefix.length);
	path = path.replace(TRAILING_SLASH, "");
	return path === "" ? "/" : path;
}

/** The draft layout of an entry: its draft revision when it has one, else the entry itself. */
async function readDraftLayout(
	db: Kysely<Database>,
	entry: Pick<ContentItem, "data" | "draftRevisionId">,
): Promise<LayoutDocument | null> {
	let data = entry.data;
	if (entry.draftRevisionId) {
		const revision = await new RevisionRepository(db).findById(entry.draftRevisionId);
		if (revision) data = revision.data;
	}
	const layout = data[PAGE_LAYOUT_FIELD];
	return layout === undefined || layout === null ? null : parseLayout(layout);
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

export const onRequest = defineMiddleware(async (context, next) => {
	if (stripBasePath(context.url.pathname).startsWith("/_emdash")) return next();

	const response = await next();
	if (context.isPrerendered) return response;

	if (!isHtmlResponse(response)) return response;

	const locale = context.currentLocale ?? getI18nConfig()?.defaultLocale ?? "en";
	tagRouteCache(context.cache, locale);

	const db = context.locals.emdash?.db;
	if (!db) return response;

	const loadChrome = () => chromeForRequest(context.request, db, locale);

	// Only a 404 reaches the builder pages, so a path an Astro route answers is never replaced.
	if (
		response.status === 404 &&
		(context.request.method === "GET" || context.request.method === "HEAD")
	) {
		const page = await renderBuilderPage(context, db, locale, loadChrome);
		if (page) return page;
	}

	// The body is read once; every path below rebuilds the response from it.
	const html = await response.text();
	if (!DOCUMENT_START_RE.test(html)) return new Response(html, response);

	const chrome = await loadChrome();
	const wrapped = injectChrome(html, chrome);
	if (wrapped === html) return new Response(html, response);
	const result = new Response(wrapped, response);
	result.headers.delete("content-length");
	return result;
});

export default onRequest;
