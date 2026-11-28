/**
 * POST /_emdash/api/setup
 *
 * Executes the setup wizard - applies seed file and marks setup complete
 */

import type { APIRoute } from "astro";
// @ts-ignore - virtual module
import { devServer } from "virtual:emdash/build";

export const prerender = false;

import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import { setupBody } from "#api/schemas.js";
import { applySiteSetup } from "#api/setup.js";
import { getConfiguredOrigin } from "#api/site-origin.js";
import { getAuthMode } from "#auth/mode.js";
import { OptionsRepository } from "#db/repositories/options.js";
import type { SeedApplyBudget } from "#seed/apply.js";
import { SeedValidationError } from "#seed/errors.js";
import { loadSeed, loadSeedMediaBasePath, loadSeedMediaFiles } from "#seed/load.js";

/**
 * What one setup request may spend on the seed before the rest continues in
 * the next request. Cloudflare Workers Free allows 1,000 calls to D1, KV and R2
 * and 50 external fetches per request. A `$media` download takes at least three
 * fetches (two DNS-over-HTTPS lookups in `ssrfSafeFetch`, then the file) and
 * three more per redirect. The margin covers a redirect per download, the entry
 * that crosses the budget with its images, the phases after content and the
 * object-cache writes at the end.
 */
const SEED_BUDGET_PER_REQUEST: SeedApplyBudget = { queries: 500, mediaDownloads: 5 };

export const POST: APIRoute = async ({ request, url, locals }) => {
	const { emdash } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		// Guard: reject if setup has already been completed.
		// The options table may not exist on first-ever setup (pre-migration),
		// so a query failure means setup hasn't run yet — allow it to proceed.
		try {
			const options = new OptionsRepository(emdash.db);
			const setupComplete = await options.get("emdash:setup_complete");

			if (setupComplete === true || setupComplete === "true") {
				return apiError("ALREADY_CONFIGURED", "Setup has already been completed", 409);
			}
		} catch {
			// Options table doesn't exist yet — first-ever setup, allow it
		}

		const configuredSiteUrl = getConfiguredOrigin(emdash.config);
		// oxlint-disable emdash/no-request-origin -- records the setup origin when none is configured, under the rules below
		const loopbackHost =
			url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
		// On Cloudflare's network a Worker only receives requests for hostnames bound
		// to it, each with an edge TLS certificate. `astro dev` runs in workerd
		// without that guarantee, so development keeps the loopback-only rule.
		const onCloudflareWorkers =
			typeof navigator !== "undefined" &&
			typeof navigator.userAgent === "string" &&
			navigator.userAgent.includes("Cloudflare-Workers");
		let requestOrigin: string | undefined;
		if (import.meta.env.DEV && devServer) {
			if (loopbackHost) requestOrigin = url.origin;
		} else if (onCloudflareWorkers) {
			requestOrigin = `https://${url.hostname}`;
		}
		// oxlint-enable emdash/no-request-origin
		const siteUrl = configuredSiteUrl ?? requestOrigin;
		if (!siteUrl) {
			return apiError(
				"SITE_URL_REQUIRED",
				"Set siteUrl or EMDASH_SITE_URL before running production setup",
				500,
			);
		}

		// Parse request body
		const body = await parseBody(request, setupBody);
		if (isParseError(body)) return body;

		// Load seed file (user seed or built-in default)
		const seed = await loadSeed();
		const mediaBasePath = await loadSeedMediaBasePath();
		const mediaFiles = await loadSeedMediaFiles();

		// On the loaded seed itself: the status route prefills the wizard from it.
		seed.settings = {
			...seed.settings,
			title: body.title,
			tagline: body.tagline,
		};

		const authMode = getAuthMode(emdash.config);
		const useExternalAuth = authMode.type === "external";

		const site = await applySiteSetup(emdash.db, {
			seed,
			mediaBasePath,
			mediaFiles,
			storage: emdash.storage,
			siteUrl,
			title: body.title,
			tagline: body.tagline,
			includeContent: body.includeContent,
			externalAuth: useExternalAuth,
			seedBudget: SEED_BUDGET_PER_REQUEST,
		});
		if (site.status === "invalid_seed") {
			return apiError("INVALID_SEED", `Invalid seed file: ${site.errors.join(", ")}`, 400);
		}
		if (site.status === "seed_failed") {
			if (site.error instanceof SeedValidationError) {
				return apiError("INVALID_SEED", site.error.message, 400);
			}
			return handleError(site.error, "Failed to apply seed", "SEED_ERROR");
		}
		if (site.stateFailure) {
			console.error("Failed to save setup state:", site.stateFailure.error);
			// Non-fatal - continue anyway
		}
		const { seed: result, seedComplete, seedProgress } = site;

		if (!seedComplete) {
			// The wizard posts again; items already created are skipped.
			return apiSuccess({
				success: true,
				setupComplete: false,
				seedComplete: false,
				seedProgress,
				result,
			});
		}

		// Return success with result
		return apiSuccess({
			success: true,
			// In external auth mode, setup is complete - redirect to admin
			setupComplete: useExternalAuth,
			seedComplete: true,
			result,
		});
	} catch (error) {
		return handleError(error, "Setup failed", "SETUP_ERROR");
	}
};
