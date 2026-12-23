/**
 * Admin manifest endpoint - injected by EmDash integration
 *
 * GET /_emdash/api/manifest
 *
 * Returns the admin manifest with collection definitions and plugin info.
 * The manifest is generated from live database schema plus runtime plugin state.
 */

import type { APIRoute } from "astro";

import { apiSuccess, handleError } from "#api/error.js";
import { getBasePath } from "#api/public-url.js";
import { resolveSiteTitle } from "#api/site-title.js";
import { getAuthMode } from "#auth/mode.js";
import { MediaRepository } from "#db/repositories/media.js";

import { parseReadOnlyState, READ_ONLY_OPTION } from "../../../read-only.js";
import { COMMIT, VERSION } from "../../../version.js";
import type { EmDashManifest } from "../../types.js";

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
	const { emdash } = locals;

	try {
		// Manifest is built fresh from the live database per admin request.
		// `requestCached` inside `getManifest` dedupes if multiple consumers
		// share the request. Wrapped in try/catch so any future DB-touching
		// additions to `getManifest()` (plugin manifest loading, marketplace
		// lookup, etc.) return the standard error envelope rather than an
		// unstructured 500 — matches the pattern used by the WP execute
		// routes.
		const emdashManifest = emdash ? await emdash.getManifest() : null;

		// Determine auth mode from config
		const authMode = getAuthMode(emdash?.config);
		const providerManagedName =
			authMode.type === "external" &&
			!(
				typeof authMode.config === "object" &&
				authMode.config !== null &&
				"syncName" in authMode.config &&
				authMode.config.syncName === false
			);

		// Read admin branding from the per-request config plumbed through middleware
		// (same source admin.astro reads from). Reading from a build-time global
		// here was unreliable -- the virtual config module exports the config but
		// doesn't assign it to globalThis, so getStoredConfig() always returned
		// null and the React SPA never received custom logo/siteName/favicon.
		// See issue #835.
		let adminBranding = emdash?.config?.admin;
		let siteTitle: string | undefined;
		let siteTimezone = "UTC";
		let staging = false;
		let readOnly: EmDashManifest["readOnly"] = null;

		// Read the site timezone alongside the title fallback so datetime controls
		// and branding share one options query. When no build-time `admin.siteName`
		// is configured, brand the admin with
		// the site's own title so multi-site operators can tell backends apart
		// (WordPress-style: wp-admin always shows the site name). Precedence:
		// explicit `admin.siteName` → Site Title (Settings → General) → the title
		// captured by the setup wizard → the bundled "EmDash" default in the SPA.
		if (emdash?.db) {
			try {
				const rows = await emdash.db
					.selectFrom("options")
					.select(["name", "value"])
					.where("name", "in", [
						"site:title",
						"emdash:site_title",
						"site:timezone",
						"site:staging",
						"site:logo",
						READ_ONLY_OPTION,
					])
					.execute();
				const readOnlyState = parseReadOnlyState(
					rows.find((row) => row.name === READ_ONLY_OPTION)?.value,
				);
				if (readOnlyState) {
					readOnly = { message: readOnlyState.message, enabledAt: readOnlyState.enabledAt };
				}
				const titles = new Map<string, unknown>();
				for (const row of rows) {
					if (row.name !== READ_ONLY_OPTION) titles.set(row.name, JSON.parse(row.value));
				}
				const savedSiteTitle = titles.get("site:title");
				siteTitle =
					typeof savedSiteTitle === "string"
						? savedSiteTitle.trim() || undefined
						: resolveSiteTitle(undefined, titles.get("emdash:site_title"))?.trim() || undefined;
				const brandingSiteTitle = resolveSiteTitle(savedSiteTitle, titles.get("emdash:site_title"));
				const timezone = titles.get("site:timezone");
				siteTimezone = typeof timezone === "string" && timezone ? timezone : "UTC";
				staging = titles.get("site:staging") === true;
				if (!adminBranding?.siteName && brandingSiteTitle) {
					adminBranding = { ...adminBranding, siteName: brandingSiteTitle };
				}

				const siteLogo: unknown = titles.get("site:logo");
				if (
					!adminBranding?.logo &&
					typeof siteLogo === "object" &&
					siteLogo !== null &&
					"mediaId" in siteLogo &&
					typeof siteLogo.mediaId === "string"
				) {
					const media = await new MediaRepository(emdash.db).findById(siteLogo.mediaId);
					if (media) {
						adminBranding = {
							...adminBranding,
							logo: `/_emdash/api/media/file/${media.storageKey}`,
						};
					}
				}
			} catch {
				// options table may not exist yet (pre-setup) — keep the default.
			}
		}

		// Check if self-signup is enabled (any allowed domain with enabled = 1)
		// Only relevant for passkey auth — external auth providers handle their own signup
		let signupEnabled = false;
		if (emdash?.db && authMode.type === "passkey") {
			try {
				const { sql } = await import("kysely");
				const result = await sql<{ cnt: unknown }>`
					SELECT COUNT(*) as cnt FROM allowed_domains WHERE enabled = 1
				`.execute(emdash.db);
				signupEnabled = Number(result.rows[0]?.cnt ?? 0) > 0;
			} catch {
				// Table may not exist yet, that's fine
			}
		}

		const notFoundLog = emdash?.config?.notFoundLog !== false;

		const manifest: EmDashManifest = emdashManifest
			? {
					...emdashManifest,
					siteTitle,
					timezone: siteTimezone,
					staging,
					coEditing: Boolean(emdash?.rooms),
					notFoundLog,
					authMode: authMode.type === "external" ? authMode.providerType : "passkey",
					providerManagedName,
					signupEnabled,
					readOnly,
					admin: adminBranding,
				}
			: {
					version: VERSION,
					commit: COMMIT,
					hash: "default",
					collections: {},
					plugins: {},
					siteTitle,
					timezone: siteTimezone,
					staging,
					basePath: getBasePath(),
					notFoundLog,
					taxonomies: [],
					authMode: "passkey",
					providerManagedName,
					signupEnabled,
					readOnly,
					admin: adminBranding,
				};

		return apiSuccess(manifest);
	} catch (error) {
		return handleError(error, "Failed to build manifest", "MANIFEST_BUILD_ERROR");
	}
};
