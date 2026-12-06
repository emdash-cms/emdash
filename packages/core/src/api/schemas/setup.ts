import { z } from "zod";

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/** Registration credential — duplicated reference for setup flow.
 *  The canonical definition lives in auth.ts but setup needs it independently
 *  because setup runs before auth is configured. */
const authenticatorTransport = z.enum(["usb", "nfc", "ble", "internal", "hybrid"]);

/**
 * WebAuthn says clients must ignore transports they don't know, and browsers
 * report more than these five (Chrome on Linux reports "smart-card" for a
 * YubiKey), so keep the known ones instead of rejecting the credential.
 */
const transports = z
	.array(z.string())
	.optional()
	.transform((values) =>
		values?.filter(
			(value): value is z.infer<typeof authenticatorTransport> =>
				authenticatorTransport.safeParse(value).success,
		),
	);

const registrationCredential = z.object({
	id: z.string(),
	rawId: z.string(),
	type: z.literal("public-key"),
	response: z.object({
		clientDataJSON: z.string(),
		attestationObject: z.string(),
		transports,
	}),
	authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
});

export const setupBody = z.object({
	title: z.string().min(1),
	tagline: z.string().optional(),
	includeContent: z.boolean(),
});

export const setupAdminBody = z.object({
	email: z.email(),
	name: z.string().optional(),
});

export const setupAdminVerifyBody = z.object({
	credential: registrationCredential,
});

export const atprotoLoginBody = z.object({
	handle: z.string().trim().min(1),
});

export const setupAtprotoAdminBody = z.object({
	handle: z.string().trim().min(1),
});
