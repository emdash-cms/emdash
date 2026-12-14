/**
 * POST /_emdash/api/setup/admin/verify
 *
 * Complete admin creation by verifying the passkey registration
 */

import type { APIRoute } from "astro";

export const prerender = false;

import { secureCompare } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import { verifyRegistrationResponse, registerPasskey } from "@emdash-cms/auth/passkey";
// @ts-ignore - virtual module
import { devServer } from "virtual:emdash/build";

import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import { setupAdminVerifyBody } from "#api/schemas.js";
import { createFirstAdmin } from "#api/setup-complete.js";
import { getBrowserOrigin } from "#api/site-origin.js";
import { getSiteTitle } from "#api/site-title.js";
import { getConfiguredAllowedOrigins, validateAllowedOrigins } from "#auth/allowed-origins.js";
import { deleteAuthCookie, getAuthCookie, publicOriginIsHttps } from "#auth/auth-cookie.js";
import { createChallengeStore } from "#auth/challenge-store.js";
import { getAuthMode } from "#auth/mode.js";
import { getPasskeyConfig } from "#auth/passkey-config.js";
import { SETUP_NONCE_COOKIE } from "#auth/setup-nonce.js";
import { startUserSession } from "#auth/start-user-session.js";
import { OptionsRepository } from "#db/repositories/options.js";

import { sessionUnavailableError } from "../../../session-user.js";

export const POST: APIRoute = async ({ cookies, request, locals, session }) => {
	const { emdash } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	if (!(import.meta.env.DEV && devServer) && getAuthMode(emdash.config).type === "external") {
		return apiError("NOT_SUPPORTED", "Users sign in through an external provider", 400);
	}
	if (!session) return sessionUnavailableError();

	try {
		// Check if setup is already complete
		const options = new OptionsRepository(emdash.db);
		const setupComplete = await options.get("emdash:setup_complete");
		const isComplete = setupComplete === true || setupComplete === "true";

		// Check if any users exist
		const adapter = createKyselyAdapter(emdash.db);
		const userCount = await adapter.countUsers();

		if (userCount > 0) {
			if (isComplete) {
				return apiError("SETUP_COMPLETE", "Setup already complete", 400);
			}
			return apiError("ADMIN_EXISTS", "Admin user already exists", 400);
		}

		// `setup_complete` with ZERO users is a recoverable half-state —
		// see the matching guard in ./admin.ts. The verify step must
		// accept it too, or the wizard dies between its two calls.

		// Get setup state
		const setupState = await options.get<{
			step?: string;
			email?: string;
			name?: string | null;
			nonce?: string;
		}>("emdash:setup_state");

		if (!setupState || setupState.step !== "admin") {
			return apiError("INVALID_STATE", "Invalid setup state. Please restart setup.", 400);
		}

		// Verify the session nonce. The cookie was minted by POST /setup/admin
		// and stored alongside setup_state; presenting a matching cookie is
		// proof that this verify call comes from the same browser that
		// started the admin step. Constant-time compare to avoid leaking the
		// stored value through timing.
		const cookieNonce = getAuthCookie(
			cookies,
			SETUP_NONCE_COOKIE,
			publicOriginIsHttps(new URL(request.url), emdash?.config),
		);
		if (!setupState.nonce || !cookieNonce || !secureCompare(cookieNonce, setupState.nonce)) {
			return apiError(
				"INVALID_STATE",
				"Setup session expired or tampered with. Please restart the admin step.",
				400,
			);
		}

		if (!setupState.email) {
			return apiError("INVALID_STATE", "Invalid setup state. Please restart setup.", 400);
		}

		// Parse request body
		const body = await parseBody(request, setupAdminVerifyBody);
		if (isParseError(body)) return body;

		// Get passkey config
		const url = new URL(request.url);
		const siteName = await getSiteTitle(options);
		const siteUrl = getBrowserOrigin(url, emdash?.config);
		const allowedOrigins = validateAllowedOrigins(
			siteUrl,
			getConfiguredAllowedOrigins(emdash?.config),
		);
		const passkeyConfig = getPasskeyConfig(url, siteName, siteUrl, allowedOrigins);

		// Verify the registration response
		const challengeStore = createChallengeStore(emdash.db);

		const verified = await verifyRegistrationResponse(
			passkeyConfig,
			body.credential,
			challengeStore,
		);

		const user = await createFirstAdmin(emdash.db, {
			email: setupState.email,
			name: setupState.name ?? null,
			emailVerified: true,
		});
		if (!user) {
			return apiError("ADMIN_EXISTS", "Admin user already exists", 400);
		}

		// Register the passkey
		await registerPasskey(adapter, user.id, verified, "Setup passkey");

		// Mark setup as complete
		await options.set("emdash:setup_complete", true);

		// Authenticate the newly created admin so the dashboard opens immediately.
		await startUserSession(emdash.db, session, user.id);

		// Clean up setup state and the session nonce cookie
		await options.delete("emdash:setup_state");
		deleteAuthCookie(cookies, SETUP_NONCE_COOKIE);

		return apiSuccess({
			success: true,
			user: {
				id: user.id,
				email: user.email,
				name: user.name,
				role: user.role,
			},
		});
	} catch (error) {
		return handleError(error, "Failed to verify admin setup", "SETUP_VERIFY_ERROR");
	}
};
