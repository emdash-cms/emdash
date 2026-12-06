/**
 * POST /_emdash/api/setup/dev-bypass
 * GET  /_emdash/api/setup/dev-bypass
 *
 * Development-only endpoint to bypass the setup wizard.
 * Creates a dev admin user and marks setup complete after runtime initialization.
 * Newly applied sample content has its Media Usage index prepared before redirecting.
 *
 * ONLY available under `astro dev`.
 *
 * Usage:
 * - GET with redirect: /_emdash/api/setup/dev-bypass?redirect=/_emdash/admin
 * - POST for API: Returns JSON with setup info
 * - ?content=0 (or ?content=false): apply schema/structure only, skipping
 *   sample content entries, bylines, and taxonomy terms
 *
 * For agent/browser testing, navigate to:
 *   /_emdash/api/setup/dev-bypass?redirect=/_emdash/admin
 */

import type { APIRoute } from "astro";

export const prerender = false;

import { ulid } from "ulidx";
// @ts-ignore - virtual module
import { devServer } from "virtual:emdash/build";

import { apiError, apiSuccess, handleError } from "#api/error.js";
import { escapeHtml } from "#api/escape.js";
import { deleteApiTokensByName, handleApiTokenCreate } from "#api/handlers/api-tokens.js";
import { getPublicOrigin } from "#api/public-url.js";
import { isSafeRedirect } from "#api/redirect.js";
import { OptionsRepository } from "#db/repositories/options.js";
import { repairContentMediaUsageCollection } from "#media/usage/content-repair.js";
import { applySeed } from "#seed/apply.js";
import { SeedValidationError } from "#seed/errors.js";
import { loadSeed, loadSeedMediaBasePath, loadSeedMediaFiles } from "#seed/load.js";
import { validateSeed } from "#seed/validate.js";

// RBAC role levels (matching @emdash-cms/auth)
const ROLE_ADMIN = 50;

const DEV_USER_EMAIL = "dev@emdash.local";
const DEV_USER_NAME = "Dev Admin";
const DEV_SITE_TITLE = "EmDash Dev Site";

async function handleDevBypass(context: Parameters<APIRoute>[0]): Promise<Response> {
	// CRITICAL: Only allow under `astro dev` (see auth/dev-bypass.ts)
	if (!import.meta.env.DEV || !devServer) {
		return apiError("FORBIDDEN", "Dev bypass is only available in development mode", 403);
	}

	const { locals, url, session } = context;
	const { emdash } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		// Apply seed (user seed or built-in default). `?content=0` (or `false`)
		// applies schema/structure only — no sample content, bylines, or terms.
		const contentParam = url.searchParams.get("content");
		const includeContent = contentParam !== "0" && contentParam !== "false";
		const seed = await loadSeed();
		const mediaBasePath = await loadSeedMediaBasePath();
		const mediaFiles = await loadSeedMediaFiles();
		const validation = validateSeed(seed, { validateContent: false });
		if (!validation.valid) {
			return apiError("INVALID_SEED", `Invalid seed file: ${validation.errors.join(", ")}`, 400);
		}
		const seedResult = await applySeed(emdash.db, seed, {
			includeContent,
			onConflict: "skip",
			mediaBasePath,
			mediaFiles,
			storage: emdash.storage ?? undefined,
		});
		console.log(
			`[setup-dev-bypass] Seed applied: ${seedResult.collections.created} collections, ${seedResult.fields.created} fields`,
		);
		if (includeContent && seedResult.content.created + seedResult.content.updated > 0) {
			for (const collectionSlug of Object.keys(seed.content ?? {})) {
				const repair = await repairContentMediaUsageCollection(emdash.db, {
					collectionSlug,
				});
				if (repair.status !== "complete") {
					throw new Error(`Seeded Media Usage indexing failed for ${collectionSlug}`);
				}
			}
		}

		const options = new OptionsRepository(emdash.db);

		// Find or create dev user (direct DB access to avoid @emdash-cms/auth import issues in dev)
		const existingUser = await emdash.db
			.selectFrom("users")
			.selectAll()
			.where("email", "=", DEV_USER_EMAIL)
			.executeTakeFirst();

		let user: { id: string; email: string; name: string; role: number };
		let userCreated = false;

		if (!existingUser) {
			const now = new Date().toISOString();
			const newUser = {
				id: ulid(),
				email: DEV_USER_EMAIL,
				name: DEV_USER_NAME,
				role: ROLE_ADMIN,
				email_verified: 1,
				created_at: now,
				updated_at: now,
			};

			await emdash.db.insertInto("users").values(newUser).execute();

			user = {
				id: newUser.id,
				email: newUser.email,
				name: newUser.name,
				role: newUser.role,
			};
			userCreated = true;
			console.log("[setup-dev-bypass] Created dev admin user:", user.email);
		} else {
			user = {
				id: existingUser.id,
				email: existingUser.email,
				name: existingUser.name || DEV_USER_NAME,
				role: existingUser.role,
			};
		}

		// Set site title if not already set
		const existingTitle = await options.get("emdash:site_title");
		if (!existingTitle) {
			await options.set("emdash:site_title", DEV_SITE_TITLE);
		}

		// Store canonical site URL (used by magic-link/recovery emails)
		await options.set("emdash:site_url", getPublicOrigin(url, emdash?.config));

		// Mark setup complete
		await options.set("emdash:setup_complete", true);

		// Create session
		if (session) {
			session.set("user", { id: user.id });
		}

		// Optionally create a PAT token (?token=1) for headless/CLI testing.
		let token: string | undefined;
		if (url.searchParams.has("token")) {
			// Idempotent by name: a prior reset can leave a stale dev-bypass-token,
			// and the raw token is only available at creation, so drop any existing
			// one and mint a fresh, usable PAT rather than accumulating duplicates.
			await deleteApiTokensByName(emdash.db, user.id, "dev-bypass-token");
			const result = await handleApiTokenCreate(emdash.db, user.id, {
				name: "dev-bypass-token",
				scopes: [
					"content:read",
					"content:write",
					"media:read",
					"media:write",
					"schema:read",
					"schema:write",
					"admin",
				],
			});
			if (result.success) {
				token = result.data.token;
			}
		}

		// Check for redirect parameter
		const redirect = url.searchParams.get("redirect");

		if (redirect) {
			// Validate redirect is a safe local path (prevent open redirect via //evil.com or /\evil.com)
			if (!isSafeRedirect(redirect)) {
				return apiError("INVALID_REDIRECT", "Redirect must be a local path", 400);
			}

			// Return an HTML page with meta-refresh redirect
			// This ensures the session is fully saved before redirect
			const safeRedirect = escapeHtml(redirect);
			const html = `<!DOCTYPE html>
<html>
<head>
	<meta http-equiv="refresh" content="0;url=${safeRedirect}">
</head>
<body>Redirecting...</body>
</html>`;
			return new Response(html, {
				status: 200,
				headers: { "Content-Type": "text/html" },
			});
		}

		// Return JSON response
		return apiSuccess({
			success: true,
			message: "Dev setup complete",
			migrations: [],
			userCreated,
			user: {
				id: user.id,
				email: user.email,
				name: user.name,
				role: user.role,
			},
			...(token ? { token } : {}),
		});
	} catch (error) {
		if (error instanceof SeedValidationError) return apiError("INVALID_SEED", error.message, 400);
		return handleError(error, "Dev bypass failed", "DEV_BYPASS_ERROR");
	}
}

// Support both GET and POST
export const GET: APIRoute = handleDevBypass;
export const POST: APIRoute = handleDevBypass;
