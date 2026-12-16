/**
 * Route Injection
 *
 * Defines and injects all EmDash routes into the Astro application.
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { routeArtifactName } from "./route-naming.js";

const TS_EXT = /\.tsx?$/;

/**
 * Resolve path to a route file in the package
 * Uses Node.js APIs - only call at build time
 */
function resolveRoute(route: string): string {
	// Lazy initialization to avoid running Node.js code at import time
	// This prevents issues when the module is bundled for Cloudflare Workers
	const require = createRequire(import.meta.url);
	const __dirname = dirname(fileURLToPath(import.meta.url));

	// .astro routes ship as source (the consumer's Astro build processes them);
	// .ts/.tsx routes are compiled, exported extensionless via emdash/internal/routes/*.
	const isAstro = route.endsWith(".astro");
	const specifier = isAstro ? route : routeArtifactName(route.replace(TS_EXT, ""));

	try {
		// Try to resolve as package export
		return require.resolve(`emdash/internal/routes/${specifier}`);
	} catch {
		// Fallback for development (e.g. dist not yet built).
		return isAstro
			? resolve(__dirname, "../routes", route)
			: resolve(__dirname, "../routes", `${specifier}.mjs`);
	}
}

/** Route injection function type */
type InjectRoute = (route: { pattern: string; entrypoint: string }) => void;

interface InjectCoreRoutesOptions {
	srcDir?: URL;
	/** Development-only routes are injected only for `dev`. */
	command?: "dev" | "build" | "preview" | "sync";
	cloudflareDevScheduler?: boolean;
	/** Injects the deprecated marketplace browse, install, icon and thumbnail routes. */
	marketplace?: boolean;
	/** An `auth` descriptor is configured, so sign-in happens outside EmDash. */
	externalAuth?: boolean;
}

export interface InjectRoutesOptions extends InjectCoreRoutesOptions {
	authProviders?: Array<{ routes?: Array<{ pattern: string; entrypoint: string }> }>;
	mcp?: boolean;
}

/**
 * Injects every EmDash route that applies to the configuration, in
 * resolution order.
 */
export function injectRoutes(injectRoute: InjectRoute, options: InjectRoutesOptions): void {
	injectCoreRoutes(injectRoute, options);
	if (options.authProviders?.length) {
		injectAuthProviderRoutes(injectRoute, options.authProviders);
	}
	if (!options.externalAuth) {
		injectBuiltinAuthRoutes(injectRoute);
	}
	if (options.mcp !== false) {
		injectMcpRoute(injectRoute);
	}
}

const ROUTE_OVERRIDE_EXTENSIONS = [
	".astro",
	".js",
	".ts",
	".jsx",
	".tsx",
	".mjs",
	".mts",
	".md",
	".mdx",
	".html",
];

/**
 * Detect whether the host site defines its own root-level public route file.
 */
export function hasUserDefinedPublicRoute(srcDir: URL, basename: string): boolean {
	const srcDirPath = fileURLToPath(srcDir);
	return ROUTE_OVERRIDE_EXTENSIONS.some(
		(extension) =>
			existsSync(resolve(srcDirPath, "pages", `${basename}${extension}`)) ||
			existsSync(resolve(srcDirPath, "pages", basename, `index${extension}`)),
	);
}

/**
 * Injects all core EmDash routes.
 */
export function injectCoreRoutes(
	injectRoute: InjectRoute,
	options: InjectCoreRoutesOptions = {},
): void {
	// Inject admin shell route
	injectRoute({
		pattern: "/_emdash/admin/[...path]",
		entrypoint: resolveRoute("admin.astro"),
	});

	// Inject API routes
	injectRoute({
		pattern: "/_emdash/api/manifest",
		entrypoint: resolveRoute("api/manifest.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/health",
		entrypoint: resolveRoute("api/health.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/openapi.json",
		entrypoint: resolveRoute("api/openapi.json.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/visual-editing/action-token",
		entrypoint: resolveRoute("api/visual-editing/action-token.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/visual-editing/toolbar-labels",
		entrypoint: resolveRoute("api/visual-editing/toolbar-labels.ts"),
	});

	injectRoute({
		pattern: "/_emdash/visual-editing/comments",
		entrypoint: resolveRoute("visual-editing-comments.astro"),
	});

	injectRoute({
		pattern: "/_emdash/api/visual-editing/content/[collection]/[id]/publish",
		entrypoint: resolveRoute("api/visual-editing/content/[collection]/[id]/publish.ts"),
	});

	// Auth mode endpoint (public — used by the login page to pick the right UI)
	injectRoute({
		pattern: "/_emdash/api/auth/mode",
		entrypoint: resolveRoute("api/auth/mode.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/dashboard",
		entrypoint: resolveRoute("api/dashboard.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/calendar",
		entrypoint: resolveRoute("api/calendar.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/scheduled-policy-rejections/[collection]/[id]",
		entrypoint: resolveRoute("api/admin/scheduled-policy-rejections/[collection]/[id].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]",
		entrypoint: resolveRoute("api/content/[collection]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]",
		entrypoint: resolveRoute("api/content/[collection]/[id].ts"),
	});

	injectRoute({
		pattern:
			"/_emdash/api/content/[collection]/[id]/plugin-extensions/[pluginId]/[kind]/[extensionId]",
		entrypoint: resolveRoute(
			"api/content/[collection]/[id]/plugin-extensions/[pluginId]/[kind]/[extensionId].ts",
		),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/revisions",
		entrypoint: resolveRoute("api/content/[collection]/[id]/revisions.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/revisions/editors",
		entrypoint: resolveRoute("api/content/[collection]/[id]/revisions/editors.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/preview-url",
		entrypoint: resolveRoute("api/content/[collection]/[id]/preview-url.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/preview-links",
		entrypoint: resolveRoute("api/content/[collection]/[id]/preview-links/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/preview-links/revoke",
		entrypoint: resolveRoute("api/content/[collection]/[id]/preview-links/revoke.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/preview-links",
		entrypoint: resolveRoute("api/preview-links/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/preview-links/revoke",
		entrypoint: resolveRoute("api/preview-links/revoke.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/preview-links/[linkId]",
		entrypoint: resolveRoute("api/preview-links/[linkId].ts"),
	});

	// Content authors (for the admin author filter)
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/authors",
		entrypoint: resolveRoute("api/content/[collection]/authors.ts"),
	});

	// Trash/restore routes
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/trash",
		entrypoint: resolveRoute("api/content/[collection]/trash.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/restore",
		entrypoint: resolveRoute("api/content/[collection]/[id]/restore.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/permanent",
		entrypoint: resolveRoute("api/content/[collection]/[id]/permanent.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/duplicate",
		entrypoint: resolveRoute("api/content/[collection]/[id]/duplicate.ts"),
	});

	// Publishing routes
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/publish",
		entrypoint: resolveRoute("api/content/[collection]/[id]/publish.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/unpublish",
		entrypoint: resolveRoute("api/content/[collection]/[id]/unpublish.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/discard-draft",
		entrypoint: resolveRoute("api/content/[collection]/[id]/discard-draft.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/compare",
		entrypoint: resolveRoute("api/content/[collection]/[id]/compare.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/lock",
		entrypoint: resolveRoute("api/content/[collection]/[id]/lock.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/room",
		entrypoint: resolveRoute("api/content/[collection]/[id]/room.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads",
		entrypoint: resolveRoute("api/content/[collection]/[id]/threads/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads/anchors",
		entrypoint: resolveRoute("api/content/[collection]/[id]/threads/anchors.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads/mentionable",
		entrypoint: resolveRoute("api/content/[collection]/[id]/threads/mentionable.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads/[threadId]",
		entrypoint: resolveRoute("api/content/[collection]/[id]/threads/[threadId]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads/[threadId]/comments",
		entrypoint: resolveRoute("api/content/[collection]/[id]/threads/[threadId]/comments/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/threads/[threadId]/comments/[commentId]",
		entrypoint: resolveRoute(
			"api/content/[collection]/[id]/threads/[threadId]/comments/[commentId].ts",
		),
	});

	// i18n translation routes
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/translations",
		entrypoint: resolveRoute("api/content/[collection]/[id]/translations.ts"),
	});

	// Scheduled publishing routes
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/schedule",
		entrypoint: resolveRoute("api/content/[collection]/[id]/schedule.ts"),
	});

	// Reference field edge routes (children = parent side, parents = backlinks)
	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/references/[relation]/children",
		entrypoint: resolveRoute("api/content/[collection]/[id]/references/[relation]/children.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/references/[relation]/parents",
		entrypoint: resolveRoute("api/content/[collection]/[id]/references/[relation]/parents.ts"),
	});

	// Revision management routes (for restore, etc.)
	injectRoute({
		pattern: "/_emdash/api/revisions/[revisionId]",
		entrypoint: resolveRoute("api/revisions/[revisionId]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/revisions/[revisionId]/restore",
		entrypoint: resolveRoute("api/revisions/[revisionId]/restore.ts"),
	});

	// Media API routes
	injectRoute({
		pattern: "/_emdash/api/media",
		entrypoint: resolveRoute("api/media.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/upload-url",
		entrypoint: resolveRoute("api/media/upload-url.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/file/[...key]",
		entrypoint: resolveRoute("api/media/file/[...key].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/asset/[id]/[filename]",
		entrypoint: resolveRoute("api/media/asset/[id]/[filename].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/folders",
		entrypoint: resolveRoute("api/media/folders/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/folders/[id]",
		entrypoint: resolveRoute("api/media/folders/[id].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/[id]",
		entrypoint: resolveRoute("api/media/[id].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/[id]/usage",
		entrypoint: resolveRoute("api/media/[id]/usage.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/[id]/confirm",
		entrypoint: resolveRoute("api/media/[id]/confirm.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/[id]/upload",
		entrypoint: resolveRoute("api/media/[id]/upload.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/[id]/replace",
		entrypoint: resolveRoute("api/media/[id]/replace.ts"),
	});

	// Media provider routes
	injectRoute({
		pattern: "/_emdash/api/media/providers",
		entrypoint: resolveRoute("api/media/providers/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/providers/[providerId]",
		entrypoint: resolveRoute("api/media/providers/[providerId]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/media/providers/[providerId]/[itemId]",
		entrypoint: resolveRoute("api/media/providers/[providerId]/[itemId].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/repair",
		entrypoint: resolveRoute("api/admin/media-usage/repair.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/work",
		entrypoint: resolveRoute("api/admin/media-usage/work/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/work/retry",
		entrypoint: resolveRoute("api/admin/media-usage/work/retry.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/activation",
		entrypoint: resolveRoute("api/admin/media-usage/activation.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/progress",
		entrypoint: resolveRoute("api/admin/media-usage/progress.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/collection-deletions",
		entrypoint: resolveRoute("api/admin/media-usage/collection-deletions/index.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/admin/media-usage/collection-deletions/retry",
		entrypoint: resolveRoute("api/admin/media-usage/collection-deletions/retry.ts"),
	});

	// Import API routes
	injectRoute({
		pattern: "/_emdash/api/import/probe",
		entrypoint: resolveRoute("api/import/probe.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress/analyze",
		entrypoint: resolveRoute("api/import/wordpress/analyze.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress/prepare",
		entrypoint: resolveRoute("api/import/wordpress/prepare.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress/execute",
		entrypoint: resolveRoute("api/import/wordpress/execute.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress/media",
		entrypoint: resolveRoute("api/import/wordpress/media.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress/rewrite-urls",
		entrypoint: resolveRoute("api/import/wordpress/rewrite-urls.ts"),
	});

	// WordPress Plugin (EmDash Exporter) direct import routes
	injectRoute({
		pattern: "/_emdash/api/import/wordpress-plugin/analyze",
		entrypoint: resolveRoute("api/import/wordpress-plugin/analyze.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress-plugin/execute",
		entrypoint: resolveRoute("api/import/wordpress-plugin/execute.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/import/wordpress-plugin/callback",
		entrypoint: resolveRoute("api/import/wordpress-plugin/callback.ts"),
	});

	// Schema API routes
	injectRoute({
		pattern: "/_emdash/api/schema",
		entrypoint: resolveRoute("api/schema/index.ts"),
	});

	if (options.command === "dev") {
		injectRoute({
			pattern: "/_emdash/api/typegen",
			entrypoint: resolveRoute("api/typegen.ts"),
		});
	}

	injectRoute({
		pattern: "/_emdash/api/schema/collections",
		entrypoint: resolveRoute("api/schema/collections/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/block-types",
		entrypoint: resolveRoute("api/schema/block-types/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/block-types/[slug]/versions/[version]/activate",
		entrypoint: resolveRoute("api/schema/block-types/[slug]/versions/[version]/activate.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/block-types/[slug]",
		entrypoint: resolveRoute("api/schema/block-types/[slug]/index.ts"),
	});

	// Order matters: the static `reorder` route must precede the dynamic
	// `[slug]` route so Astro's resolver dispatches POST
	// /schema/collections/reorder to the reorder handler instead of treating
	// "reorder" as a collection slug.
	injectRoute({
		pattern: "/_emdash/api/schema/collections/reorder",
		entrypoint: resolveRoute("api/schema/collections/reorder.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/collections/[slug]",
		entrypoint: resolveRoute("api/schema/collections/[slug]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/collections/[slug]/fields",
		entrypoint: resolveRoute("api/schema/collections/[slug]/fields/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/collections/[slug]/fields/reorder",
		entrypoint: resolveRoute("api/schema/collections/[slug]/fields/reorder.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/collections/[slug]/fields/[fieldSlug]",
		entrypoint: resolveRoute("api/schema/collections/[slug]/fields/[fieldSlug].ts"),
	});

	// Orphaned tables discovery
	injectRoute({
		pattern: "/_emdash/api/schema/orphans",
		entrypoint: resolveRoute("api/schema/orphans/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/schema/orphans/[slug]",
		entrypoint: resolveRoute("api/schema/orphans/[slug].ts"),
	});

	// Site settings route
	injectRoute({
		pattern: "/_emdash/api/settings",
		entrypoint: resolveRoute("api/settings.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/cache/invalidate",
		entrypoint: resolveRoute("api/settings/cache/invalidate.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/preview-links",
		entrypoint: resolveRoute("api/settings/preview-links.ts"),
	});

	// Email settings route
	injectRoute({
		pattern: "/_emdash/api/settings/email",
		entrypoint: resolveRoute("api/settings/email.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/domain",
		entrypoint: resolveRoute("api/settings/domain.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/domain/notify",
		entrypoint: resolveRoute("api/settings/domain-notify.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/site/domain-proof",
		entrypoint: resolveRoute("api/site/domain-proof.ts"),
	});

	// Backup routes
	injectRoute({
		pattern: "/_emdash/api/settings/backups",
		entrypoint: resolveRoute("api/settings/backups/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/backups/export",
		entrypoint: resolveRoute("api/settings/backups/export.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/backups/archives",
		entrypoint: resolveRoute("api/settings/backups/archives/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/settings/backups/archives/[name]",
		entrypoint: resolveRoute("api/settings/backups/archives/[name].ts"),
	});

	// Site transfer routes
	injectRoute({
		pattern: "/_emdash/api/admin/transfer/[...path]",
		entrypoint: resolveRoute("api/admin/transfer/[...path].ts"),
	});

	// Snapshot route (for DO preview database population)
	injectRoute({
		pattern: "/_emdash/api/snapshot",
		entrypoint: resolveRoute("api/snapshot.ts"),
	});

	// Taxonomy API routes
	injectRoute({
		pattern: "/_emdash/api/taxonomies",
		entrypoint: resolveRoute("api/taxonomies/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/bulk-tag",
		entrypoint: resolveRoute("api/taxonomies/bulk-tag.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]",
		entrypoint: resolveRoute("api/taxonomies/[name].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]/translations",
		entrypoint: resolveRoute("api/taxonomies/[name]/translations.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]/reorder",
		entrypoint: resolveRoute("api/taxonomies/[name]/reorder.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]/terms",
		entrypoint: resolveRoute("api/taxonomies/[name]/terms/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]/terms/[slug]",
		entrypoint: resolveRoute("api/taxonomies/[name]/terms/[slug].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/taxonomies/[name]/terms/[slug]/translations",
		entrypoint: resolveRoute("api/taxonomies/[name]/terms/[slug]/translations.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/content/[collection]/[id]/terms/[taxonomy]",
		entrypoint: resolveRoute("api/content/[collection]/[id]/terms/[taxonomy].ts"),
	});

	// Relation definition routes (reference field relations)
	injectRoute({
		pattern: "/_emdash/api/relations",
		entrypoint: resolveRoute("api/relations/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/relations/[id]",
		entrypoint: resolveRoute("api/relations/[id]/index.ts"),
	});

	// Plugin management routes (under /admin to avoid conflict with plugin API routes)
	injectRoute({
		pattern: "/_emdash/api/admin/plugins",
		entrypoint: resolveRoute("api/admin/plugins/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]",
		entrypoint: resolveRoute("api/admin/plugins/[id]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/enable",
		entrypoint: resolveRoute("api/admin/plugins/[id]/enable.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/disable",
		entrypoint: resolveRoute("api/admin/plugins/[id]/disable.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/mcp",
		entrypoint: resolveRoute("api/admin/plugins/[id]/mcp.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/settings",
		entrypoint: resolveRoute("api/admin/plugins/[id]/settings.ts"),
	});

	if (options.marketplace) {
		injectRoute({
			pattern: "/_emdash/api/admin/plugins/marketplace",
			entrypoint: resolveRoute("api/admin/plugins/marketplace/index.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/admin/plugins/marketplace/[id]",
			entrypoint: resolveRoute("api/admin/plugins/marketplace/[id]/index.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/admin/plugins/marketplace/[id]/icon",
			entrypoint: resolveRoute("api/admin/plugins/marketplace/[id]/icon.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/admin/plugins/marketplace/[id]/install",
			entrypoint: resolveRoute("api/admin/plugins/marketplace/[id]/install.ts"),
		});
	}

	// Experimental registry routes (see RFC 0001)
	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/install",
		entrypoint: resolveRoute("api/admin/plugins/registry/install.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/verify",
		entrypoint: resolveRoute("api/admin/plugins/registry/verify.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/artifact",
		entrypoint: resolveRoute("api/admin/plugins/registry/artifact.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/publisher-handle",
		entrypoint: resolveRoute("api/admin/plugins/registry/publisher-handle.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/[id]/update",
		entrypoint: resolveRoute("api/admin/plugins/registry/[id]/update.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/registry/[id]/uninstall",
		entrypoint: resolveRoute("api/admin/plugins/registry/[id]/uninstall.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/update",
		entrypoint: resolveRoute("api/admin/plugins/[id]/update.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/[id]/uninstall",
		entrypoint: resolveRoute("api/admin/plugins/[id]/uninstall.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/plugins/updates",
		entrypoint: resolveRoute("api/admin/plugins/updates.ts"),
	});

	// Core update notice
	injectRoute({
		pattern: "/_emdash/api/admin/core-update",
		entrypoint: resolveRoute("api/admin/core-update.ts"),
	});

	// Exclusive hooks admin routes
	injectRoute({
		pattern: "/_emdash/api/admin/hooks/exclusive",
		entrypoint: resolveRoute("api/admin/hooks/exclusive/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/hooks/exclusive/[hookName]",
		entrypoint: resolveRoute("api/admin/hooks/exclusive/[hookName].ts"),
	});

	if (options.marketplace) {
		injectRoute({
			pattern: "/_emdash/api/admin/themes/marketplace",
			entrypoint: resolveRoute("api/admin/themes/marketplace/index.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/admin/themes/marketplace/[id]",
			entrypoint: resolveRoute("api/admin/themes/marketplace/[id]/index.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/admin/themes/marketplace/[id]/thumbnail",
			entrypoint: resolveRoute("api/admin/themes/marketplace/[id]/thumbnail.ts"),
		});
	}

	// Theme preview signing (local, not proxied)
	injectRoute({
		pattern: "/_emdash/api/themes/preview",
		entrypoint: resolveRoute("api/themes/preview.ts"),
	});

	// User management routes
	injectRoute({
		pattern: "/_emdash/api/admin/users",
		entrypoint: resolveRoute("api/admin/users/index.ts"),
	});

	// Bylines routes
	injectRoute({
		pattern: "/_emdash/api/admin/bylines",
		entrypoint: resolveRoute("api/admin/bylines/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/bylines/[id]",
		entrypoint: resolveRoute("api/admin/bylines/[id]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/bylines/[id]/translations",
		entrypoint: resolveRoute("api/admin/bylines/[id]/translations.ts"),
	});

	// Byline custom-field schema routes (Discussion #1174, Phase 4).
	// Order matters: the static `reorder` route must precede the dynamic
	// `[slug]` route so Astro's resolver dispatches POST /byline-fields/reorder
	// to the reorder handler instead of treating "reorder" as a slug. The
	// `reorder` slug is also reserved at the data layer
	// (RESERVED_BYLINE_FIELD_SLUGS) so the registry rejects field creation
	// with that name — defence in depth.
	injectRoute({
		pattern: "/_emdash/api/admin/byline-fields",
		entrypoint: resolveRoute("api/admin/byline-fields/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/byline-fields/reorder",
		entrypoint: resolveRoute("api/admin/byline-fields/reorder.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/byline-fields/[slug]",
		entrypoint: resolveRoute("api/admin/byline-fields/[slug].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/byline-fields/[slug]/usage",
		entrypoint: resolveRoute("api/admin/byline-fields/[slug]/usage.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/users/[id]",
		entrypoint: resolveRoute("api/admin/users/[id]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/users/[id]/disable",
		entrypoint: resolveRoute("api/admin/users/[id]/disable.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/users/[id]/enable",
		entrypoint: resolveRoute("api/admin/users/[id]/enable.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/users/[id]/send-recovery",
		entrypoint: resolveRoute("api/admin/users/[id]/send-recovery.ts"),
	});

	// API token admin routes
	injectRoute({
		pattern: "/_emdash/api/admin/api-tokens",
		entrypoint: resolveRoute("api/admin/api-tokens/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/api-tokens/[id]",
		entrypoint: resolveRoute("api/admin/api-tokens/[id].ts"),
	});

	// OAuth client admin routes
	injectRoute({
		pattern: "/_emdash/api/admin/oauth-clients",
		entrypoint: resolveRoute("api/admin/oauth-clients/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/oauth-clients/[id]",
		entrypoint: resolveRoute("api/admin/oauth-clients/[id].ts"),
	});

	// OAuth Device Flow routes
	injectRoute({
		pattern: "/_emdash/api/oauth/device/code",
		entrypoint: resolveRoute("api/oauth/device/code.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/oauth/device/token",
		entrypoint: resolveRoute("api/oauth/device/token.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/oauth/device/authorize",
		entrypoint: resolveRoute("api/oauth/device/authorize.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/oauth/token/refresh",
		entrypoint: resolveRoute("api/oauth/token/refresh.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/oauth/token/revoke",
		entrypoint: resolveRoute("api/oauth/token/revoke.ts"),
	});

	// Auth discovery endpoint
	injectRoute({
		pattern: "/_emdash/.well-known/auth",
		entrypoint: resolveRoute("api/well-known/auth.ts"),
	});

	// OAuth 2.1 Authorization Code flow routes
	injectRoute({
		pattern: "/_emdash/api/oauth/token",
		entrypoint: resolveRoute("api/oauth/token.ts"),
	});

	injectRoute({
		pattern: "/_emdash/oauth/authorize",
		entrypoint: resolveRoute("api/oauth/authorize.ts"),
	});

	injectRoute({
		pattern: "/_emdash/oauth/authorize-guard",
		entrypoint: resolveRoute("api/oauth/authorize-guard.ts"),
	});

	// OAuth discovery endpoints (RFC 9728, RFC 8414)
	injectRoute({
		pattern: "/.well-known/oauth-protected-resource",
		entrypoint: resolveRoute("api/well-known/oauth-protected-resource.ts"),
	});

	injectRoute({
		pattern: "/.well-known/oauth-authorization-server/_emdash",
		entrypoint: resolveRoute("api/well-known/oauth-authorization-server.ts"),
	});

	// RFC 7591 Dynamic Client Registration
	injectRoute({
		pattern: "/_emdash/api/oauth/register",
		entrypoint: resolveRoute("api/oauth/register.ts"),
	});

	// Plugin-defined API routes
	// All plugin routes are handled by a single catch-all handler
	injectRoute({
		pattern: "/_emdash/api/plugins/[pluginId]/[...path]",
		entrypoint: resolveRoute("api/plugins/[pluginId]/[...path].ts"),
	});

	// Menu API routes
	injectRoute({
		pattern: "/_emdash/api/menus",
		entrypoint: resolveRoute("api/menus/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/menus/[name]",
		entrypoint: resolveRoute("api/menus/[name].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/menus/[name]/items",
		entrypoint: resolveRoute("api/menus/[name]/items.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/menus/[name]/items/[id]",
		entrypoint: resolveRoute("api/menus/[name]/items/[id].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/menus/[name]/reorder",
		entrypoint: resolveRoute("api/menus/[name]/reorder.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/menus/[name]/translations",
		entrypoint: resolveRoute("api/menus/[name]/translations.ts"),
	});

	// Widget area routes
	injectRoute({
		pattern: "/_emdash/api/widget-areas",
		entrypoint: resolveRoute("api/widget-areas/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/widget-components",
		entrypoint: resolveRoute("api/widget-components.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/widget-areas/[name]",
		entrypoint: resolveRoute("api/widget-areas/[name].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/widget-areas/[name]/widgets",
		entrypoint: resolveRoute("api/widget-areas/[name]/widgets.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/widget-areas/[name]/widgets/[id]",
		entrypoint: resolveRoute("api/widget-areas/[name]/widgets/[id].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/widget-areas/[name]/reorder",
		entrypoint: resolveRoute("api/widget-areas/[name]/reorder.ts"),
	});

	// Section routes
	injectRoute({
		pattern: "/_emdash/api/sections",
		entrypoint: resolveRoute("api/sections/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/sections/[slug]",
		entrypoint: resolveRoute("api/sections/[slug].ts"),
	});

	// Redirect routes
	injectRoute({
		pattern: "/_emdash/api/redirects",
		entrypoint: resolveRoute("api/redirects/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/redirects/404s/summary",
		entrypoint: resolveRoute("api/redirects/404s/summary.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/redirects/404s",
		entrypoint: resolveRoute("api/redirects/404s/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/redirects/[id]",
		entrypoint: resolveRoute("api/redirects/[id].ts"),
	});

	// Search routes
	injectRoute({
		pattern: "/_emdash/api/search",
		entrypoint: resolveRoute("api/search/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/search/suggest",
		entrypoint: resolveRoute("api/search/suggest.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/search/stats",
		entrypoint: resolveRoute("api/search/stats.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/search/rebuild",
		entrypoint: resolveRoute("api/search/rebuild.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/search/enable",
		entrypoint: resolveRoute("api/search/enable.ts"),
	});

	// Comment routes (public)
	injectRoute({
		pattern: "/_emdash/api/comments/[collection]/[contentId]",
		entrypoint: resolveRoute("api/comments/[collection]/[contentId]/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/comments/[collection]/[contentId]/reactions",
		entrypoint: resolveRoute("api/comments/[collection]/[contentId]/reactions.ts"),
	});

	// Comment routes (admin)
	injectRoute({
		pattern: "/_emdash/api/admin/comments",
		entrypoint: resolveRoute("api/admin/comments/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/comments/counts",
		entrypoint: resolveRoute("api/admin/comments/counts.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/comments/bulk",
		entrypoint: resolveRoute("api/admin/comments/bulk.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/comments/[id]/status",
		entrypoint: resolveRoute("api/admin/comments/[id]/status.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/comments/[id]",
		entrypoint: resolveRoute("api/admin/comments/[id].ts"),
	});

	// SEO routes (public, at site root)
	if (!options.srcDir || !hasUserDefinedPublicRoute(options.srcDir, "sitemap.xml")) {
		injectRoute({
			pattern: "/sitemap.xml",
			entrypoint: resolveRoute("sitemap.xml.ts"),
		});
	}

	if (!options.srcDir || !hasUserDefinedPublicRoute(options.srcDir, "sitemap-[collection].xml")) {
		injectRoute({
			pattern: "/sitemap-[collection].xml",
			entrypoint: resolveRoute("sitemap-[collection].xml.ts"),
		});
	}

	if (!options.srcDir || !hasUserDefinedPublicRoute(options.srcDir, "robots.txt")) {
		injectRoute({
			pattern: "/robots.txt",
			entrypoint: resolveRoute("robots.txt.ts"),
		});
	}

	// Setup wizard API routes
	injectRoute({
		pattern: "/_emdash/api/setup/status",
		entrypoint: resolveRoute("api/setup/status.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/setup",
		entrypoint: resolveRoute("api/setup/index.ts"),
	});

	// Passkey admin creation. With an external auth provider the first
	// identity it verifies becomes the admin, but `astro dev` falls back to
	// passkey auth.
	if (!options.externalAuth || options.command === "dev") {
		injectRoute({
			pattern: "/_emdash/api/setup/admin",
			entrypoint: resolveRoute("api/setup/admin.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/setup/admin/verify",
			entrypoint: resolveRoute("api/setup/admin-verify.ts"),
		});
	}

	if (options.command === "dev") {
		injectRoute({
			pattern: "/_emdash/api/setup/dev-bypass",
			entrypoint: resolveRoute("api/setup/dev-bypass.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/auth/dev-bypass",
			entrypoint: resolveRoute("api/auth/dev-bypass.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/setup/dev-reset",
			entrypoint: resolveRoute("api/setup/dev-reset.ts"),
		});

		injectRoute({
			pattern: "/_emdash/api/dev/emails",
			entrypoint: resolveRoute("api/dev/emails.ts"),
		});
	}

	if (options.cloudflareDevScheduler) {
		injectRoute({
			pattern: "/_emdash/api/dev/scheduled-tasks",
			entrypoint: resolveRoute("api/dev/scheduled-tasks.ts"),
		});
	}

	// Current user endpoint (always available)
	injectRoute({
		pattern: "/_emdash/api/auth/me",
		entrypoint: resolveRoute("api/auth/me.ts"),
	});

	// Logout is always available (though behavior differs by auth mode)
	injectRoute({
		pattern: "/_emdash/api/auth/logout",
		entrypoint: resolveRoute("api/auth/logout.ts"),
	});
}

/**
 * Injects the MCP (Model Context Protocol) server route.
 * Only injected when `mcp: true` is set in the EmDash config.
 */
export function injectMcpRoute(injectRoute: InjectRoute): void {
	injectRoute({
		pattern: "/_emdash/api/mcp",
		entrypoint: resolveRoute("api/mcp.ts"),
	});
}

/**
 * Injects routes from pluggable auth providers.
 *
 * Each provider declares the routes it needs in its `AuthProviderDescriptor.routes` array.
 * Routes are injected at build time so Vite can bundle them.
 */
export function injectAuthProviderRoutes(
	injectRoute: InjectRoute,
	providers: Array<{ routes?: Array<{ pattern: string; entrypoint: string }> }>,
): void {
	for (const provider of providers) {
		if (provider.routes) {
			for (const route of provider.routes) {
				injectRoute({
					pattern: route.pattern,
					entrypoint: route.entrypoint,
				});
			}
		}
	}
}

/**
 * Injects passkey/oauth/magic-link auth routes.
 * Only used when NOT using external auth.
 */
export function injectBuiltinAuthRoutes(injectRoute: InjectRoute): void {
	// Passkey authentication routes
	injectRoute({
		pattern: "/_emdash/api/auth/passkey/options",
		entrypoint: resolveRoute("api/auth/passkey/options.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/passkey/verify",
		entrypoint: resolveRoute("api/auth/passkey/verify.ts"),
	});

	// Passkey management routes (authenticated users)
	injectRoute({
		pattern: "/_emdash/api/auth/passkey",
		entrypoint: resolveRoute("api/auth/passkey/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/passkey/register/options",
		entrypoint: resolveRoute("api/auth/passkey/register/options.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/passkey/register/verify",
		entrypoint: resolveRoute("api/auth/passkey/register/verify.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/passkey/[id]",
		entrypoint: resolveRoute("api/auth/passkey/[id].ts"),
	});

	// Invite routes
	injectRoute({
		pattern: "/_emdash/api/auth/invite",
		entrypoint: resolveRoute("api/auth/invite/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/invite/accept",
		entrypoint: resolveRoute("api/auth/invite/accept.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/invite/complete",
		entrypoint: resolveRoute("api/auth/invite/complete.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/invite/register-options",
		entrypoint: resolveRoute("api/auth/invite/register-options.ts"),
	});

	// Magic link routes
	injectRoute({
		pattern: "/_emdash/api/auth/magic-link/send",
		entrypoint: resolveRoute("api/auth/magic-link/send.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/magic-link/verify",
		entrypoint: resolveRoute("api/auth/magic-link/verify.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/handover",
		entrypoint: resolveRoute("api/auth/handover.ts"),
	});

	// OAuth routes
	injectRoute({
		pattern: "/_emdash/api/auth/oauth/[provider]",
		entrypoint: resolveRoute("api/auth/oauth/[provider].ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/oauth/[provider]/callback",
		entrypoint: resolveRoute("api/auth/oauth/[provider]/callback.ts"),
	});

	// Self-signup routes
	injectRoute({
		pattern: "/_emdash/api/auth/signup/request",
		entrypoint: resolveRoute("api/auth/signup/request.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/signup/verify",
		entrypoint: resolveRoute("api/auth/signup/verify.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/auth/signup/register-options",
		entrypoint: resolveRoute("api/auth/signup/register-options.ts"),
	});
	injectRoute({
		pattern: "/_emdash/api/auth/signup/complete",
		entrypoint: resolveRoute("api/auth/signup/complete.ts"),
	});

	// Allowed domains admin routes (only relevant for passkey mode)
	injectRoute({
		pattern: "/_emdash/api/admin/allowed-domains",
		entrypoint: resolveRoute("api/admin/allowed-domains/index.ts"),
	});

	injectRoute({
		pattern: "/_emdash/api/admin/allowed-domains/[domain]",
		entrypoint: resolveRoute("api/admin/allowed-domains/[domain].ts"),
	});
}
