import {
	formatProfileLinkValueError,
	PLATFORM_URL_DOMAINS,
	PROFILE_LINK_VALUE_MAX_LENGTH,
	validateProfileLinkValue as getProfileLinkValueError,
} from "@emdash-cms/internal-utils/profile-link-validation";
import { z } from "zod";

export { PLATFORM_URL_DOMAINS };

/**
 * Validates a profile link value against the platform rules: trimmed, non-empty,
 * max 2048 chars. A value that parses as a URL must use http(s).
 */
export function validateProfileLinkValue(
	platform: string,
	value: string,
	t: (message: string) => string = (message) => message,
): string | null {
	const error = getProfileLinkValueError(platform, value);
	return error ? t(formatProfileLinkValueError(error)) : null;
}

/**
 * Validates a profile link value: trimmed, non-empty, max 2048 chars.
 * A value that parses as a URL must use http(s).
 */
export const profileLinkValue = z
	.string()
	.transform((v) => v.trim())
	.pipe(
		z
			.string()
			.min(1, "Value cannot be empty")
			.max(
				PROFILE_LINK_VALUE_MAX_LENGTH,
				`Value exceeds maximum ${PROFILE_LINK_VALUE_MAX_LENGTH} characters`,
			)
			.refine(
				(val) => getProfileLinkValueError("custom", val)?.code !== "unsupported-scheme",
				"URL must use http or https scheme",
			),
	);

/** Input schema for validating a profile link at API boundaries. */
export const profileLinkInputSchema = z
	.object({
		id: z.string().max(64).optional(),
		platform: z
			.string()
			.min(1)
			.max(32)
			.regex(/^[a-z0-9_-]+$/, "Platform must be alphanumeric with hyphens or underscores"),
		label: z.string().max(100).optional(),
		value: profileLinkValue,
		sameAs: z.boolean().optional().default(false),
		relMe: z.boolean().optional().default(false),
	})
	.superRefine((link, ctx) => {
		if (link.platform === "custom" && (!link.label || !link.label.trim())) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Label is required for custom links",
				path: ["label"],
			});
		}
		const err = validateProfileLinkValue(link.platform, link.value);
		if (err) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: err,
				path: ["value"],
			});
		}
	});

/** A profile link list at API boundaries: at most 50 links with unique IDs. */
export const profileLinkListSchema = z
	.array(profileLinkInputSchema)
	.max(50)
	.superRefine((links, ctx) => {
		const seen = new Set<string>();
		links.forEach((link, index) => {
			const id = link.id?.trim();
			if (!id) return;
			if (seen.has(id)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "Profile link IDs must be unique",
					path: [index, "id"],
				});
			}
			seen.add(id);
		});
	});

/** Normalized profile link validation schema. */
export const profileLinkSchema = profileLinkInputSchema;

/** Response schema for serialized profile links. */
export const profileLinkResponseSchema = z.object({
	id: z.string(),
	platform: z.string(),
	label: z.string().optional(),
	value: z.string(),
	sameAs: z.boolean(),
	relMe: z.boolean(),
});

/** Schema for Schema.org PostalAddress fields (`addressCountry` is ISO 3166-1 alpha-2). */
export const postalAddressSchema = z.object({
	streetAddress: z.string().max(200).optional(),
	postalCode: z.string().max(32).optional(),
	addressLocality: z.string().max(100).optional(),
	addressRegion: z.string().max(100).optional(),
	addressCountry: z.string().max(2).optional(),
});

/** Schema for organization business registration identifiers. */
export const organizationIdentifierSchema = z.object({
	propertyID: z.string().min(1).max(100),
	value: z.string().min(1).max(200),
});

const absoluteHttpsUrl = z
	.string()
	.max(2048)
	.refine((value) => {
		try {
			return new URL(value).protocol === "https:";
		} catch {
			return false;
		}
	}, "URL must be an absolute https URL");

/** Schema for organization editorial/corrections policy URLs. */
export const organizationPoliciesSchema = z.object({
	publishingPrinciples: absoluteHttpsUrl.optional(),
	correctionsPolicy: absoluteHttpsUrl.optional(),
	ethicsPolicy: absoluteHttpsUrl.optional(),
	diversityPolicy: absoluteHttpsUrl.optional(),
	ownershipFundingInfo: absoluteHttpsUrl.optional(),
	actionableFeedbackPolicy: absoluteHttpsUrl.optional(),
});

/** Input schema for site identity media references. */
export const mediaReferenceInputSchema = z.object({
	mediaId: z.string(),
	alt: z.string().optional(),
});

/** Response schema for resolved site identity media references. */
export const mediaReferenceResponseSchema = z.object({
	mediaId: z.string(),
	alt: z.string().optional(),
	url: z.string().optional(),
	contentType: z.string().optional(),
	width: z.number().int().optional(),
	height: z.number().int().optional(),
});

/** Input schema for writing `site:identity`. */
export const siteIdentityInputSchema = z.object({
	type: z.enum(["Organization", "Person"]).default("Organization"),
	name: z.string().max(200).optional(),
	alternateName: z.string().max(200).optional(),
	description: z.string().max(1000).optional(),
	logo: mediaReferenceInputSchema.nullable().optional(),
	url: absoluteHttpsUrl.optional(),
	email: z.string().email().max(254).optional(),
	telephone: z.string().max(50).optional(),
	address: postalAddressSchema.optional(),
	areaServed: z.array(z.string().max(100)).max(50).optional(),
	foundingDate: z.string().max(30).optional(),
	identifiers: z.array(organizationIdentifierSchema).max(30).optional(),
	policies: organizationPoliciesSchema.optional(),
	jobTitle: z.string().max(100).optional(),
	bylineId: z.string().max(64).optional(),
	links: profileLinkListSchema.optional().default([]),
});

/** Response schema for reading `site:identity`. */
export const siteIdentityResponseSchema = z.object({
	type: z.enum(["Organization", "Person"]),
	name: z.string().optional(),
	alternateName: z.string().optional(),
	description: z.string().optional(),
	logo: mediaReferenceResponseSchema.optional(),
	url: z.string().optional(),
	email: z.string().optional(),
	telephone: z.string().optional(),
	address: postalAddressSchema.optional(),
	areaServed: z.array(z.string()).optional(),
	foundingDate: z.string().optional(),
	identifiers: z.array(organizationIdentifierSchema).optional(),
	policies: organizationPoliciesSchema.optional(),
	jobTitle: z.string().optional(),
	bylineId: z.string().optional(),
	links: z.array(profileLinkResponseSchema),
});
