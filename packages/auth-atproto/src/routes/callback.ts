/**
 * GET /_emdash/api/auth/atproto/callback
 *
 * Handles the OAuth callback from the user's PDS after authentication.
 * Exchanges the authorization code for tokens, resolves the user's identity,
 * finds or creates an EmDash user, and establishes a session.
 *
 * User lookup uses oauth_accounts (provider="atproto", provider_account_id=DID)
 * rather than email, since AT Protocol doesn't guarantee email access.
 *
 * The first user (setup flow) is stored with the email from the setup wizard.
 * Other users get a synthetic email generated from the DID.
 */

import type { APIRoute } from "astro";

export const prerender = false;

import {
	Role,
	toRoleLevel,
	findOrCreateOAuthUser,
	OAuthError,
	type RoleLevel,
	type OAuthProfile,
	type User,
} from "@emdash-cms/auth";
import { createKyselyAdapter, type AuthTables } from "@emdash-cms/auth/adapters/kysely";
import type { AuthProviderDescriptor } from "emdash";
import {
	clearFirstAdminClaim,
	createFirstAdmin,
	finalizeSetup,
	findClaimedFirstAdmin,
	getPublicOrigin,
	OptionsRepository,
} from "emdash/api/route-utils";
import type { Kysely } from "kysely";

import { recordLogin } from "../record-login.js";

/** The `options` row that is present while the site is read-only. */
const READ_ONLY_OPTION = "emdash:read_only";

export const GET: APIRoute = async ({ request, locals, session, redirect }) => {
	const { emdash } = locals;

	if (!emdash?.db) {
		return redirect(
			`/_emdash/admin/login?error=server_error&message=${encodeURIComponent("Database not configured")}`,
		);
	}

	try {
		const url = new URL(request.url);
		const baseUrl = getPublicOrigin(url, emdash?.config);

		// Handle OAuth errors from PDS
		const error = url.searchParams.get("error");
		const errorDescription = url.searchParams.get("error_description");
		if (error) {
			const message = errorDescription || error;
			return redirect(
				`/_emdash/admin/login?error=atproto_denied&message=${encodeURIComponent(message)}`,
			);
		}

		// Exchange code for session via atcute
		const { getAtprotoOAuthClient, resolveAtprotoProfile } =
			await import("@emdash-cms/auth-atproto/oauth-client");
		const { getAtprotoStorage } = await import("../storage.js");
		// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- emdash locals satisfy EmdashLocals shape required by getAtprotoStorage
		const storage = await getAtprotoStorage(emdash as Parameters<typeof getAtprotoStorage>[0]);
		const client = await getAtprotoOAuthClient(baseUrl, storage);
		const { session: atprotoSession } = await client.callback(url.searchParams);

		const did = atprotoSession.did;

		// Resolve profile for display name and handle
		const { displayName, handle } = await resolveAtprotoProfile(atprotoSession);

		// Get auth config from authProviders
		const providers =
			// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- emdash.config has authProviders but Astro locals type is opaque
			(emdash.config as { authProviders?: AuthProviderDescriptor[] } | null | undefined)
				?.authProviders;
		const atprotoProvider = providers?.find((p) => p.id === "atproto");
		// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- provider config is an opaque Record, narrowing to known atproto config shape
		const config = (atprotoProvider?.config ?? {}) as {
			allowedDIDs?: string[];
			allowedHandles?: string[];
			defaultRole?: number;
		};

		// Check allowlists if configured (DID or handle match = allowed)
		const hasAllowedDIDs = config.allowedDIDs && config.allowedDIDs.length > 0;
		const hasAllowedHandles = config.allowedHandles && config.allowedHandles.length > 0;

		if (hasAllowedDIDs || hasAllowedHandles) {
			const didAllowed = hasAllowedDIDs && config.allowedDIDs!.includes(did);

			let handleAllowed = false;
			if (!didAllowed && hasAllowedHandles) {
				// Independently verify the handle→DID binding before trusting it.
				// A malicious PDS could claim any handle — we verify via DNS/HTTP.
				const { verifyHandleDID } = await import("@emdash-cms/auth-atproto/resolve-handle");
				const verifiedDid = await verifyHandleDID(handle);

				if (verifiedDid === did) {
					const normalizedHandle = handle.toLowerCase();
					handleAllowed = config.allowedHandles!.some((pattern) => {
						const p = pattern.toLowerCase();
						return (
							normalizedHandle === p ||
							(p.startsWith("*.") && normalizedHandle.endsWith(p.slice(1)))
						);
					});
				} else {
					console.warn(
						`[atproto-auth] Handle verification failed for ${handle}: expected DID ${did}, got ${verifiedDid}`,
					);
				}
			}

			if (!didAllowed && !handleAllowed) {
				return redirect(
					`/_emdash/admin/login?error=not_allowed&message=${encodeURIComponent("Your account is not in the allowlist")}`,
				);
			}
		}

		// Resolve default role from config
		let defaultRole: RoleLevel = Role.SUBSCRIBER;
		try {
			if (config.defaultRole != null) defaultRole = toRoleLevel(config.defaultRole);
		} catch {
			console.warn(
				`[atproto-auth] Invalid defaultRole ${config.defaultRole}, using SUBSCRIBER (${Role.SUBSCRIBER})`,
			);
		}

		// Cast needed: Database extends AuthTables but uses Generated<> wrappers
		// that confuse structural checks. The adapter casts internally anyway.
		// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Database uses Generated<> wrappers incompatible with AuthTables structurally; safe at runtime
		const adapter = createKyselyAdapter(emdash.db as unknown as Kysely<AuthTables>);
		const options = new OptionsRepository(emdash.db);
		const setupComplete = await options.get("emdash:setup_complete");
		const isFirstUser = setupComplete !== true && setupComplete !== "true";
		const isReadOnly = async (): Promise<boolean> => {
			if (emdash.isSiteReadOnlyOnPrimary) return emdash.isSiteReadOnlyOnPrimary();
			const row = await emdash.db
				.selectFrom("options")
				.select("name")
				.where("name", "=", READ_ONLY_OPTION)
				.executeTakeFirst();
			return row !== undefined;
		};

		// AT Protocol doesn't guarantee email access, so the profile always
		// carries a synthetic address. The wizard's email is applied only by
		// the request whose first-admin insert succeeds; otherwise concurrent
		// setup callbacks could auto-link to the owner's account by email.
		const profile: OAuthProfile = {
			id: did,
			email: `${did.replaceAll(":", "-")}@atproto.invalid`,
			name: displayName || handle,
			avatarUrl: null,
			emailVerified: false,
		};

		// A first admin created by this DID whose account link never landed
		// resumes here. findOrCreateOAuthUser would otherwise refuse the
		// unverified synthetic email when the admin was stored with it.
		const resumeClaimedFirstAdmin = async (): Promise<User | null> => {
			const adminId = await findClaimedFirstAdmin(emdash.db, {
				provider: "atproto",
				providerAccountId: did,
			});
			if (!adminId) return null;
			if (!(await adapter.getOAuthAccount("atproto", did))) {
				if (await isReadOnly()) {
					throw new OAuthError(
						"site_read_only",
						"This site is read-only; only accounts already linked can sign in",
					);
				}
				await adapter.createOAuthAccount({
					provider: "atproto",
					providerAccountId: did,
					userId: adminId,
				});
			}
			return adapter.getUserById(adminId);
		};

		// Use shared find-or-create with canSelfSignup policy.
		// When no allowlists are configured, forbid self-signup — only the
		// initial admin (first user during setup) is allowed through.
		const claimedAdmin = isFirstUser ? await resumeClaimedFirstAdmin() : null;
		const user =
			claimedAdmin ??
			(await findOrCreateOAuthUser(
				adapter,
				"atproto",
				profile,
				async () => {
					if (isFirstUser) {
						return {
							allowed: true,
							role: Role.ADMIN,
							createUser: async (newUser, account) => {
								const setupState = await options.get<Record<string, unknown>>("emdash:setup_state");
								const setupEmail = typeof setupState?.email === "string" ? setupState.email : "";
								const admin = await createFirstAdmin(emdash.db, {
									email: setupEmail || newUser.email,
									name: newUser.name ?? null,
									emailVerified: setupEmail !== "",
									claim: account,
								});
								return admin ? adapter.getUserById(admin.id) : null;
							},
						};
					}
					if (!hasAllowedDIDs && !hasAllowedHandles) {
						return null;
					}
					return { allowed: true, role: defaultRole };
				},
				{ isReadOnly },
			));

		if (isFirstUser) {
			await clearFirstAdminClaim(emdash.db, user.id);
			await finalizeSetup(emdash.db);
			console.log(`[atproto-auth] Setup complete: created admin user via atproto (${did})`);
		}

		// Update display name on each login in case it changed
		const newName = displayName || handle;
		if (user.name !== newName) {
			await adapter.updateUser(user.id, { name: newName });
		}

		// Check if user is disabled
		if (user.disabled) {
			return redirect(
				`/_emdash/admin/login?error=account_disabled&message=${encodeURIComponent("Account disabled")}`,
			);
		}

		// Create the Astro session under a new id: set() alone keeps the id named
		// by the request's session cookie, which someone else may already hold.
		if (session) {
			await recordLogin(emdash.db, user.id);
			await session.regenerate();
			session.set("user", { id: user.id });
		}

		// Redirect to admin dashboard
		return redirect("/_emdash/admin");
	} catch (callbackError) {
		console.error("[atproto-auth] Callback error:", callbackError);

		let message = "AT Protocol authentication failed. Please try again.";
		let errorCode = "atproto_error";

		if (callbackError instanceof OAuthError) {
			errorCode = callbackError.code;
			switch (callbackError.code) {
				case "signup_not_allowed":
					message = "Self-signup is not allowed. Please contact an administrator.";
					break;
				case "user_not_found":
					message = "Your account was not found. It may have been deleted.";
					break;
				case "site_read_only":
					message =
						"This site is read-only. Only accounts that are already linked can sign in right now.";
					break;
				default:
					break;
			}
		}

		return redirect(
			`/_emdash/admin/login?error=${errorCode}&message=${encodeURIComponent(message)}`,
		);
	}
};
