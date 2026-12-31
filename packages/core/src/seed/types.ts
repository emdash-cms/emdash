/**
 * Seed file types for bootstrapping EmDash sites
 *
 * Seed files are DB-agnostic JSON documents that declare everything needed to set up a site:
 * collections, fields, menus, settings, taxonomies, redirects, widget areas, and optional sample content.
 */

import type { BlockFieldDefinition } from "../schema/block-types.js";
import type { CollectionEditorLayout } from "../schema/editor-layout.js";
import type { CollectionAdminConfig, FieldType } from "../schema/types.js";
import type { SiteSettings } from "../settings/types.js";
import type { Storage } from "../storage/types.js";

/**
 * Root seed file structure
 */
export interface SeedFile {
	/** JSON schema reference (optional) */
	$schema?: string;

	/** Seed format version */
	version: "1";

	/**
	 * Default locale for locale-bearing rows (menus, taxonomies, content) that
	 * omit an explicit `locale`. Lets a non-`en` single-locale project survive an
	 * `export-seed` → `seed` round-trip: `apply` runs outside the Astro runtime
	 * (no i18n config), so without this it would backfill the omitted locale as
	 * `en`. See #1421.
	 */
	defaultLocale?: string;

	/** Metadata about the seed */
	meta?: {
		name?: string;
		description?: string;
		author?: string;
	};

	/** Site settings */
	settings?: Partial<SiteSettings>;

	/** Collection definitions */
	collections?: SeedCollection[];

	/** Database-owned block types, applied before collections that reference them. */
	blockTypes?: SeedBlockType[];

	/** Relations joining two collections, which reference fields bind to */
	relations?: SeedRelation[];

	/** Taxonomy definitions */
	taxonomies?: SeedTaxonomy[];

	/** Navigation menus */
	menus?: SeedMenu[];

	/** Redirect rules */
	redirects?: SeedRedirect[];

	/** Widget areas */
	widgetAreas?: SeedWidgetArea[];

	/** Sections (reusable content blocks, like WP patterns/reusable blocks) */
	sections?: SeedSection[];

	/** Bylines used for presentation credits */
	bylines?: SeedByline[];

	/** Sample content (organized by collection) */
	content?: Record<string, SeedContentEntry[]>;
}

export interface SeedBlockType {
	slug: string;
	label: string;
	description?: string;
	icon?: string;
	category?: string;
	currentVersion: number;
	versions: Array<{
		version: number;
		fields: BlockFieldDefinition[];
	}>;
}

/**
 * Collection definition in seed
 */
export interface SeedCollection {
	slug: string;
	label: string;
	labelSingular?: string;
	description?: string;
	icon?: string;
	admin?: CollectionAdminConfig;
	supports?: (
		| "drafts"
		| "revisions"
		| "preview"
		| "scheduling"
		| "no-scheduling"
		| "search"
		| "seo"
	)[];
	urlPattern?: string;
	/** Require a slug before an entry can be published. Defaults to true. */
	routable?: boolean;
	/**
	 * Omit this collection from the admin sidebar, the dashboard quick
	 * actions, and the dashboard Content card. It stays reachable through the
	 * API, MCP, plugin hooks, and direct `/content/:collection` URLs.
	 */
	hidden?: boolean;
	/**
	 * Explicit position in the admin sidebar (ascending). Collections without
	 * a `sortOrder` keep the alphabetical order and follow the ordered ones.
	 */
	sortOrder?: number;
	/** Admin sidebar folder shared with other collections of the same group. */
	group?: string;
	/** Enable comments on this collection */
	commentsEnabled?: boolean;
	/** Take an edit lock when an entry is opened (defaults to true) */
	editLocking?: boolean;
	/** Field slug powering the admin list Title column (defaults to title display) */
	titleField?: string;
	/** Datetime field slug or system timestamp (`publishedAt`, `createdAt`, `updatedAt`) for the admin list Date column (defaults to last-updated) */
	dateField?: string;
	/**
	 * Where each field shows in the content editor. Replaces the collection's
	 * whole layout setting when declared; omit it to leave the setting unchanged.
	 */
	editorLayout?: CollectionEditorLayout;
	fields: SeedField[];
}

/**
 * Relation definition in seed.
 *
 * A relation joins two collections and owns the link set a reference field
 * views. Declaring it here names it — the slug is how a field addresses it — and
 * lets a field on either collection bind to it. A reference field that names
 * only a `targetCollection` gets a relation created for it instead, which stays
 * the shorter path for a one-sided link.
 *
 * Labels are single-valued: a relation is schema, like a collection or a field,
 * and carries no locale.
 */
export interface SeedRelation {
	slug: string;
	parentCollection: string;
	childCollection: string;
	/** Names the parent's role, as seen from the child. */
	parentLabel: string;
	parentLabelSingular?: string;
	/** Names the child's role, as seen from the parent. */
	childLabel: string;
	childLabelSingular?: string;
	/** How many children one parent may link. Omitted or `null` is unlimited. */
	maxChildrenPerParent?: number | null;
	/** How many parents one child may link. Omitted or `null` is unlimited. */
	maxParentsPerChild?: number | null;
}

/**
 * Field definition in seed
 */
export interface SeedField {
	slug: string;
	label: string;
	type: FieldType;
	required?: boolean;
	unique?: boolean;
	searchable?: boolean;
	indexed?: boolean;
	/** Whether the value is stored per locale (default true). `false` shares one value across translations. */
	translatable?: boolean;
	defaultValue?: unknown;
	validation?: Record<string, unknown>;
	widget?: string;
	options?: Record<string, unknown>;
}

/**
 * Taxonomy definition in seed. For multi-locale exports each locale variant
 * is its own entry, linked via `translationOf` (referencing another entry's `id`).
 */
export interface SeedTaxonomy {
	/** Optional seed-local id, e.g. "tax:category:en". Target of `translationOf`. */
	id?: string;
	name: string;
	label: string;
	labelSingular?: string;
	/** Required unless `translationOf` points at an entry with the same `name`, in which case it comes from the last entry of that same-name `translationOf` chain. Shared by every locale. */
	hierarchical?: boolean;
	/** Required unless `translationOf` points at an entry with the same `name`, in which case it comes from the last entry of that same-name `translationOf` chain. Shared by every locale. */
	collections?: string[];
	locale?: string;
	translationOf?: string;
	terms?: SeedTaxonomyTerm[];
}

/**
 * Taxonomy term in seed
 */
export interface SeedTaxonomyTerm {
	/** Optional seed-local id, e.g. "term:category:news:en". */
	id?: string;
	slug: string;
	label: string;
	description?: string;
	parent?: string; // Slug of parent term (for hierarchical taxonomies)
	locale?: string;
	translationOf?: string;
}

/**
 * Menu definition in seed
 */
export interface SeedMenu {
	/** Optional seed-local id, e.g. "menu:primary:en". */
	id?: string;
	name: string;
	label: string;
	locale?: string;
	translationOf?: string;
	items: SeedMenuItem[];
}

/**
 * Menu item in seed
 */
export interface SeedMenuItem {
	/** Optional seed-local id, e.g. "item:primary:home:en". */
	id?: string;
	type: string;
	label?: string;
	url?: string; // For custom type
	ref?: string; // For page/post: content id in seed; for taxonomy: term slug
	collection?: string; // Collection name for page/post/taxonomy types
	target?: "_blank" | "_self";
	titleAttr?: string;
	cssClasses?: string;
	locale?: string;
	translationOf?: string;
	children?: SeedMenuItem[];
}

/**
 * Redirect definition in seed
 */
export interface SeedRedirect {
	source: string;
	destination: string;
	type?: 301 | 302 | 307 | 308;
	enabled?: boolean;
	groupName?: string | null;
}

/**
 * Widget area definition in seed
 */
export interface SeedWidgetArea {
	name: string;
	label: string;
	description?: string;
	widgets: SeedWidget[];
}

/**
 * Widget in seed
 */
export interface SeedWidget {
	type: "content" | "menu" | "component";
	title?: string;

	// For content widgets - using loose type since @portabletext/types is optional
	content?: Array<{ _type: string; _key?: string; [key: string]: unknown }>;

	// For menu widgets
	menuName?: string;

	// For component widgets
	componentId?: string;
	props?: Record<string, unknown>;
}

/**
 * Section (reusable content block) in seed
 */
export interface SeedSection {
	slug: string;
	title: string;
	description?: string;
	/** Search keywords */
	keywords?: string[];
	/** Portable Text content */
	content: Array<{ _type: string; _key?: string; [key: string]: unknown }>;
	/** Source: "theme" for seed-provided (the default), "user" for editor-created, "import" for WP imports */
	source?: "theme" | "user" | "import";
}

/**
 * Byline profile in seed
 */
export interface SeedByline {
	/** Seed-local ID for byline references in content entries */
	id: string;
	slug: string;
	displayName: string;
	bio?: string;
	websiteUrl?: string;
	isGuest?: boolean;
	/**
	 * Avatar for the byline, seeded as an already-stored media item. Unlike a
	 * content `$media` reference, nothing is downloaded: the caller supplies the
	 * `storageKey` of a file that already exists in the configured storage (the
	 * common case when seeding alongside a media migration). A `media` row is
	 * created and linked via `avatarMediaId`.
	 */
	avatar?: SeedBylineAvatar;
}

export interface SeedBylineAvatar {
	/** Storage key of an avatar file that already exists in the configured storage. */
	storageKey: string;
	/** Alt text for the avatar image. */
	alt?: string;
	/** Filename for the media record. Defaults to the storage key's basename. */
	filename?: string;
	/** MIME type for the media record. Defaults to `image/jpeg`. */
	mimeType?: string;
	width?: number;
	height?: number;
}

/**
 * Content entry in seed
 */
export interface SeedContentEntry {
	/** Seed-local ID for $ref resolution */
	id: string;

	/** URL slug. May be omitted for entries in non-routable collections. */
	slug?: string | null;

	/** Publication status */
	status?: "published" | "draft";

	/** Content data (field slug -> value) */
	data: Record<string, unknown>;

	/** Taxonomy term assignments (taxonomy name -> term slugs) */
	taxonomies?: Record<string, string[]>;

	/** Ordered byline credits for this entry */
	bylines?: SeedBylineCredit[];

	/** BCP 47 locale code. When omitted, defaults to defaultLocale. */
	locale?: string;

	/**
	 * Seed-local ID of the source content entry this translates.
	 * Must reference another entry's `id` in the same collection.
	 */
	translationOf?: string;
}

export interface SeedBylineCredit {
	/** Seed byline ID from root `bylines[]` */
	byline: string;
	roleLabel?: string;
}

/**
 * Options for applying a seed
 */
export interface SeedApplyOptions {
	/**
	 * Include sample data: content entries, bylines, and taxonomy terms
	 * (default: false). Schema and structure (collections, fields, taxonomy
	 * definitions, menus, settings, redirects, widget areas, sections) are
	 * always applied.
	 */
	includeContent?: boolean;

	/**
	 * How to handle conflicts (default: "skip"). Site settings are processed
	 * per key: "skip" creates only missing keys, "update" overwrites supplied
	 * keys, and "error" stops at the first existing key without rolling back
	 * keys created earlier in the seed.
	 */
	onConflict?: "skip" | "update" | "error";

	/** Base directory for $media.file paths not supplied in mediaFiles. Files must remain within it. */
	mediaBasePath?: string;

	/** Base64-encoded local files keyed by exact $media.file path, for runtimes without a filesystem. */
	mediaFiles?: Record<string, string>;

	/**
	 * Storage adapter for media uploads.
	 * Required if seed contains $media references with URLs or local files.
	 */
	storage?: Storage;

	/**
	 * Skip downloading and storing media for $media references. Local files resolve to null.
	 *
	 * When true, URL references are resolved to a MediaValue
	 * that uses the original external URL directly as the `src`,
	 * with provider set to "external". No storage adapter is needed.
	 *
	 * Useful for playground/demo environments where media storage
	 * is unavailable or undesirable.
	 */
	skipMediaDownload?: boolean;
}

/**
 * Result of applying a seed
 */
export interface SeedApplyResult {
	blockTypes: { created: number; skipped: number; updated: number };
	collections: { created: number; skipped: number; updated: number };
	fields: { created: number; skipped: number; updated: number };
	relations: { created: number; skipped: number; updated: number };
	taxonomies: { created: number; skipped: number; terms: number };
	bylines: { created: number; skipped: number; updated: number };
	menus: { created: number; items: number };
	redirects: { created: number; skipped: number; updated: number };
	widgetAreas: { created: number; widgets: number };
	sections: { created: number; skipped: number; updated: number };
	settings: { applied: number };
	content: { created: number; skipped: number; updated: number };
	media: { created: number; skipped: number };
}

/**
 * Validation result
 */
export interface ValidationResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
}

/**
 * Media queue item for background download
 */
export interface MediaQueueItem {
	url: string;
	targetMediaId: string;
	alt?: string;
	filename?: string;
}

/**
 * $media reference in seed content
 *
 * Use this syntax in seed files to import media from URLs:
 * ```json
 * {
 *   "featured_image": {
 *     "$media": {
 *       "url": "https://images.unsplash.com/photo-xxx",
 *       "alt": "Description of the image",
 *       "filename": "my-image.jpg"
 *     }
 *   }
 * }
 * ```
 *
 * The seed engine will:
 * 1. Download the URL, use mediaFiles, or read a local file relative to mediaBasePath
 * 2. Upload it to the configured storage
 * 3. Create a media record in the database
 * 4. Replace the $media object with the proper field value
 */
export interface SeedMediaReference {
	$media: (
		| { /** URL to download the media from */ url: string; file?: null }
		| { /** Local file relative to mediaBasePath */ file: string; url?: null }
	) & {
		/** Alt text for the image */
		alt?: string;
		/** Custom filename (defaults to the source basename or generated) */
		filename?: string;
		/** Caption for this content use */
		caption?: string;
		/** Default caption stored on the library media record */
		libraryCaption?: string | null;
	};
	/** Image shown in a dark color scheme, resolved the same way as the primary */
	darkVariant?: SeedMediaReference;
}
