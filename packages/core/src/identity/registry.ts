import { hasWellFormedUnicode } from "@emdash-cms/internal-utils/profile-link-validation";

const HTTP_URL_RE = /^https?:\/\//i;
const LEADING_AT_RE = /^@/;
const LEADING_WWW_RE = /^www\./;
const YOUTUBE_CHANNEL_ID_RE = /^UC[\w-]{22}$/;
const NON_DIGIT_RE = /\D/g;
const MASTODON_USER_INSTANCE_RE = /^([^@]+)@([^@]+)$/;
const REDDIT_USER_PREFIX_RE = /^u\//;
const LINKEDIN_PREFIX_RE = /^\/?(in\/|company\/)?/;
const TWITTER_RESERVED_PATHS = new Set(["home", "explore", "notifications", "messages"]);

export interface PlatformDefinition {
	key: string;
	displayName: string;
	iconName: string;
	placeholder?: string;
	handleOnly?: boolean;
	/**
	 * Builds an absolute https URL from a handle, ID, or existing URL.
	 * Returns null if the platform is handle-only or if the value cannot form a valid URL.
	 */
	buildProfileUrl?: (value: string) => string | null;
	/**
	 * Extracts the concise username/handle from an absolute profile URL for legacy sync.
	 * Returns null if extraction is not supported or does not match platform URL structure.
	 */
	extractHandle?: (url: string) => string | null;
}

/**
 * Factory for standard handle-based URL builders.
 * Automatically accepts existing http(s) URLs or replaces {handle} with the stripped handle.
 */
export function patternUrlBuilder(template: string): (raw: string) => string | null {
	return (raw: string) => {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		if (HTTP_URL_RE.test(trimmed)) return trimmed;
		const handle = trimmed.replace(LEADING_AT_RE, "");
		if (!handle) return null;
		const marker = "__PROFILE_HANDLE__";
		const url = new URL(template.replace("{handle}", marker));
		url.pathname = url.pathname.replace(marker, encodeURIComponent(handle));
		return url.toString();
	};
}

const PLATFORMS: Record<string, PlatformDefinition> = {
	twitter: {
		key: "twitter",
		displayName: "X (Twitter)",
		iconName: "twitter",
		placeholder: "@username or https://x.com/username",
		buildProfileUrl: patternUrlBuilder("https://x.com/{handle}"),
		extractHandle: (urlStr: string) => {
			const trimmed = urlStr.trim();
			if (!trimmed) return null;
			if (!trimmed.includes("://")) {
				return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
			}
			try {
				const parsed = new URL(trimmed);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "twitter.com" && host !== "x.com") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (parts.length === 1 && !TWITTER_RESERVED_PATHS.has(parts[0].toLowerCase())) {
					const h = parts[0].replace(LEADING_AT_RE, "");
					return `@${h}`;
				}
				return null;
			} catch {
				return null;
			}
		},
	},
	github: {
		key: "github",
		displayName: "GitHub",
		iconName: "github",
		placeholder: "username or https://github.com/username",
		buildProfileUrl: patternUrlBuilder("https://github.com/{handle}"),
		extractHandle: (urlStr: string) => {
			try {
				const parsed = new URL(urlStr);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "github.com") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				return parts.length === 1 ? parts[0] : null;
			} catch {
				return null;
			}
		},
	},
	facebook: {
		key: "facebook",
		displayName: "Facebook",
		iconName: "facebook",
		placeholder: "username or https://facebook.com/username",
		buildProfileUrl: patternUrlBuilder("https://facebook.com/{handle}"),
		extractHandle: (urlStr: string) => {
			try {
				const parsed = new URL(urlStr);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "facebook.com" && host !== "fb.com") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				return parts.length === 1 ? parts[0] : null;
			} catch {
				return null;
			}
		},
	},
	instagram: {
		key: "instagram",
		displayName: "Instagram",
		iconName: "instagram",
		placeholder: "@username or https://instagram.com/username",
		buildProfileUrl: patternUrlBuilder("https://instagram.com/{handle}"),
		extractHandle: (urlStr: string) => {
			try {
				const parsed = new URL(urlStr);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "instagram.com") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				return parts.length === 1 ? parts[0] : null;
			} catch {
				return null;
			}
		},
	},
	linkedin: {
		key: "linkedin",
		displayName: "LinkedIn",
		iconName: "linkedin",
		placeholder: "in/username or https://linkedin.com/in/username",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			const clean = trimmed.replace(LINKEDIN_PREFIX_RE, "");
			if (!clean) return null;
			const prefix = trimmed.startsWith("company/") ? "company" : "in";
			const url = new URL("https://linkedin.com/");
			url.pathname = `/${prefix}/${encodeURIComponent(clean)}`;
			return url.toString();
		},
		extractHandle: (urlStr: string) => {
			try {
				const parsed = new URL(urlStr);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "linkedin.com") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (parts.length >= 2 && (parts[0] === "in" || parts[0] === "company")) {
					return `${parts[0]}/${parts[1]}`;
				}
				return parts.length === 1 ? parts[0] : null;
			} catch {
				return null;
			}
		},
	},
	youtube: {
		key: "youtube",
		displayName: "YouTube",
		iconName: "youtube",
		placeholder: "@channel or https://youtube.com/@channel",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			if (YOUTUBE_CHANNEL_ID_RE.test(trimmed)) {
				const url = new URL("https://youtube.com/");
				url.pathname = `/channel/${encodeURIComponent(trimmed)}`;
				return url.toString();
			}
			const handle = trimmed.replace(LEADING_AT_RE, "");
			if (!handle) return null;
			const url = new URL("https://youtube.com/");
			url.pathname = `/@${encodeURIComponent(handle)}`;
			return url.toString();
		},
		extractHandle: (urlStr: string) => {
			try {
				const parsed = new URL(urlStr);
				const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
				if (host !== "youtube.com" && host !== "youtu.be") return null;
				const parts = parsed.pathname.split("/").filter(Boolean);
				if (parts.length === 1 && parts[0].startsWith("@")) {
					return parts[0].substring(1);
				}
				if (parts.length === 2 && parts[0] === "channel") {
					return parts[1];
				}
				return null;
			} catch {
				return null;
			}
		},
	},
	mastodon: {
		key: "mastodon",
		displayName: "Mastodon",
		iconName: "mastodon",
		placeholder: "https://mastodon.social/@username or @user@instance.social",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			const match = trimmed.replace(LEADING_AT_RE, "").match(MASTODON_USER_INSTANCE_RE);
			if (match) {
				const [, user, instance] = match;
				return `https://${instance}/@${encodeURIComponent(user)}`;
			}
			return null;
		},
	},
	bluesky: {
		key: "bluesky",
		displayName: "Bluesky",
		iconName: "bluesky",
		placeholder: "username.bsky.social or https://bsky.app/profile/...",
		buildProfileUrl: patternUrlBuilder("https://bsky.app/profile/{handle}"),
	},
	threads: {
		key: "threads",
		displayName: "Threads",
		iconName: "threads",
		placeholder: "@username or https://threads.net/@username",
		buildProfileUrl: patternUrlBuilder("https://threads.net/@{handle}"),
	},
	wechat: {
		key: "wechat",
		displayName: "WeChat",
		iconName: "wechat",
		placeholder: "WeChat ID (handle only)",
		handleOnly: true,
	},
	telegram: {
		key: "telegram",
		displayName: "Telegram",
		iconName: "telegram",
		placeholder: "@username or https://t.me/username",
		buildProfileUrl: patternUrlBuilder("https://t.me/{handle}"),
	},
	whatsapp: {
		key: "whatsapp",
		displayName: "WhatsApp",
		iconName: "whatsapp",
		placeholder: "Phone number with country code (e.g. 15551234567)",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			const digits = trimmed.replace(NON_DIGIT_RE, "");
			if (!digits) return null;
			const url = new URL("https://wa.me/");
			url.pathname = `/${encodeURIComponent(digits)}`;
			return url.toString();
		},
	},
	reddit: {
		key: "reddit",
		displayName: "Reddit",
		iconName: "reddit",
		placeholder: "username or https://reddit.com/user/username",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			const user = trimmed.replace(REDDIT_USER_PREFIX_RE, "").replace(LEADING_AT_RE, "");
			if (!user) return null;
			const url = new URL("https://reddit.com/");
			url.pathname = `/user/${encodeURIComponent(user)}`;
			return url.toString();
		},
	},
	twitch: {
		key: "twitch",
		displayName: "Twitch",
		iconName: "twitch",
		placeholder: "channel or https://twitch.tv/channel",
		buildProfileUrl: patternUrlBuilder("https://twitch.tv/{handle}"),
	},
	tiktok: {
		key: "tiktok",
		displayName: "TikTok",
		iconName: "tiktok",
		placeholder: "@username or https://tiktok.com/@username",
		buildProfileUrl: patternUrlBuilder("https://tiktok.com/@{handle}"),
	},
	discord: {
		key: "discord",
		displayName: "Discord",
		iconName: "discord",
		placeholder: "Invite code or https://discord.gg/invite",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			if (HTTP_URL_RE.test(trimmed)) return trimmed;
			const url = new URL("https://discord.gg/");
			url.pathname = `/${encodeURIComponent(trimmed)}`;
			return url.toString();
		},
	},
	custom: {
		key: "custom",
		displayName: "Custom Link",
		iconName: "link",
		placeholder: "https://...",
		buildProfileUrl: (raw: string) => {
			const trimmed = raw.trim();
			return HTTP_URL_RE.test(trimmed) ? trimmed : null;
		},
	},
};

/** Legacy `site:social` platform keys synced alongside `site:identity`. */
export const LEGACY_PLATFORM_KEYS = [
	"twitter",
	"github",
	"facebook",
	"instagram",
	"linkedin",
	"youtube",
] as const;

/** Union type of legacy social platform keys. */
export type LegacyPlatformKey = (typeof LEGACY_PLATFORM_KEYS)[number];

/** Looks up a platform definition by key (case-insensitive). */
export function getPlatform(key: string): PlatformDefinition | undefined {
	return PLATFORMS[key.toLowerCase()];
}

/** Returns all registered platform definitions. */
export function getAllPlatforms(): PlatformDefinition[] {
	return Object.values(PLATFORMS);
}

/**
 * Dynamically register or override a platform definition (e.g. from plugins or themes).
 */
export function registerPlatform(definition: PlatformDefinition): void {
	PLATFORMS[definition.key.toLowerCase()] = definition;
}

/**
 * Resolves a profile link's raw value into an absolute https URL if possible.
 * Returns null if the value is not a URL and cannot be converted to one.
 */
export function resolveProfileUrl(platform: string, value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (!hasWellFormedUnicode(trimmed)) return null;
	const def = getPlatform(platform);
	if (def?.handleOnly) return null;
	if (def?.buildProfileUrl) {
		const url = def.buildProfileUrl(trimmed);
		return url && HTTP_URL_RE.test(url) ? url : null;
	}
	if (def) return null;
	return HTTP_URL_RE.test(trimmed) ? trimmed : null;
}

/**
 * Extracts a handle from an absolute URL for a legacy platform.
 */
export function extractLegacyHandle(platform: string, urlStr: string): string | null {
	const def = getPlatform(platform);
	return def?.extractHandle ? def.extractHandle(urlStr) : null;
}
