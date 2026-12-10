/**
 * POST /_emdash/api/auth/logout
 *
 * Destroys the current session and logs the user out.
 */

import type { APIRoute } from "astro";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

export const prerender = false;

import { apiSuccess, handleError } from "#api/error.js";
import { isSafeRedirect } from "#api/redirect.js";
import { deleteUnprefixedSessionCookie } from "#auth/auth-cookie.js";

export const POST: APIRoute = async ({ session, url, cookies }) => {
	try {
		// Destroy session
		if (session) {
			session.destroy();
		}
		deleteUnprefixedSessionCookie(cookies, virtualConfig?.sessionCookieCarryOver);

		// Check for redirect parameter
		const redirect = url.searchParams.get("redirect");

		if (isSafeRedirect(redirect)) {
			return new Response(null, {
				status: 302,
				headers: { Location: redirect },
			});
		}

		return apiSuccess({
			success: true,
			message: "Logged out successfully",
		});
	} catch (error) {
		return handleError(error, "Logout failed", "LOGOUT_ERROR");
	}
};

// No GET handler — logout must be POST-only to prevent CSRF via link/img tags
