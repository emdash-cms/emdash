/**
 * WordPress WXR (WordPress eXtended RSS) parser
 *
 * Uses SAX streaming parser to handle large export files efficiently.
 * WXR is an RSS extension containing WordPress content exports.
 *
 * @see https://developer.wordpress.org/plugins/data-storage/wp-xml-rpc/
 */

import type { Readable } from "node:stream";

import sax from "sax";

// Regex patterns for WXR parsing
const PHP_SERIALIZED_STRING_PATTERN = /s:\d+:"([^"]+)"/g;
const PHP_SERIALIZED_STRING_MATCH_PATTERN = /s:\d+:"([^"]+)"/;

/**
 * Parsed WordPress export data
 */
export interface WxrData {
	/** Site metadata */
	site: WxrSite;
	/** Posts (including custom post types) */
	posts: WxrPost[];
	/** Media attachments */
	attachments: WxrAttachment[];
	/** Categories */
	categories: WxrCategory[];
	/** Tags */
	tags: WxrTag[];
	/** Authors */
	authors: WxrAuthor[];
	/** All taxonomy terms (including custom taxonomies and nav_menu) */
	terms: WxrTerm[];
	/** Parsed navigation menus */
	navMenus: WxrNavMenu[];
}

export interface WxrSite {
	title?: string;
	link?: string;
	description?: string;
	language?: string;
	baseSiteUrl?: string;
	baseBlogUrl?: string;
}

export interface WxrPost {
	id?: number;
	title?: string;
	link?: string;
	pubDate?: string;
	creator?: string;
	guid?: string;
	description?: string;
	content?: string;
	excerpt?: string;
	postDate?: string;
	postDateGmt?: string;
	postModified?: string;
	postModifiedGmt?: string;
	commentStatus?: string;
	pingStatus?: string;
	status?: string;
	postType?: string;
	postName?: string;
	postPassword?: string;
	isSticky?: boolean;
	/** Parent post ID for hierarchical content (pages) */
	postParent?: number;
	/** Menu order for sorting */
	menuOrder?: number;
	categories: string[];
	tags: string[];
	/** Custom taxonomy assignments beyond categories/tags */
	customTaxonomies?: Map<string, string[]>;
	/**
	 * Display labels for per-item category/tag/custom-taxonomy assignments,
	 * captured from `<category domain="..." nicename="...">Label</category>`
	 * text content. Used by the importer to back-fill term labels when a
	 * `<wp:category>` or `<wp:tag>` block wasn't present at the top of the
	 * WXR (older / hand-edited exports). Keyed by
	 * `${normalisedTaxonomy}\u0000${slug}` so categories and tags don't
	 * collide.
	 */
	taxonomyLabels?: Map<string, string>;
	meta: Map<string, string>;
	/**
	 * BCP 47 locale code extracted from a detected multilingual plugin
	 * (WPML's `_icl_lang_code` or Polylang's per-post language taxonomy).
	 * Absent when no per-post locale could be determined.
	 */
	locale?: string;
	/**
	 * Source-side translation group ID extracted from a detected multilingual
	 * plugin (WPML's `trid` / `_icl_translation_id`, or a synthesized id derived
	 * from Polylang's `_translations` meta). Posts sharing a `translationGroup`
	 * are translations of one another. The string is opaque -- consumers use it
	 * only as a key to link posts.
	 */
	translationGroup?: string;
}

/**
 * WPML stores per-post language in postmeta as `_icl_lang_code`. The shared
 * translation id is `trid` (this is the group ID -- every translation of the
 * same content shares it). `_icl_translation_id` exists on some exports too
 * but is a per-translation row id from `wp_icl_translations`, NOT the group
 * id, so it must NOT be used as the group key. We accept it only when `trid`
 * is absent and trust the export to be internally consistent (the only case
 * where that's reasonable is single-post exports with no real grouping).
 *
 * See `wpml_element_trid` in the WPML hook docs: "the ID of the translation
 * group".
 */
const WPML_LOCALE_META_KEYS = ["_icl_lang_code"] as const;
const WPML_TRID_META_KEYS = ["trid", "_icl_translation_id"] as const;

/**
 * Polylang records a post's language as its `language` term, in
 * `customTaxonomies.language`. The term's slug is the language code that
 * Polylang's translation maps use, so posts and terms share one set of codes.
 * `_locale` meta, which Polylang itself doesn't write, is read only when a
 * post has no `language` term. Translation grouping is a serialized PHP map
 * of `{ lang_code => post_id }`, in the description of the post's
 * `post_translations` term or, in exports from Polylang before 1.2, in
 * `_translations` meta; we synthesize a stable group key from the sorted IDs
 * so every member of the group resolves to the same string.
 */
const POLYLANG_LOCALE_META_KEY = "_locale";
const POLYLANG_TRANSLATIONS_META_KEY = "_translations";
const POLYLANG_LANG_TAXONOMY = "language";
const POLYLANG_POST_TRANSLATIONS_TAXONOMY = "post_translations";

/**
 * Read the scalar values of a PHP-serialized value in order: string payloads
 * and integer literals. Structure (`a:N:{`, `}`, `;`) and other types are
 * skipped, so Polylang's flat `{ lang_code => id }` map
 *
 *   a:2:{s:2:"en";i:1;s:2:"ar";i:7;}
 *
 * comes out as `["en", 1, "ar", 7]`.
 *
 * Naïve `/i:(\d+);/g` would also match `i:N;` literals embedded INSIDE
 * string values (e.g. `s:11:"i:42;hello";`). We walk the serialized blob
 * token-by-token instead.
 *
 * PHP serializes `s:LEN:"..."` with LEN counted in BYTES, not characters
 * (UTF-8 byte length). JS string positions are UTF-16 code units, so we
 * encode to bytes via `TextEncoder` and walk byte offsets. Single-byte-only
 * inputs (the common case for Polylang's maps, which only store ASCII locale
 * codes) take the same path; the encoder is cheap.
 */
function phpSerializedScalars(serialized: string): Array<string | number> {
	// Operate on the UTF-8 byte view so `s:LEN:` advances the right number
	// of bytes when the payload contains multibyte characters.
	const encoder = new TextEncoder();
	const bytes = encoder.encode(serialized);
	const decoder = new TextDecoder("utf-8");

	const scalars: Array<string | number> = [];
	let i = 0;
	const n = bytes.length;
	const CHAR_S = 0x73; // 's'
	const CHAR_I = 0x69; // 'i'
	const CHAR_COLON = 0x3a; // ':'
	const CHAR_SEMI = 0x3b; // ';'
	const CHAR_QUOTE = 0x22; // '"'

	const indexOf = (byte: number, from: number): number => {
		for (let k = from; k < n; k++) {
			if (bytes[k] === byte) return k;
		}
		return -1;
	};

	while (i < n) {
		const ch = bytes[i];
		if (ch === CHAR_S && bytes[i + 1] === CHAR_COLON) {
			// s:LEN:"...";  — read the entire string value: the LEN digits,
			// the opening quote, the payload of exactly LEN bytes, the
			// closing quote, and the trailing semicolon.
			const lenStart = i + 2;
			const lenEnd = indexOf(CHAR_COLON, lenStart);
			if (lenEnd === -1) break;
			const lenText = decoder.decode(bytes.slice(lenStart, lenEnd));
			const len = Number.parseInt(lenText, 10);
			if (!Number.isFinite(len) || len < 0) {
				i = lenEnd + 1;
				continue;
			}
			// lenEnd+1 should be `"`. Defensively check before advancing
			// over the payload -- a malformed input shouldn't crash the
			// import; just skip past this token.
			if (bytes[lenEnd + 1] !== CHAR_QUOTE) {
				i = lenEnd + 1;
				continue;
			}
			const payloadStart = lenEnd + 2;
			const afterPayload = payloadStart + len;
			scalars.push(decoder.decode(bytes.slice(payloadStart, afterPayload)));
			// afterPayload should point at the closing `"`; +2 past `";`.
			i = afterPayload + 2;
			continue;
		}
		if (ch === CHAR_I && bytes[i + 1] === CHAR_COLON) {
			const valStart = i + 2;
			const valEnd = indexOf(CHAR_SEMI, valStart);
			if (valEnd === -1) break;
			const idText = decoder.decode(bytes.slice(valStart, valEnd));
			const id = Number.parseInt(idText, 10);
			if (Number.isFinite(id)) scalars.push(id);
			i = valEnd + 1;
			continue;
		}
		// Any other token (a:LEN:{...}, b:0;, N;, {, }, :, ;, etc.) -- just
		// advance one byte. We only care about strings and integer literals;
		// everything else is structural.
		i++;
	}
	return scalars;
}

/**
 * Derive a translation group key from Polylang's `{ lang_code => post_id }`
 * map, serialized as `_translations` meta or as a `post_translations` term's
 * description. We don't need to round-trip the PHP value -- we just need a
 * stable key shared by every translation of the same content. Concatenating
 * the sorted IDs gives us exactly that: every post in the group derives the
 * same key from its own copy of the map.
 */
function polylangTranslationGroupFromMeta(serialized: string): string | undefined {
	const ids = phpSerializedScalars(serialized).filter(
		(value): value is number => typeof value === "number",
	);
	if (ids.length === 0) return undefined;
	const sorted = [...new Set(ids)].toSorted((a, b) => a - b);
	return `pll:${sorted.join(",")}`;
}

/**
 * Read Polylang's `{ lang_code => id }` translation map, as serialized in the
 * description of a `post_translations` or `term_translations` term.
 */
export function parsePolylangTranslations(serialized: string): Map<string, number> {
	const scalars = phpSerializedScalars(serialized);
	const translations = new Map<string, number>();
	for (let i = 0; i < scalars.length; i++) {
		const lang = scalars[i];
		const id = scalars[i + 1];
		if (typeof lang === "string" && typeof id === "number") {
			translations.set(lang, id);
			i++;
		}
	}
	return translations;
}

/**
 * Give posts without `_translations` meta the translation group that Polylang
 * records in its `post_translations` taxonomy, which is where a plain export
 * keeps it. The group term's description holds the same `{ lang_code =>
 * post_id }` map as that meta, so both sources give a group the same key.
 * Posts whose group term is missing, as in an export of posts only, stay
 * unlinked: such an export has no term translations either, and linked
 * translations would share the terms of one language.
 */
function promotePolylangPostTranslations(data: WxrData): void {
	const groupBySlug = new Map<string, string>();
	for (const term of data.terms) {
		if (term.taxonomy !== POLYLANG_POST_TRANSLATIONS_TAXONOMY || !term.description) continue;
		const group = polylangTranslationGroupFromMeta(term.description);
		if (group) groupBySlug.set(term.slug, group);
	}
	for (const post of data.posts) {
		if (post.translationGroup) continue;
		const slug = post.customTaxonomies?.get(POLYLANG_POST_TRANSLATIONS_TAXONOMY)?.[0];
		const group = slug && groupBySlug.get(slug);
		if (group) post.translationGroup = group;
	}
}

/**
 * Promote multilingual-plugin metadata from `post.meta` and
 * `post.customTaxonomies` into `post.locale` / `post.translationGroup`.
 *
 * Called once per `<item>` after all of its `<wp:postmeta>` and per-item
 * `<category>` entries have been parsed. Safe to call on posts that have no
 * multilingual metadata -- it's a no-op in that case.
 *
 * WPML wins over Polylang when both are present (they shouldn't co-exist on
 * the same site, but defensive precedence avoids ambiguity).
 */
function promoteI18nMetadata(post: WxrPost): void {
	// WPML
	for (const key of WPML_LOCALE_META_KEYS) {
		const value = post.meta.get(key);
		if (value) {
			post.locale = value;
			break;
		}
	}
	for (const key of WPML_TRID_META_KEYS) {
		const value = post.meta.get(key);
		if (value) {
			post.translationGroup = `wpml:${value}`;
			break;
		}
	}

	// Polylang fallbacks (only fill what WPML didn't already provide). The
	// `language` term's nicename is the language code (e.g. "en", "ar").
	if (!post.locale) {
		const pllLocale =
			post.customTaxonomies?.get(POLYLANG_LANG_TAXONOMY)?.[0] ||
			post.meta.get(POLYLANG_LOCALE_META_KEY);
		if (pllLocale) post.locale = pllLocale;
	}

	if (!post.translationGroup) {
		const pllTranslations = post.meta.get(POLYLANG_TRANSLATIONS_META_KEY);
		if (pllTranslations) {
			const group = polylangTranslationGroupFromMeta(pllTranslations);
			if (group) post.translationGroup = group;
		}
	}
}

export interface WxrAttachment {
	id?: number;
	title?: string;
	url?: string;
	postDate?: string;
	/** WordPress stores an attachment's caption as its excerpt */
	caption?: string;
	meta: Map<string, string>;
}

export interface WxrCategory {
	id?: number;
	nicename?: string;
	name?: string;
	parent?: string;
	description?: string;
}

export interface WxrTag {
	id?: number;
	slug?: string;
	name?: string;
	description?: string;
}

/**
 * Generic taxonomy term (categories, tags, nav_menu, custom taxonomies)
 */
export interface WxrTerm {
	id: number;
	taxonomy: string; // 'category', 'post_tag', 'nav_menu', 'genre', etc.
	slug: string;
	name: string;
	parent?: string;
	description?: string;
}

/**
 * Navigation menu structure
 */
export interface WxrNavMenu {
	id: number;
	name: string; // Menu slug
	label: string; // Menu name
	items: WxrNavMenuItem[];
}

/**
 * Navigation menu item
 */
export interface WxrNavMenuItem {
	id: number;
	menuId: number;
	parentId?: number;
	sortOrder: number;
	type: "custom" | "post_type" | "post_type_archive" | "taxonomy";
	objectType?: string; // 'page', 'post', 'category'; a post type archive's post type
	objectId?: number;
	url?: string;
	title: string;
	target?: string;
	classes?: string;
}

export interface WxrAuthor {
	id?: number;
	login?: string;
	email?: string;
	displayName?: string;
	firstName?: string;
	lastName?: string;
}

/** Extract string value from a SAX attribute (handles both Tag and QualifiedTag) */
function attrStr(attr: string | { value: string } | undefined): string {
	if (typeof attr === "string") return attr;
	if (attr && typeof attr === "object" && "value" in attr) return attr.value;
	return "";
}

/**
 * Normalise a `<category domain="...">` value to the matching EmDash
 * taxonomy name so per-item label captures can be retrieved later using
 * the same key.
 */
function normaliseDomain(domain: string): string {
	if (domain === "post_tag") return "tag";
	return domain;
}

/**
 * Persist the human label of a `<category>` text body keyed by the
 * normalised `(taxonomy, slug)` pair. Skips trivial labels that equal the
 * slug (no information vs. just storing the slug).
 */
function captureItemCategoryLabel(
	item: WxrPost,
	pair: { domain: string; nicename: string },
	label: string,
): void {
	if (!label || label === pair.nicename) return;
	if (!item.taxonomyLabels) item.taxonomyLabels = new Map();
	const key = `${normaliseDomain(pair.domain)}\u0000${pair.nicename}`;
	if (!item.taxonomyLabels.has(key)) item.taxonomyLabels.set(key, label);
}

/** Type guard for complete WxrTerm (all required fields present) */
function isCompleteWxrTerm(term: Partial<WxrTerm>): term is WxrTerm {
	return (
		term.id !== undefined &&
		term.taxonomy !== undefined &&
		term.slug !== undefined &&
		term.name !== undefined
	);
}

/**
 * Parse a WordPress WXR export file
 */
export function parseWxr(stream: Readable): Promise<WxrData> {
	return new Promise((resolve, reject) => {
		const parser = sax.createStream(true, { trim: true });

		const data: WxrData = {
			site: {},
			posts: [],
			attachments: [],
			categories: [],
			tags: [],
			authors: [],
			terms: [],
			navMenus: [],
		};

		// Parser state
		let currentPath: string[] = [];
		let currentText = "";
		let currentItem: WxrPost | null = null;
		let currentAttachment: WxrAttachment | null = null;
		let currentCategory: WxrCategory | null = null;
		let currentTag: WxrTag | null = null;
		let currentAuthor: WxrAuthor | null = null;
		let currentTerm: Partial<WxrTerm> | null = null;
		let currentMetaKey = "";
		// Per-item category element currently open. Captured at opentag so
		// we can pair the text body (the human label) with the slug when
		// closetag fires. WXR per-item category elements look like:
		//   <category domain="category" nicename="hello-world">Hello World</category>
		let pendingItemCategory: { domain: string; nicename: string } | null = null;

		// Track nav_menu_item posts for post-processing
		const navMenuItemPosts: WxrPost[] = [];
		// Track menu term IDs by slug for linking items to menus
		const menuTermsBySlug = new Map<string, WxrTerm>();

		parser.on("opentag", (node) => {
			const tagName = node.name.toLowerCase();
			currentPath.push(tagName);
			currentText = "";

			// Start new item
			if (tagName === "item") {
				currentItem = {
					categories: [],
					tags: [],
					customTaxonomies: new Map(),
					meta: new Map(),
				};
			} else if (tagName === "wp:category") {
				currentCategory = {};
			} else if (tagName === "wp:tag") {
				currentTag = {};
			} else if (tagName === "wp:author") {
				currentAuthor = {};
			} else if (tagName === "wp:term") {
				currentTerm = {};
			}

			// Handle category/tag/custom taxonomy assignment in items
			if (tagName === "category" && currentItem && node.attributes) {
				const domain = attrStr(node.attributes.domain);
				const nicename = attrStr(node.attributes.nicename);
				if (domain === "category" && nicename) {
					currentItem.categories.push(nicename);
					pendingItemCategory = { domain, nicename };
				} else if (domain === "post_tag" && nicename) {
					currentItem.tags.push(nicename);
					pendingItemCategory = { domain, nicename };
				} else if (domain && nicename && domain !== "category" && domain !== "post_tag") {
					// Custom taxonomy (including nav_menu)
					if (!currentItem.customTaxonomies) {
						currentItem.customTaxonomies = new Map();
					}
					const existing = currentItem.customTaxonomies.get(domain) || [];
					existing.push(nicename);
					currentItem.customTaxonomies.set(domain, existing);
					pendingItemCategory = { domain, nicename };
				}
			}
		});

		parser.on("text", (text) => {
			currentText += text;
		});

		parser.on("cdata", (cdata) => {
			currentText += cdata;
		});

		parser.on("closetag", (tagName) => {
			const tag = tagName.toLowerCase();
			const text = currentText.trim();

			// Site metadata: only direct children of <channel> (never nested
			// blocks such as <image><title>/<link>/<description>).
			if (currentPath.length === 3 && currentPath[0] === "rss" && currentPath[1] === "channel") {
				switch (tag) {
					case "title":
						data.site.title = text;
						break;
					case "link":
						data.site.link = text;
						break;
					case "description":
						data.site.description = text;
						break;
					case "language":
						data.site.language = text;
						break;
					case "wp:base_site_url":
						data.site.baseSiteUrl = text;
						break;
					case "wp:base_blog_url":
						data.site.baseBlogUrl = text;
						break;
				}
			}

			// Item (post/page/attachment) parsing
			if (currentItem) {
				switch (tag) {
					case "title":
						currentItem.title = text;
						break;
					case "link":
						currentItem.link = text;
						break;
					case "pubdate":
						currentItem.pubDate = text;
						break;
					case "dc:creator":
						currentItem.creator = text;
						break;
					case "guid":
						currentItem.guid = text;
						break;
					case "description":
						currentItem.description = text;
						break;
					case "content:encoded":
						currentItem.content = text;
						break;
					case "excerpt:encoded":
						currentItem.excerpt = text;
						break;
					case "wp:post_id":
						currentItem.id = parseInt(text, 10);
						break;
					case "wp:post_date":
						currentItem.postDate = text;
						break;
					case "wp:post_date_gmt":
						currentItem.postDateGmt = text;
						break;
					case "wp:post_modified":
						currentItem.postModified = text;
						break;
					case "wp:post_modified_gmt":
						currentItem.postModifiedGmt = text;
						break;
					case "wp:comment_status":
						currentItem.commentStatus = text;
						break;
					case "wp:ping_status":
						currentItem.pingStatus = text;
						break;
					case "wp:status":
						currentItem.status = text;
						break;
					case "wp:post_type":
						currentItem.postType = text;
						break;
					case "wp:post_name":
						currentItem.postName = text;
						break;
					case "wp:post_parent":
						currentItem.postParent = parseInt(text, 10);
						break;
					case "wp:menu_order":
						currentItem.menuOrder = parseInt(text, 10);
						break;
					case "wp:post_password":
						currentItem.postPassword = text || undefined;
						break;
					case "wp:is_sticky":
						currentItem.isSticky = text === "1";
						break;
					case "wp:meta_key":
						currentMetaKey = text;
						break;
					case "wp:meta_value":
						if (currentMetaKey) {
							currentItem.meta.set(currentMetaKey, text);
							currentMetaKey = "";
						}
						break;
					case "wp:attachment_url":
						if (currentItem.postType === "attachment") {
							// This is actually an attachment
							currentAttachment = {
								id: currentItem.id,
								title: currentItem.title,
								url: text,
								postDate: currentItem.postDate,
								meta: currentItem.meta,
							};
						}
						break;
					case "category":
						// Per-item category text body = the human label for
						// the term (`<category nicename="hello-world">Hello
						// World</category>`). Backfilling from per-item
						// elements (older / hand-edited exports without top-
						// level `<wp:category>` blocks) lands the right label
						// instead of slug-cased nonsense.
						if (pendingItemCategory && text) {
							captureItemCategoryLabel(currentItem, pendingItemCategory, text);
						}
						pendingItemCategory = null;
						break;
					case "item":
						// End of item - categorize and store
						if (currentAttachment) {
							currentAttachment.caption = currentItem.excerpt || undefined;
							data.attachments.push(currentAttachment);
							currentAttachment = null;
						} else if (currentItem.postType === "nav_menu_item") {
							// Track nav_menu_item posts for post-processing into menus
							navMenuItemPosts.push(currentItem);
							data.posts.push(currentItem);
						} else if (currentItem.postType !== "attachment") {
							// Promote multilingual plugin metadata before storing.
							// All postmeta and per-item categories are parsed by the time
							// the closing </item> tag fires, so it's safe to inspect them.
							promoteI18nMetadata(currentItem);
							// Store all non-attachment post types (posts, pages, custom post types)
							data.posts.push(currentItem);
						}
						currentItem = null;
						break;
				}
			}

			// Category parsing
			if (currentCategory) {
				switch (tag) {
					case "wp:term_id":
						currentCategory.id = parseInt(text, 10);
						break;
					case "wp:category_nicename":
						currentCategory.nicename = text;
						break;
					case "wp:cat_name":
						currentCategory.name = text;
						break;
					case "wp:category_parent":
						currentCategory.parent = text || undefined;
						break;
					case "wp:category_description":
						currentCategory.description = text || undefined;
						break;
					case "wp:category":
						if (currentCategory.name) {
							data.categories.push(currentCategory);
						}
						currentCategory = null;
						break;
				}
			}

			// Tag parsing
			if (currentTag) {
				switch (tag) {
					case "wp:term_id":
						currentTag.id = parseInt(text, 10);
						break;
					case "wp:tag_slug":
						currentTag.slug = text;
						break;
					case "wp:tag_name":
						currentTag.name = text;
						break;
					case "wp:tag_description":
						currentTag.description = text || undefined;
						break;
					case "wp:tag":
						if (currentTag.name) {
							data.tags.push(currentTag);
						}
						currentTag = null;
						break;
				}
			}

			// Author parsing
			if (currentAuthor) {
				switch (tag) {
					case "wp:author_id":
						currentAuthor.id = parseInt(text, 10);
						break;
					case "wp:author_login":
						currentAuthor.login = text;
						break;
					case "wp:author_email":
						currentAuthor.email = text;
						break;
					case "wp:author_display_name":
						currentAuthor.displayName = text;
						break;
					case "wp:author_first_name":
						currentAuthor.firstName = text;
						break;
					case "wp:author_last_name":
						currentAuthor.lastName = text;
						break;
					case "wp:author":
						if (currentAuthor.login) {
							data.authors.push(currentAuthor);
						}
						currentAuthor = null;
						break;
				}
			}

			// Generic term parsing (wp:term elements - custom taxonomies, nav_menu, etc.)
			if (currentTerm) {
				switch (tag) {
					case "wp:term_id":
						currentTerm.id = parseInt(text, 10);
						break;
					case "wp:term_taxonomy":
						currentTerm.taxonomy = text;
						break;
					case "wp:term_slug":
						currentTerm.slug = text;
						break;
					case "wp:term_name":
						currentTerm.name = text;
						break;
					case "wp:term_parent":
						currentTerm.parent = text || undefined;
						break;
					case "wp:term_description":
						currentTerm.description = text || undefined;
						break;
					case "wp:term":
						if (isCompleteWxrTerm(currentTerm)) {
							data.terms.push(currentTerm);
							// Track nav_menu terms for building menus
							if (currentTerm.taxonomy === "nav_menu") {
								menuTermsBySlug.set(currentTerm.slug, currentTerm);
							}
						}
						currentTerm = null;
						break;
				}
			}

			currentPath.pop();
			currentText = "";
		});

		let settled = false;

		const teardownParser = () => {
			stream.unpipe(parser);
			parser.removeAllListeners();
			// Keep a no-op error listener so any remaining synchronous SAX error
			// emitted in the current chunk does not become an unhandled 'error'.
			parser.on("error", () => {});
		};

		const onStreamError = (err: Error) => {
			if (settled) return;
			settled = true;
			teardownParser();
			reject(err);
		};

		parser.on("error", (err) => {
			if (settled) return;
			settled = true;
			teardownParser();
			reject(new Error(`XML parsing error: ${err.message}`));
		});

		parser.on("end", () => {
			if (settled) return;
			settled = true;
			stream.off("error", onStreamError);
			teardownParser();
			// Post-process nav_menu_item posts into structured menus
			data.navMenus = buildNavMenus(navMenuItemPosts, menuTermsBySlug);
			promotePolylangPostTranslations(data);
			resolve(data);
		});

		// Attach input error handler before piping so mid-stream failures
		// reject this promise instead of crashing as an unhandled 'error'.
		stream.on("error", onStreamError);

		// Pipe the stream through the parser
		stream.pipe(parser);
	});
}

/**
 * Parse a WordPress WXR export from a string
 *
 * Uses the non-streaming SAX parser API for compatibility with
 * environments that don't have Node.js streams (e.g., Cloudflare Workers).
 */
export function parseWxrString(xml: string): Promise<WxrData> {
	return new Promise((resolve, reject) => {
		const parser = sax.parser(true, { trim: false, normalize: false });

		const data: WxrData = {
			site: {},
			posts: [],
			attachments: [],
			categories: [],
			tags: [],
			authors: [],
			terms: [],
			navMenus: [],
		};

		let currentPath: string[] = [];
		let currentText = "";
		let currentItem: WxrPost | null = null;
		let currentAttachment: WxrAttachment | null = null;
		let currentCategory: WxrCategory | null = null;
		let currentTag: WxrTag | null = null;
		let currentAuthor: WxrAuthor | null = null;
		let currentTerm: Partial<WxrTerm> | null = null;
		let currentMetaKey = "";
		// Per-item category element currently open (see streaming-parser
		// counterpart above for rationale).
		let pendingItemCategory: { domain: string; nicename: string } | null = null;

		// Track nav_menu_item posts for post-processing
		const navMenuItemPosts: WxrPost[] = [];
		// Track menu term IDs by slug for linking items to menus
		const menuTermsBySlug = new Map<string, WxrTerm>();

		parser.onopentag = (node) => {
			const tag = node.name.toLowerCase();
			currentPath.push(tag);
			currentText = "";

			// Start new elements
			if (tag === "item") {
				currentItem = {
					categories: [],
					tags: [],
					customTaxonomies: new Map(),
					meta: new Map(),
				};
			} else if (tag === "wp:category") {
				currentCategory = {};
			} else if (tag === "wp:tag") {
				currentTag = {};
			} else if (tag === "wp:author") {
				currentAuthor = {};
			} else if (tag === "wp:term") {
				currentTerm = {};
			}

			// Handle category/tag/custom taxonomy assignment in items
			if (tag === "category" && currentItem && node.attributes) {
				const domain = attrStr(node.attributes.domain);
				const nicename = attrStr(node.attributes.nicename);
				if (domain === "category" && nicename) {
					currentItem.categories.push(nicename);
					pendingItemCategory = { domain, nicename };
				} else if (domain === "post_tag" && nicename) {
					currentItem.tags.push(nicename);
					pendingItemCategory = { domain, nicename };
				} else if (domain && nicename && domain !== "category" && domain !== "post_tag") {
					// Custom taxonomy (including nav_menu)
					if (!currentItem.customTaxonomies) {
						currentItem.customTaxonomies = new Map();
					}
					const existing = currentItem.customTaxonomies.get(domain) || [];
					existing.push(nicename);
					currentItem.customTaxonomies.set(domain, existing);
					pendingItemCategory = { domain, nicename };
				}
			}
		};

		parser.ontext = (text) => {
			currentText += text;
		};

		parser.oncdata = (cdata) => {
			currentText += cdata;
		};

		parser.onclosetag = (tagName) => {
			const tag = tagName.toLowerCase();
			const text = currentText.trim();

			// Site metadata: the closing tag is still on the path (rss > channel > tag)
			if (currentPath.length === 3 && currentPath[1] === "channel") {
				switch (tag) {
					case "title":
						data.site.title = text;
						break;
					case "link":
						data.site.link = text;
						break;
					case "description":
						data.site.description = text;
						break;
					case "language":
						data.site.language = text;
						break;
					case "wp:base_site_url":
						data.site.baseSiteUrl = text;
						break;
					case "wp:base_blog_url":
						data.site.baseBlogUrl = text;
						break;
				}
			}

			// Item (post/page/attachment) parsing
			if (currentItem) {
				switch (tag) {
					case "title":
						currentItem.title = text;
						break;
					case "link":
						currentItem.link = text;
						break;
					case "pubdate":
						currentItem.pubDate = text;
						break;
					case "dc:creator":
						currentItem.creator = text;
						break;
					case "guid":
						currentItem.guid = text;
						break;
					case "description":
						currentItem.description = text;
						break;
					case "content:encoded":
						currentItem.content = text;
						break;
					case "excerpt:encoded":
						currentItem.excerpt = text;
						break;
					case "wp:post_id":
						currentItem.id = parseInt(text, 10);
						break;
					case "wp:post_date":
						currentItem.postDate = text;
						break;
					case "wp:post_date_gmt":
						currentItem.postDateGmt = text;
						break;
					case "wp:post_modified":
						currentItem.postModified = text;
						break;
					case "wp:post_modified_gmt":
						currentItem.postModifiedGmt = text;
						break;
					case "wp:comment_status":
						currentItem.commentStatus = text;
						break;
					case "wp:ping_status":
						currentItem.pingStatus = text;
						break;
					case "wp:post_name":
						currentItem.postName = text;
						break;
					case "wp:status":
						currentItem.status = text;
						break;
					case "wp:post_parent":
						currentItem.postParent = parseInt(text, 10);
						break;
					case "wp:menu_order":
						currentItem.menuOrder = parseInt(text, 10);
						break;
					case "wp:post_type":
						currentItem.postType = text;
						// If it's an attachment, convert to attachment type
						if (text === "attachment") {
							currentAttachment = {
								id: currentItem.id,
								title: currentItem.title,
								url: currentItem.link,
								postDate: currentItem.postDate,
								meta: currentItem.meta,
							};
						}
						break;
					case "wp:post_password":
						currentItem.postPassword = text || undefined;
						break;
					case "wp:is_sticky":
						currentItem.isSticky = text === "1";
						break;
					case "wp:attachment_url":
						if (currentAttachment) {
							currentAttachment.url = text;
						}
						break;
					case "wp:meta_key":
						currentMetaKey = text;
						break;
					case "wp:meta_value":
						if (currentMetaKey && currentItem.meta) {
							currentItem.meta.set(currentMetaKey, text);
						}
						break;
					case "category":
						// Per-item category text body = human label. See
						// streaming-parser counterpart for rationale.
						if (pendingItemCategory && text) {
							captureItemCategoryLabel(currentItem, pendingItemCategory, text);
						}
						pendingItemCategory = null;
						break;
					case "item":
						// End of item - categorize and store
						if (currentAttachment) {
							currentAttachment.caption = currentItem.excerpt || undefined;
							data.attachments.push(currentAttachment);
							currentAttachment = null;
						} else if (currentItem.postType === "nav_menu_item") {
							// Track nav_menu_item posts for post-processing into menus
							navMenuItemPosts.push(currentItem);
							data.posts.push(currentItem);
						} else if (currentItem.postType !== "attachment") {
							// Promote multilingual plugin metadata before storing.
							// All postmeta and per-item categories are parsed by the time
							// the closing </item> tag fires, so it's safe to inspect them.
							promoteI18nMetadata(currentItem);
							data.posts.push(currentItem);
						}
						currentItem = null;
						break;
				}
			}

			// Category parsing
			if (currentCategory) {
				switch (tag) {
					case "wp:term_id":
						currentCategory.id = parseInt(text, 10);
						break;
					case "wp:category_nicename":
						currentCategory.nicename = text;
						break;
					case "wp:cat_name":
						currentCategory.name = text;
						break;
					case "wp:category_parent":
						currentCategory.parent = text || undefined;
						break;
					case "wp:category_description":
						currentCategory.description = text || undefined;
						break;
					case "wp:category":
						if (currentCategory.name) {
							data.categories.push(currentCategory);
						}
						currentCategory = null;
						break;
				}
			}

			// Tag parsing
			if (currentTag) {
				switch (tag) {
					case "wp:term_id":
						currentTag.id = parseInt(text, 10);
						break;
					case "wp:tag_slug":
						currentTag.slug = text;
						break;
					case "wp:tag_name":
						currentTag.name = text;
						break;
					case "wp:tag_description":
						currentTag.description = text || undefined;
						break;
					case "wp:tag":
						if (currentTag.name) {
							data.tags.push(currentTag);
						}
						currentTag = null;
						break;
				}
			}

			// Author parsing
			if (currentAuthor) {
				switch (tag) {
					case "wp:author_id":
						currentAuthor.id = parseInt(text, 10);
						break;
					case "wp:author_login":
						currentAuthor.login = text;
						break;
					case "wp:author_email":
						currentAuthor.email = text;
						break;
					case "wp:author_display_name":
						currentAuthor.displayName = text;
						break;
					case "wp:author_first_name":
						currentAuthor.firstName = text;
						break;
					case "wp:author_last_name":
						currentAuthor.lastName = text;
						break;
					case "wp:author":
						if (currentAuthor.login) {
							data.authors.push(currentAuthor);
						}
						currentAuthor = null;
						break;
				}
			}

			// Generic term parsing (wp:term elements - custom taxonomies, nav_menu, etc.)
			if (currentTerm) {
				switch (tag) {
					case "wp:term_id":
						currentTerm.id = parseInt(text, 10);
						break;
					case "wp:term_taxonomy":
						currentTerm.taxonomy = text;
						break;
					case "wp:term_slug":
						currentTerm.slug = text;
						break;
					case "wp:term_name":
						currentTerm.name = text;
						break;
					case "wp:term_parent":
						currentTerm.parent = text || undefined;
						break;
					case "wp:term_description":
						currentTerm.description = text || undefined;
						break;
					case "wp:term":
						if (isCompleteWxrTerm(currentTerm)) {
							data.terms.push(currentTerm);
							// Track nav_menu terms for building menus
							if (currentTerm.taxonomy === "nav_menu") {
								menuTermsBySlug.set(currentTerm.slug, currentTerm);
							}
						}
						currentTerm = null;
						break;
				}
			}

			currentPath.pop();
			currentText = "";
		};

		parser.onerror = (err) => {
			reject(new Error(`XML parsing error: ${err.message}`));
		};

		parser.onend = () => {
			// Post-process nav_menu_item posts into structured menus
			data.navMenus = buildNavMenus(navMenuItemPosts, menuTermsBySlug);
			promotePolylangPostTranslations(data);
			resolve(data);
		};

		// Parse the string (non-streaming)
		parser.write(xml).close();
	});
}

/**
 * Build structured navigation menus from nav_menu_item posts
 */
function buildNavMenus(
	navMenuItemPosts: WxrPost[],
	menuTermsBySlug: Map<string, WxrTerm>,
): WxrNavMenu[] {
	// Group menu items by menu slug
	const menuItemsByMenu = new Map<string, WxrPost[]>();

	for (const post of navMenuItemPosts) {
		// Get the nav_menu taxonomy assignment to find which menu this item belongs to
		const navMenuSlugs = post.customTaxonomies?.get("nav_menu");
		if (!navMenuSlugs || navMenuSlugs.length === 0) continue;

		const menuSlug = navMenuSlugs[0];
		if (!menuSlug) continue;

		const items = menuItemsByMenu.get(menuSlug) || [];
		items.push(post);
		menuItemsByMenu.set(menuSlug, items);
	}

	// Build structured menus
	const menus: WxrNavMenu[] = [];

	for (const [menuSlug, posts] of menuItemsByMenu) {
		const menuTerm = menuTermsBySlug.get(menuSlug);
		const menuId = menuTerm?.id || 0;

		// Convert posts to menu items
		const items: WxrNavMenuItem[] = posts.map((post) => {
			const meta = post.meta;
			const menuItemTypeRaw = meta.get("_menu_item_type") || "custom";
			const menuItemType: WxrNavMenuItem["type"] =
				menuItemTypeRaw === "post_type" ||
				menuItemTypeRaw === "post_type_archive" ||
				menuItemTypeRaw === "taxonomy"
					? menuItemTypeRaw
					: "custom";
			const objectType = meta.get("_menu_item_object");
			const objectIdStr = meta.get("_menu_item_object_id");
			const url = meta.get("_menu_item_url");
			const parentIdStr = meta.get("_menu_item_menu_item_parent");
			const target = meta.get("_menu_item_target");
			const classesStr = meta.get("_menu_item_classes");

			// Parse classes (stored as serialized PHP array)
			let classes: string | undefined;
			if (classesStr) {
				// Simple extraction of class names from serialized PHP
				const matches = classesStr.match(PHP_SERIALIZED_STRING_PATTERN);
				if (matches) {
					classes = matches
						.map((m) => m.match(PHP_SERIALIZED_STRING_MATCH_PATTERN)?.[1])
						.filter(Boolean)
						.join(" ");
				}
			}

			return {
				id: post.id || 0,
				menuId,
				parentId: parentIdStr ? parseInt(parentIdStr, 10) || undefined : undefined,
				sortOrder: post.menuOrder || 0,
				type: menuItemType,
				objectType: objectType || undefined,
				objectId: objectIdStr ? parseInt(objectIdStr, 10) : undefined,
				url: url || undefined,
				title: post.title || "",
				target: target || undefined,
				classes: classes || undefined,
			};
		});

		// Sort items by menu_order
		items.sort((a, b) => a.sortOrder - b.sortOrder);

		// The menu keeps its slug as its name; the label is the name WordPress
		// shows, from the menu's `nav_menu` term.
		menus.push({
			id: menuId,
			name: menuSlug,
			label: menuTerm?.name || menuSlug,
			items,
		});
	}

	return menus;
}
