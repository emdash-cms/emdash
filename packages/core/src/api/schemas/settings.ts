import { z } from "zod";

import {
	siteIdentityInputSchema,
	siteIdentityResponseSchema,
	validateProfileLinkValue,
} from "../../identity/schemas.js";
import { httpUrl } from "./common.js";

// ---------------------------------------------------------------------------
// Settings: Input schemas
//
// Media references on write are just `{ mediaId, alt? }` -- the resolved
// fields (`url`, `contentType`, `width`, `height`) are server-computed and
// stripped from any submitted body via Zod's default strip mode. See
// `packages/core/src/settings/types.ts` for the in-memory shape.
// ---------------------------------------------------------------------------

const mediaReferenceInput = z.object({
	mediaId: z.string(),
	alt: z.string().optional(),
});

const socialSettings = z
	.object({
		twitter: z.string().optional(),
		github: z.string().optional(),
		facebook: z.string().optional(),
		instagram: z.string().optional(),
		linkedin: z.string().optional(),
		youtube: z.string().optional(),
	})
	.strict()
	.superRefine((social, context) => {
		for (const [platform, value] of Object.entries(social)) {
			if (typeof value !== "string" || !value.trim()) continue;
			const error = validateProfileLinkValue(platform, value);
			if (error) context.addIssue({ code: "custom", path: [platform], message: error });
		}
	});

export const socialLinkInput = z.object({
	id: z.string().max(64).optional(),
	platform: z
		.string()
		.max(32)
		.regex(/^[a-z0-9_-]+$/)
		.optional(),
	label: z.string().min(1).max(100),
	url: httpUrl.max(2048),
	relMe: z.boolean().optional(),
});

export const socialLinkResponse = z.object({
	id: z.string(),
	platform: z.string().optional(),
	label: z.string(),
	url: z.string(),
	relMe: z.boolean().optional(),
});

const seoSettingsInput = z.object({
	titleSeparator: z.string().max(10).optional(),
	defaultOgImage: mediaReferenceInput.nullable().optional(),
	robotsTxt: z.string().max(5000).optional(),
	disallowAiTraining: z.boolean().optional(),
	googleVerification: z.string().max(100).optional(),
	bingVerification: z.string().max(100).optional(),
});

export const settingsUpdateBody = z
	.object({
		title: z.string().optional(),
		tagline: z.string().optional(),
		logo: mediaReferenceInput.nullable().optional(),
		favicon: mediaReferenceInput.nullable().optional(),
		url: z.union([httpUrl, z.literal("")]).optional(),
		staging: z.boolean().optional(),
		postsPerPage: z.number().int().min(1).max(100).optional(),
		dateFormat: z.string().optional(),
		timezone: z.string().optional(),
		identity: siteIdentityInputSchema.nullable().optional(),
		social: socialSettings.optional(),
		seo: seoSettingsInput.optional(),
	})
	.meta({ id: "SettingsUpdateBody" });

// ---------------------------------------------------------------------------
// Settings: Response schemas
//
// Responses carry the resolved fields populated by `resolveMediaReference`
// in `settings/index.ts`. Generated OpenAPI clients need to see them so
// they don't have to re-resolve the URL on the client. Fields stay
// optional because the resolver returns the bare ref if the underlying
// media row was deleted (orphaned reference).
// ---------------------------------------------------------------------------

const mediaReferenceResponse = z.object({
	mediaId: z.string(),
	alt: z.string().optional(),
	/** Resolved media file URL; absent if the underlying row is missing. */
	url: z.string().optional(),
	/** Stored MIME type (e.g. `image/svg+xml`). Populated alongside `url`. */
	contentType: z.string().optional(),
	/** Pixel width if known. Populated alongside `url`. */
	width: z.number().int().optional(),
	/** Pixel height if known. Populated alongside `url`. */
	height: z.number().int().optional(),
});

const seoSettingsResponse = z.object({
	titleSeparator: z.string().max(10).optional(),
	defaultOgImage: mediaReferenceResponse.optional(),
	robotsTxt: z.string().max(5000).optional(),
	disallowAiTraining: z.boolean().optional(),
	googleVerification: z.string().max(100).optional(),
	bingVerification: z.string().max(100).optional(),
});

export const siteSettingsSchema = z
	.object({
		title: z.string().optional(),
		tagline: z.string().optional(),
		logo: mediaReferenceResponse.optional(),
		favicon: mediaReferenceResponse.optional(),
		url: z.string().optional(),
		staging: z.boolean().optional(),
		postsPerPage: z.number().int().optional(),
		dateFormat: z.string().optional(),
		timezone: z.string().optional(),
		identity: siteIdentityResponseSchema.optional(),
		social: socialSettings.optional(),
		seo: seoSettingsResponse.optional(),
	})
	.meta({ id: "SiteSettings" });

// ---------------------------------------------------------------------------
// Cache invalidation
// ---------------------------------------------------------------------------

export const MAX_CACHE_INVALIDATE_TARGETS = 100;
export const MAX_CACHE_TAG_LENGTH = 1024;

export const cacheInvalidateEntryInput = z.object({
	collection: z.string().min(1),
	id: z.string().min(1),
	locale: z.string().min(1).optional(),
});

export type CacheInvalidateEntryInput = z.infer<typeof cacheInvalidateEntryInput>;

const cacheInvalidatePath = z
	.string()
	.min(1)
	.regex(/^\/(?!\/)[^?#]*$/, {
		message: "Path must start with '/', must not start with '//', and must not contain '?' or '#'",
	});

const cacheInvalidateTag = z
	.string()
	.min(1)
	.max(MAX_CACHE_TAG_LENGTH)
	.regex(/^[^,]+$/, {
		message: "Tag must not contain commas",
	});

const cacheInvalidateAllBody = z
	.object({
		all: z.literal(true),
		entries: z.never().optional(),
		paths: z.never().optional(),
		tags: z.never().optional(),
	})
	.strict();

const cacheInvalidateTargetsBase = z.object({
	all: z.literal(false).optional(),
	entries: z.array(cacheInvalidateEntryInput).max(MAX_CACHE_INVALIDATE_TARGETS).optional(),
	paths: z.array(cacheInvalidatePath).max(MAX_CACHE_INVALIDATE_TARGETS).optional(),
	tags: z.array(cacheInvalidateTag).max(MAX_CACHE_INVALIDATE_TARGETS).optional(),
});

const cacheInvalidateTargetsWithEntries = cacheInvalidateTargetsBase.extend({
	entries: z.array(cacheInvalidateEntryInput).min(1).max(MAX_CACHE_INVALIDATE_TARGETS),
});

const cacheInvalidateTargetsWithPaths = cacheInvalidateTargetsBase.extend({
	paths: z.array(cacheInvalidatePath).min(1).max(MAX_CACHE_INVALIDATE_TARGETS),
});

const cacheInvalidateTargetsWithTags = cacheInvalidateTargetsBase.extend({
	tags: z.array(cacheInvalidateTag).min(1).max(MAX_CACHE_INVALIDATE_TARGETS),
});

export const cacheInvalidateBody = z
	.union([
		cacheInvalidateAllBody,
		cacheInvalidateTargetsWithEntries,
		cacheInvalidateTargetsWithPaths,
		cacheInvalidateTargetsWithTags,
	])
	.superRefine((data, ctx) => {
		if (data.all === true) {
			return;
		}
		const targetCount =
			(data.entries?.length ?? 0) + (data.paths?.length ?? 0) + (data.tags?.length ?? 0);
		if (targetCount > MAX_CACHE_INVALIDATE_TARGETS) {
			ctx.addIssue({
				code: "custom",
				message: `A request can contain at most ${MAX_CACHE_INVALIDATE_TARGETS} targets`,
			});
		}
	})
	.meta({
		id: "CacheInvalidateBody",
		description:
			"Invalidate either all EmDash content and chrome caches (`all: true` on its own) or up to 100 combined entries, paths, and tags. When route caching is enabled, requests are also capped at 10 route-cache purge requests.",
	});

export type CacheInvalidateBody = z.infer<typeof cacheInvalidateBody>;

export const cacheRouteLayerStatus = z.enum(["invalidated", "not_configured"]);
export const cacheObjectLayerStatus = z.enum(["invalidated", "not_configured", "not_requested"]);

export const cacheInvalidateResponseSchema = z
	.object({
		routeCache: cacheRouteLayerStatus,
		objectCache: cacheObjectLayerStatus,
		tags: z.array(z.string()),
		paths: z.array(z.string()),
	})
	.meta({ id: "CacheInvalidateResponse" });

export type CacheInvalidateResponse = z.infer<typeof cacheInvalidateResponseSchema>;
