/**
 * GET /_emdash/api/auth/oauth/[provider]/callback
 *
 * Handle OAuth callback from provider
 */

import type { APIRoute } from "astro";

export const prerender = false;

import {
	handleOAuthCallback,
	OAuthError,
	Role,
	isValidMicrosoftTenant,
	secureCompare,
	type OAuthConsumerConfig,
	type RoleLevel,
} from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";

import {
	clearFirstAdminClaim,
	createFirstAdmin,
	finalizeSetup,
	findClaimedFirstAdmin,
} from "#api/setup-complete.js";
import { getSiteOrigin } from "#api/site-origin.js";
import { deleteAuthCookie, getAuthCookie, publicOriginIsHttps } from "#auth/auth-cookie.js";
import { getOAuthEnv } from "#auth/oauth-env.js";
import { createOAuthStateStore, oauthStateCookie } from "#auth/oauth-state-store.js";
import { startUserSession } from "#auth/start-user-session.js";
import type { AuthProviderDescriptor } from "#auth/types.js";
import { OptionsRepository } from "#db/repositories/options.js";

import { READ_ONLY_OPTION } from "../../../../../../read-only.js";
import { SESSION_UNAVAILABLE_MESSAGE } from "../../../../../session-user.js";

type ProviderName = "github" | "google" | "microsoft";

const VALID_PROVIDERS = new Set<string>(["github", "google", "microsoft"]);

function isValidProvider(provider: string): provider is ProviderName {
	return VALID_PROVIDERS.has(provider);
}

/** Safely extract a string value from an env-like record */
function envString(env: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const val = env[key];
		if (typeof val === "string" && val) return val;
	}
	return undefined;
}

/**
 * The `emailVerified` option passed to `microsoft()` in the site config
 */
function getMicrosoftEmailVerified(
	authProviders: AuthProviderDescriptor[] | undefined,
): boolean | undefined {
	const options = authProviders?.find((p) => p.id === "microsoft")?.config;
	if (
		options &&
		typeof options === "object" &&
		"emailVerified" in options &&
		typeof options.emailVerified === "boolean"
	) {
		return options.emailVerified;
	}
	return undefined;
}

/**
 * Get OAuth config from environment variables
 */
function getOAuthConfig(
	env: Record<string, unknown>,
	microsoftEmailVerified: boolean | undefined,
): OAuthConsumerConfig["providers"] {
	const providers: OAuthConsumerConfig["providers"] = {};

	// GitHub
	const githubClientId = envString(env, "EMDASH_OAUTH_GITHUB_CLIENT_ID", "GITHUB_CLIENT_ID");
	const githubClientSecret = envString(
		env,
		"EMDASH_OAUTH_GITHUB_CLIENT_SECRET",
		"GITHUB_CLIENT_SECRET",
	);
	if (githubClientId && githubClientSecret) {
		providers.github = {
			clientId: githubClientId,
			clientSecret: githubClientSecret,
		};
	}

	// Google
	const googleClientId = envString(env, "EMDASH_OAUTH_GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_ID");
	const googleClientSecret = envString(
		env,
		"EMDASH_OAUTH_GOOGLE_CLIENT_SECRET",
		"GOOGLE_CLIENT_SECRET",
	);
	if (googleClientId && googleClientSecret) {
		providers.google = {
			clientId: googleClientId,
			clientSecret: googleClientSecret,
		};
	}

	// Microsoft
	const microsoftClientId = envString(
		env,
		"EMDASH_OAUTH_MICROSOFT_CLIENT_ID",
		"MICROSOFT_CLIENT_ID",
	);
	const microsoftClientSecret = envString(
		env,
		"EMDASH_OAUTH_MICROSOFT_CLIENT_SECRET",
		"MICROSOFT_CLIENT_SECRET",
	);
	const microsoftTenant = envString(env, "EMDASH_OAUTH_MICROSOFT_TENANT_ID", "MICROSOFT_TENANT_ID");
	if (
		microsoftClientId &&
		microsoftClientSecret &&
		microsoftTenant &&
		isValidMicrosoftTenant(microsoftTenant)
	) {
		providers.microsoft = {
			clientId: microsoftClientId,
			clientSecret: microsoftClientSecret,
			tenant: microsoftTenant,
			emailVerified: microsoftEmailVerified,
		};
	}

	return providers;
}

export const GET: APIRoute = async ({ params, request, locals, session, cookies, redirect }) => {
	const { emdash } = locals;
	const provider = params.provider;

	// Validate provider
	if (!provider || !isValidProvider(provider)) {
		return redirect(
			`/_emdash/admin/login?error=invalid_provider&message=${encodeURIComponent("Invalid OAuth provider")}`,
		);
	}

	if (!emdash?.db) {
		return redirect(
			`/_emdash/admin/login?error=server_error&message=${encodeURIComponent("Database not configured")}`,
		);
	}

	const url = new URL(request.url);
	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	const error = url.searchParams.get("error");
	const errorDescription = url.searchParams.get("error_description");

	// Handle OAuth errors from provider
	if (error) {
		const message = errorDescription || error;
		return redirect(
			`/_emdash/admin/login?error=oauth_denied&message=${encodeURIComponent(message)}`,
		);
	}

	// Validate required params
	if (!code || !state) {
		return redirect(
			`/_emdash/admin/login?error=invalid_callback&message=${encodeURIComponent("Missing code or state parameter")}`,
		);
	}

	try {
		// Astro 6 removed `Astro.locals.runtime.env` (reading it throws).
		// Cloudflare bindings come from `virtual:emdash/env`. On Node that
		// export is undefined; production reads `process.env`, and
		// build-time `import.meta.env` is only a dev fallback.
		const env = await getOAuthEnv();
		const providers = getOAuthConfig(env, getMicrosoftEmailVerified(emdash.config.authProviders));

		if (!providers[provider]) {
			return redirect(
				`/_emdash/admin/login?error=provider_not_configured&message=${encodeURIComponent(`OAuth provider ${provider} is not configured`)}`,
			);
		}

		if (!session) {
			return redirect(
				`/_emdash/admin/login?error=server_error&message=${encodeURIComponent(SESSION_UNAVAILABLE_MESSAGE)}`,
			);
		}

		// Checked before the state store is read, so a callback URL opened in
		// another browser neither signs it in nor uses up the stored state.
		const stateCookie = oauthStateCookie(state);
		const browserState = stateCookie
			? getAuthCookie(cookies, stateCookie, publicOriginIsHttps(url, emdash?.config))
			: undefined;
		if (!stateCookie || !browserState || !secureCompare(browserState, state)) {
			throw new OAuthError("invalid_state", "Invalid OAuth state");
		}
		deleteAuthCookie(cookies, stateCookie);

		const adapter = createKyselyAdapter(emdash.db);
		const stateStore = createOAuthStateStore(emdash.db);

		const config: OAuthConsumerConfig = {
			baseUrl: `${getSiteOrigin(url, emdash?.config)}/_emdash`,
			providers,
			isReadOnly: async () => {
				const row = await emdash.db
					.selectFrom("options")
					.select("name")
					.where("name", "=", READ_ONLY_OPTION)
					.executeTakeFirst();
				return row !== undefined;
			},
			canSelfSignup: async (email: string) => {
				// During setup the first user becomes admin. setup_complete is
				// written only after that user exists, so concurrent callbacks can
				// all read it as unset; the conditional insert picks one of them.
				const options = new OptionsRepository(emdash.db);
				const setupComplete = await options.get("emdash:setup_complete");
				if (setupComplete !== true && setupComplete !== "true") {
					return {
						allowed: true,
						role: Role.ADMIN,
						createUser: async (newUser, account) => {
							const admin = await createFirstAdmin(emdash.db, {
								email: newUser.email,
								name: newUser.name ?? null,
								avatarUrl: newUser.avatarUrl,
								emailVerified: newUser.emailVerified,
								claim: account,
							});
							const adminId = admin?.id ?? (await findClaimedFirstAdmin(emdash.db, account));
							return adminId ? adapter.getUserById(adminId) : null;
						},
					};
				}

				// Extract domain from email
				const domain = email.split("@")[1]?.toLowerCase();
				if (!domain) {
					return null;
				}

				// Check allowed_domains table for a matching, enabled entry
				const entry = await emdash.db
					.selectFrom("allowed_domains")
					.selectAll()
					.where("domain", "=", domain)
					.where("enabled", "=", 1)
					.executeTakeFirst();

				if (!entry) {
					return null;
				}

				// Map the stored role level to the Role enum
				const roleLevel = entry.default_role;
				const roleMap: Record<number, RoleLevel> = {
					50: Role.ADMIN,
					40: Role.EDITOR,
					30: Role.AUTHOR,
					20: Role.CONTRIBUTOR,
					10: Role.SUBSCRIBER,
				};
				const role = roleMap[roleLevel] ?? Role.CONTRIBUTOR;
				if (!roleMap[roleLevel]) {
					console.warn(
						`[oauth] Unknown role level ${roleLevel} for domain ${domain}, defaulting to CONTRIBUTOR`,
					);
				}

				return { allowed: true, role };
			},
		};

		const options = new OptionsRepository(emdash.db);
		const setupCompleteBefore = await options.get("emdash:setup_complete");
		const user = await handleOAuthCallback(config, adapter, provider, code, state, stateStore);
		const isFirstUser = setupCompleteBefore !== true && setupCompleteBefore !== "true";

		// finalizeSetup is idempotent.
		if (isFirstUser) {
			await clearFirstAdminClaim(emdash.db, user.id);
			await finalizeSetup(emdash.db);
			console.log(`[oauth] Setup complete: created admin user via ${provider} (${user.email})`);
		}

		await startUserSession(emdash.db, session, user.id);

		// Redirect to admin dashboard
		return redirect("/_emdash/admin");
	} catch (callbackError) {
		console.error("OAuth callback error:", callbackError);

		let message = "Authentication failed";
		let errorCode = "oauth_error";

		if (callbackError instanceof OAuthError) {
			errorCode = callbackError.code;

			// Map all error codes to user-friendly messages (never expose raw error.message)
			switch (callbackError.code) {
				case "invalid_state":
					message = "OAuth session expired or invalid. Please try again.";
					break;
				case "signup_not_allowed":
					message = "Self-signup is not allowed for your email. Please contact an administrator.";
					break;
				case "invite_invalid":
					message = "This invite link is invalid or has expired. Please ask for a new one.";
					break;
				case "invite_email_mismatch":
					message = "This invite was sent to a different email address than your account.";
					break;
				case "invite_email_unverified":
					message =
						"Your account's email is not verified by the provider. Please verify it and try again.";
					break;
				case "user_not_found":
					message = "Your account was not found. It may have been deleted.";
					break;
				case "token_exchange_failed":
					message = "Failed to complete authentication. Please try again.";
					break;
				case "profile_fetch_failed":
					message = "Failed to retrieve your profile. Please try again.";
					break;
				case "id_token_invalid":
					message = "Could not verify your sign-in with the provider. Please try again.";
					break;
				case "site_read_only":
					message =
						"This site is read-only. Only accounts that are already linked can sign in right now.";
					break;
				default:
					message = "Authentication failed. Please try again.";
					break;
			}
		}
		// For generic errors, keep the default "Authentication failed" message

		return redirect(
			`/_emdash/admin/login?error=${errorCode}&message=${encodeURIComponent(message)}`,
		);
	}
};
