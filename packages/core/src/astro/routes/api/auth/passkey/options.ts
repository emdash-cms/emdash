/**
 * POST /_emdash/api/auth/passkey/options
 *
 * Get authentication options for passkey login.
 *
 * Rate limited: 10 requests per minute per IP.
 */

import type { APIRoute } from "astro";

export const prerender = false;

import { generateAuthenticationOptions } from "@emdash-cms/auth/passkey";

import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseOptionalBody } from "#api/parse.js";
import { passkeyOptionsBody } from "#api/schemas.js";
import { getBrowserOrigin } from "#api/site-origin.js";
import { getSiteTitle } from "#api/site-title.js";
import { createChallengeStore, cleanupExpiredChallenges } from "#auth/challenge-store.js";
import { getPasskeyConfig } from "#auth/passkey-config.js";
import { checkRateLimit, getClientNetwork, rateLimitResponse } from "#auth/rate-limit.js";
import { getTrustedProxyHeaders } from "#auth/trusted-proxy.js";
import { OptionsRepository } from "#db/repositories/options.js";

import { after } from "../../../../../after.js";

export const POST: APIRoute = async ({ request, locals }) => {
	const { emdash } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		// Cleanup of expired challenges -- prevents accumulation
		after(async () => {
			try {
				await cleanupExpiredChallenges(emdash.db);
			} catch (error) {
				console.error("[passkey] failed to delete expired challenges:", error);
			}
		});

		// Parse body before rate limiting so malformed requests don't consume slots
		const body = await parseOptionalBody(request, passkeyOptionsBody, {});
		if (isParseError(body)) return body;

		// Rate limit: 10 requests per 60 seconds per IP
		const client = getClientNetwork(request, getTrustedProxyHeaders(emdash.config));
		const rateLimit = await checkRateLimit(emdash.db, client, "passkey/options", 10, 60);
		if (!rateLimit.allowed) {
			return rateLimitResponse(60);
		}

		// Get passkey config
		const url = new URL(request.url);
		const options = new OptionsRepository(emdash.db);
		const siteName = await getSiteTitle(options);
		const siteUrl = getBrowserOrigin(url, emdash?.config);
		const passkeyConfig = getPasskeyConfig(url, siteName, siteUrl);

		// Generate authentication options
		const challengeStore = createChallengeStore(emdash.db);
		// Never scope to the submitted email: allowCredentials would reveal whether the account exists.
		const authOptions = await generateAuthenticationOptions(passkeyConfig, [], challengeStore);

		return apiSuccess({
			success: true,
			options: authOptions,
		});
	} catch (error) {
		return handleError(error, "Failed to generate passkey options", "PASSKEY_OPTIONS_ERROR");
	}
};
