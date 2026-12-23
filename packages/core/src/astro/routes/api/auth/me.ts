/**
 * GET /_emdash/api/auth/me
 *
 * Returns the current authenticated user's info, welcome state, and personal
 * sidebar layout.
 */

import type { APIRoute } from "astro";

export const prerender = false;

import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody, validate } from "#api/parse.js";
import { adminLayoutSchema, authMeActionBody, setAdminLayoutBody } from "#api/schemas.js";
import { UserRepository } from "#db/repositories/user.js";

import { normalizeProfileLinks } from "../../../../identity/links.js";
import { profileLinkListSchema } from "../../../../identity/schemas.js";
import type { ProfileLink } from "../../../../identity/types.js";
import { invalidateBylineObjectCache } from "../../../../object-cache/index.js";

export const GET: APIRoute = async ({ locals }) => {
	const { user, emdash } = locals;

	if (!user) {
		return apiError("NOT_AUTHENTICATED", "Not authenticated", 401);
	}

	let userData = user.data;
	let profileLinks: ProfileLink[] | null = null;
	if (emdash?.db) {
		try {
			const persistedUser = await new UserRepository(emdash.db).findById(user.id);
			if (persistedUser) {
				userData = persistedUser.data;
				profileLinks = persistedUser.profileLinks;
			}
		} catch (error) {
			if (locals.__playgroundDb) {
				return handleError(error, "Failed to fetch current user", "CURRENT_USER_ERROR");
			}
		}
	}

	// Check if this is the user's first login (for welcome modal).
	// The flag is persisted in the user's `data` JSON column so it survives
	// session expiry / rotation.
	const isFirstLogin = !userData?.welcomeDismissed;
	const adminLayout = adminLayoutSchema.safeParse(userData?.adminLayout);

	// Return safe user info (no sensitive data)
	return apiSuccess({
		id: user.id,
		email: user.email,
		name: user.name,
		role: user.role,
		avatarUrl: user.avatarUrl,
		isFirstLogin,
		adminLayout: adminLayout.success ? adminLayout.data : null,
		profileLinks: profileLinks ?? [],
	});
};

/**
 * POST /_emdash/api/auth/me
 *
 * - `{ action: "dismissWelcome" }` marks the welcome modal as seen.
 * - `{ action: "setAdminLayout", adminLayout }` replaces the personal sidebar
 *   layout, or removes it when `adminLayout` is `null`.
 * - `{ action: "setProfileLinks", profileLinks }` updates the signed-in user's profile links.
 */
export const POST: APIRoute = async ({ request, locals }) => {
	const { user, emdash } = locals;

	if (!user) {
		return apiError("NOT_AUTHENTICATED", "Not authenticated", 401);
	}

	if (!emdash) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);

	const body = await parseBody(request, authMeActionBody);
	if (isParseError(body)) return body;

	const users = new UserRepository(emdash.db);

	switch (body.action) {
		case "dismissWelcome": {
			try {
				// Persist in the user's data column so it survives session expiry.
				await users.setDataKey(user.id, "welcomeDismissed", true);
				return apiSuccess({ success: true });
			} catch (error) {
				return handleError(error, "Failed to dismiss welcome", "WELCOME_DISMISS_ERROR");
			}
		}

		case "setAdminLayout": {
			const input = validate(setAdminLayoutBody, body);
			if (isParseError(input)) return input;
			try {
				if (input.adminLayout) {
					await users.setDataKey(user.id, "adminLayout", input.adminLayout);
				} else {
					await users.removeDataKey(user.id, "adminLayout");
				}
				return apiSuccess({ adminLayout: input.adminLayout });
			} catch (error) {
				return handleError(error, "Failed to save admin layout", "ADMIN_LAYOUT_SAVE_ERROR");
			}
		}

		case "setProfileLinks": {
			const parsedLinks = profileLinkListSchema.safeParse(body.profileLinks);
			if (!parsedLinks.success) {
				return apiError(
					"VALIDATION_ERROR",
					parsedLinks.error.issues[0]?.message ?? "Invalid profile links",
					400,
				);
			}
			try {
				const normalized = normalizeProfileLinks(parsedLinks.data);
				await users.update(user.id, { profileLinks: normalized });
				invalidateBylineObjectCache();
				return apiSuccess({ success: true, profileLinks: normalized });
			} catch (error) {
				return handleError(error, "Failed to update profile links", "PROFILE_LINKS_UPDATE_ERROR");
			}
		}

		default:
			return apiError("UNKNOWN_ACTION", "Unknown action", 400);
	}
};
