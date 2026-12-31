/**
 * OAuth consumer - "Login with X" functionality
 */

import { sha256 } from "@oslojs/crypto/sha2";
import { encodeBase64urlNoPadding } from "@oslojs/encoding";
import { z } from "zod";

import { markEmailVerified } from "../email-verified.js";
import { completeInvite, InviteError, validateInvite } from "../invite.js";
import { hashToken } from "../tokens.js";
import type { AuthAdapter, NewUser, User, RoleLevel } from "../types.js";
import { github, fetchGitHubEmail } from "./providers/github.js";
import { google } from "./providers/google.js";
import { createMicrosoftProvider } from "./providers/microsoft.js";
import type {
	MicrosoftOAuthConfig,
	OAuthProvider,
	OAuthConfig,
	OAuthProfile,
	OAuthState,
} from "./types.js";

export { github, google };

export interface OAuthConsumerConfig {
	baseUrl: string;
	providers: {
		github?: OAuthConfig;
		google?: OAuthConfig;
		microsoft?: MicrosoftOAuthConfig;
	};
	/**
	 * Check if self-signup is allowed for this email domain
	 */
	canSelfSignup?: CanSelfSignup;
	/**
	 * Whether the site is read-only. While it is, a callback signs in only
	 * accounts already linked to the provider account: it doesn't complete an
	 * invite, sign up a user or link an account by email. Called only when the
	 * callback would otherwise do one of those.
	 */
	isReadOnly?: IsReadOnly;
}

export type IsReadOnly = () => Promise<boolean>;

/**
 * Generate an OAuth authorization URL
 */
export async function createAuthorizationUrl(
	config: OAuthConsumerConfig,
	providerName: "github" | "google" | "microsoft",
	stateStore: StateStore,
	options?: {
		/** When set, this flow accepts an invite and the callback completes it. */
		inviteToken?: string;
	},
): Promise<{ url: string; state: string }> {
	const providerConfig = config.providers[providerName];
	if (!providerConfig) {
		throw new Error(`OAuth provider ${providerName} not configured`);
	}

	const provider = getProvider(providerName, config);
	const state = generateState();
	const nonce = provider.verifyIdToken ? generateState() : undefined;
	const redirectUri = new URL(
		// oxlint-disable-next-line emdash/no-raw-url-path -- this package cannot import the path encoder
		`/_emdash/api/auth/oauth/${providerName}/callback`,
		config.baseUrl,
	).toString();

	// Generate PKCE code verifier for providers that support it
	const codeVerifier = generateCodeVerifier();
	const codeChallenge = await generateCodeChallenge(codeVerifier);

	// Store state for verification
	await stateStore.set(state, {
		provider: providerName,
		redirectUri,
		codeVerifier,
		...(nonce ? { nonce } : {}),
		...(options?.inviteToken ? { inviteToken: options.inviteToken } : {}),
	});

	// Build authorization URL
	const url = new URL(provider.authorizeUrl);
	url.searchParams.set("client_id", providerConfig.clientId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", provider.scopes.join(" "));
	url.searchParams.set("state", state);

	// PKCE for all providers (GitHub has supported S256 since 2021)
	url.searchParams.set("code_challenge", codeChallenge);
	url.searchParams.set("code_challenge_method", "S256");

	if (nonce) {
		url.searchParams.set("nonce", nonce);
	}

	return { url: url.toString(), state };
}

/**
 * Handle OAuth callback
 */
export async function handleOAuthCallback(
	config: OAuthConsumerConfig,
	adapter: AuthAdapter,
	providerName: "github" | "google" | "microsoft",
	code: string,
	state: string,
	stateStore: StateStore,
): Promise<User> {
	const providerConfig = config.providers[providerName];
	if (!providerConfig) {
		throw new Error(`OAuth provider ${providerName} not configured`);
	}

	// Verify state
	const storedState = await stateStore.get(state);
	if (!storedState || storedState.provider !== providerName) {
		throw new OAuthError("invalid_state", "Invalid OAuth state");
	}

	// Delete state (single-use)
	await stateStore.delete(state);

	const provider = getProvider(providerName, config);

	// Exchange code for tokens
	const tokens = await exchangeCode(
		provider,
		providerConfig,
		code,
		storedState.redirectUri,
		storedState.codeVerifier,
	);

	const profile = provider.verifyIdToken
		? await profileFromIdToken(provider, tokens.idToken, storedState.nonce)
		: await fetchProfile(provider, tokens.accessToken, providerName);

	// When the flow carried an invite token, complete the invite instead of
	// applying the self-signup policy.
	if (storedState.inviteToken) {
		return acceptInviteViaOAuth(
			adapter,
			providerName,
			profile,
			storedState.inviteToken,
			config.isReadOnly,
		);
	}

	// Find or create user
	return findOrCreateOAuthUser(adapter, providerName, profile, config.canSelfSignup, {
		requireVerifiedEmail: provider.requireVerifiedEmailForSignup,
		isReadOnly: config.isReadOnly,
	});
}

/**
 * Complete an invite using an OAuth identity.
 *
 * The invite is only accepted when the provider has verified the email AND it
 * matches the invited address (case-insensitive), so a login for a different
 * account cannot consume someone else's invite. On success the user is created
 * with the invited role and the OAuth account is linked.
 */
export async function acceptInviteViaOAuth(
	adapter: AuthAdapter,
	providerName: string,
	profile: OAuthProfile,
	inviteToken: string,
	isReadOnly?: IsReadOnly,
): Promise<User> {
	let invite: { email: string; role: RoleLevel };
	try {
		invite = await validateInvite(adapter, inviteToken);
	} catch (error) {
		if (error instanceof InviteError) {
			throw new OAuthError("invite_invalid", error.message);
		}
		throw error;
	}

	if (!profile.emailVerified) {
		throw new OAuthError(
			"invite_email_unverified",
			"Cannot accept invite: email not verified by provider",
		);
	}

	if (profile.email.toLowerCase() !== invite.email.toLowerCase()) {
		throw new OAuthError(
			"invite_email_mismatch",
			"This invite was sent to a different email address than your account.",
		);
	}

	// Already linked (e.g. a retried callback): consume the invite and return.
	const existingAccount = await adapter.getOAuthAccount(providerName, profile.id);
	if (existingAccount) {
		const user = await adapter.getUserById(existingAccount.userId);
		if (!user) {
			throw new OAuthError("user_not_found", "Linked user not found");
		}
		// The linked user must actually own the invited email; otherwise a
		// provider identity whose EmDash email was changed after linking could
		// consume an invite issued to someone else.
		if (user.email.toLowerCase() !== invite.email.toLowerCase()) {
			throw new OAuthError(
				"invite_email_mismatch",
				"This invite was sent to a different email address than your account.",
			);
		}
		await adapter.deleteToken(hashToken(inviteToken));
		return markEmailVerifiedByProvider(adapter, user, profile);
	}

	await refuseWhileReadOnly(isReadOnly);

	// The invited email already belongs to a user (invite already accepted, or a
	// pre-existing account): link the OAuth account and consume the invite rather
	// than failing, so the single-use token cannot be replayed.
	const existingUser = await adapter.getUserByEmail(profile.email);
	if (existingUser) {
		await adapter.createOAuthAccount({
			provider: providerName,
			providerAccountId: profile.id,
			userId: existingUser.id,
		});
		await adapter.deleteToken(hashToken(inviteToken));
		return markEmailVerifiedByProvider(adapter, existingUser, profile);
	}

	// Consume the invite: create the user with the invited role, then link.
	const user = await completeInvite(adapter, inviteToken, {
		name: profile.name ?? undefined,
		avatarUrl: profile.avatarUrl ?? undefined,
	});
	await adapter.createOAuthAccount({
		provider: providerName,
		providerAccountId: profile.id,
		userId: user.id,
	});
	return user;
}

/**
 * Exchange authorization code for tokens
 */
async function exchangeCode(
	provider: OAuthProvider,
	config: OAuthConfig,
	code: string,
	redirectUri: string,
	codeVerifier?: string,
): Promise<{ accessToken: string; idToken?: string }> {
	const body = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		redirect_uri: redirectUri,
		client_id: config.clientId,
		client_secret: config.clientSecret,
	});

	if (codeVerifier) {
		body.set("code_verifier", codeVerifier);
	}

	const response = await fetch(provider.tokenUrl, {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Accept: "application/json",
		},
		body,
	});

	if (!response.ok) {
		const error = await response.text();
		throw new OAuthError("token_exchange_failed", `Token exchange failed: ${error}`);
	}

	const json: unknown = await response.json();
	const data = z
		.object({
			access_token: z.string(),
			id_token: z.string().optional(),
		})
		.parse(json);

	return {
		accessToken: data.access_token,
		idToken: data.id_token,
	};
}

/**
 * Fetch user profile from OAuth provider
 */
async function fetchProfile(
	provider: OAuthProvider,
	accessToken: string,
	providerName: string,
): Promise<OAuthProfile> {
	if (!provider.userInfoUrl) {
		throw new Error("Provider does not have userinfo URL");
	}

	const response = await fetch(provider.userInfoUrl, {
		headers: {
			Authorization: `Bearer ${accessToken}`,
			Accept: "application/json",
			"User-Agent": "emdash-cms",
		},
	});

	if (!response.ok) {
		throw new OAuthError("profile_fetch_failed", `Failed to fetch profile: ${response.status}`);
	}

	const data = await response.json();
	const profile = provider.parseProfile(data);

	// GitHub may not return email in main profile
	if (providerName === "github" && !profile.email) {
		profile.email = await fetchGitHubEmail(accessToken);
	}

	return profile;
}

/**
 * Read the user profile from a verified ID token
 */
async function profileFromIdToken(
	provider: OAuthProvider,
	idToken: string | undefined,
	nonce: string | undefined,
): Promise<OAuthProfile> {
	if (!provider.verifyIdToken || !idToken || !nonce) {
		throw new OAuthError("id_token_invalid", "Missing ID token or nonce");
	}
	try {
		return provider.parseProfile(await provider.verifyIdToken(idToken, nonce));
	} catch (error) {
		throw new OAuthError(
			"id_token_invalid",
			error instanceof Error ? error.message : "Invalid ID token",
		);
	}
}

/**
 * Signup policy callback.
 * Return `{ allowed: true, role }` to permit signup, or `null` to deny.
 */
export type CanSelfSignup = (email: string) => Promise<{
	allowed: boolean;
	role: RoleLevel;
	/**
	 * Creates the user in place of `adapter.createUser`, before `account` is
	 * linked to it. It may also return an existing user for `account` to be
	 * linked to. Return `null` to refuse the signup when the decision no
	 * longer holds at insert time, such as a role reserved for the first user
	 * after another request has created one.
	 */
	createUser?: (
		user: NewUser,
		account: { provider: string; providerAccountId: string },
	) => Promise<User | null>;
} | null>;

/**
 * Find existing user or create new one (with auto-linking).
 *
 * Shared across all OAuth providers (GitHub, Google, AT Protocol, etc.).
 * The provider-specific token exchange happens before this function is called;
 * this function only deals with the EmDash user record.
 */
export async function findOrCreateOAuthUser(
	adapter: AuthAdapter,
	providerName: string,
	profile: OAuthProfile,
	canSelfSignup?: CanSelfSignup,
	options?: {
		/** Refuse self-signup when the provider has not verified the email */
		requireVerifiedEmail?: boolean;
		/** See {@link OAuthConsumerConfig.isReadOnly}. */
		isReadOnly?: IsReadOnly;
	},
): Promise<User> {
	// Check if OAuth account already linked
	const existingAccount = await adapter.getOAuthAccount(providerName, profile.id);
	if (existingAccount) {
		const user = await adapter.getUserById(existingAccount.userId);
		if (!user) {
			throw new OAuthError("user_not_found", "Linked user not found");
		}
		return markEmailVerifiedByProvider(adapter, user, profile);
	}

	await refuseWhileReadOnly(options?.isReadOnly);

	// Check if user with this email exists (auto-link)
	// Only auto-link when the provider has verified the email to prevent
	// account takeover via unverified email on a third-party provider
	const existingUser = await adapter.getUserByEmail(profile.email);
	if (existingUser) {
		if (!profile.emailVerified) {
			throw new OAuthError(
				"signup_not_allowed",
				"Cannot link account: email not verified by provider",
			);
		}
		await adapter.createOAuthAccount({
			provider: providerName,
			providerAccountId: profile.id,
			userId: existingUser.id,
		});
		return markEmailVerifiedByProvider(adapter, existingUser, profile);
	}

	// Check if self-signup is allowed
	if (canSelfSignup) {
		const signup = await canSelfSignup(profile.email);
		if (signup?.allowed) {
			if (options?.requireVerifiedEmail && !profile.emailVerified) {
				throw new OAuthError(
					"signup_not_allowed",
					"Cannot sign up: email not verified by provider",
				);
			}
			// Create new user
			const newUser: NewUser = {
				email: profile.email,
				name: profile.name,
				avatarUrl: profile.avatarUrl,
				role: signup.role,
				emailVerified: profile.emailVerified,
			};
			const user = signup.createUser
				? await signup.createUser(newUser, {
						provider: providerName,
						providerAccountId: profile.id,
					})
				: await adapter.createUser(newUser);
			if (!user) {
				throw new OAuthError("signup_not_allowed", "Self-signup is no longer allowed");
			}

			// Link OAuth account
			await adapter.createOAuthAccount({
				provider: providerName,
				providerAccountId: profile.id,
				userId: user.id,
			});

			return user;
		}
	}

	throw new OAuthError("signup_not_allowed", "Self-signup not allowed for this email domain");
}

async function refuseWhileReadOnly(isReadOnly: IsReadOnly | undefined): Promise<void> {
	if (isReadOnly && (await isReadOnly())) {
		throw new OAuthError(
			"site_read_only",
			"This site is read-only; only accounts already linked can sign in",
		);
	}
}

function markEmailVerifiedByProvider(
	adapter: AuthAdapter,
	user: User,
	profile: OAuthProfile,
): Promise<User> {
	if (!profile.emailVerified) return Promise.resolve(user);
	return markEmailVerified(adapter, user, profile.email);
}

function getProvider(
	name: "github" | "google" | "microsoft",
	config: OAuthConsumerConfig,
): OAuthProvider {
	switch (name) {
		case "github":
			return github;
		case "google":
			return google;
		case "microsoft": {
			const microsoftConfig = config.providers.microsoft;
			if (!microsoftConfig) {
				throw new Error("OAuth provider microsoft not configured");
			}
			return createMicrosoftProvider(microsoftConfig);
		}
	}
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Generate a random state string for OAuth CSRF protection
 */
function generateState(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return encodeBase64urlNoPadding(bytes);
}

function generateCodeVerifier(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return encodeBase64urlNoPadding(bytes);
}

async function generateCodeChallenge(verifier: string): Promise<string> {
	const bytes = new TextEncoder().encode(verifier);
	const hash = sha256(bytes);
	return encodeBase64urlNoPadding(hash);
}

// ============================================================================
// State storage interface
// ============================================================================

export interface StateStore {
	set(state: string, data: OAuthState): Promise<void>;
	get(state: string): Promise<OAuthState | null>;
	delete(state: string): Promise<void>;
}

// ============================================================================
// Errors
// ============================================================================

export class OAuthError extends Error {
	constructor(
		public code:
			| "invalid_state"
			| "token_exchange_failed"
			| "profile_fetch_failed"
			| "user_not_found"
			| "signup_not_allowed"
			| "invite_invalid"
			| "invite_email_mismatch"
			| "invite_email_unverified"
			| "id_token_invalid"
			| "site_read_only",
		message: string,
	) {
		super(message);
		this.name = "OAuthError";
	}
}
