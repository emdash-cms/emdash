import type { SiteIdentity, SiteIdentityInput } from "../identity/types.js";

export type {
	ProfileLink,
	ProfileLinkInput,
	SiteIdentity,
	SiteIdentityInput,
	PostalAddress,
	OrganizationIdentifier,
	OrganizationPolicies,
} from "../identity/types.js";

/**
 * Media reference for logo/favicon/seo.defaultOgImage.
 *
 * Stored shape is just `{ mediaId, alt? }`. The remaining fields are
 * populated by `resolveMediaReference` on read so templates can emit
 * correct head tags without a second round-trip to the media table.
 */
export interface MediaReference {
	mediaId: string;
	alt?: string;
	/** Resolved URL. Populated by `resolveMediaReference`; absent on raw stored values. */
	url?: string;
	/** Stored MIME type (e.g. `image/svg+xml`). Populated alongside `url`. */
	contentType?: string;
	/** Pixel width if known. Populated alongside `url`. */
	width?: number;
	/** Pixel height if known. Populated alongside `url`. */
	height?: number;
}

/** Site-level SEO settings */
export interface SeoSettings {
	/** Separator between page title and site title (e.g., " | ", " — ") */
	titleSeparator?: string;
	/** Default OG image when content has no seo_image */
	defaultOgImage?: MediaReference;
	/** Custom robots.txt content. If unset, a default is generated. */
	robotsTxt?: string;
	/** Add rules to robots.txt that ask AI crawlers not to use the site for training. */
	disallowAiTraining?: boolean;
	/** Google Search Console verification meta tag content */
	googleVerification?: string;
	/** Bing Webmaster Tools verification meta tag content */
	bingVerification?: string;
}

/** Site settings schema */
export interface SiteSettings {
	// Identity
	title: string;
	tagline?: string;
	logo?: MediaReference;
	favicon?: MediaReference;

	// URLs
	url?: string;

	/**
	 * Asks search engines not to index the site with a `noindex` robots tag
	 * until it goes live. Sites created through the setup wizard
	 * start in staging; an absent value means live.
	 */
	staging?: boolean;

	// Display
	postsPerPage: number;
	dateFormat: string;
	timezone: string;

	// Identity & Social
	/** Canonical site identity and publisher entity configuration (Organization or Person). */
	identity?: SiteIdentity;

	/**
	 * Deprecated backwards-compatible map for themes accessing `social.twitter`, etc.
	 * Automatically synthesized from identity links on read.
	 */
	social?: {
		twitter?: string;
		github?: string;
		facebook?: string;
		instagram?: string;
		linkedin?: string;
		youtube?: string;
	};

	// SEO
	seo?: SeoSettings;
}

/** Partial SEO update. `null` removes the configured default image. */
export interface SeoSettingsUpdate extends Omit<SeoSettings, "defaultOgImage"> {
	defaultOgImage?: MediaReference | null;
}

/** Site-settings write shape. `null` removes media references; omitted fields are unchanged. */
export interface SiteSettingsUpdate extends Omit<
	Partial<SiteSettings>,
	"logo" | "favicon" | "seo" | "identity"
> {
	logo?: MediaReference | null;
	favicon?: MediaReference | null;
	seo?: SeoSettingsUpdate;
	identity?: SiteIdentityInput | null;
}

/** Keys that are valid site settings */
export type SiteSettingKey = keyof SiteSettings;
