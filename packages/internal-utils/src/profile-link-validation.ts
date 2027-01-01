export const PLATFORM_URL_DOMAINS: Record<string, string[]> = {
	github: ["github.com"],
	twitter: ["x.com", "twitter.com"],
	telegram: ["t.me", "telegram.me"],
	bluesky: ["bsky.app"],
	threads: ["threads.net"],
	instagram: ["instagram.com"],
	tiktok: ["tiktok.com"],
	youtube: ["youtube.com", "youtu.be"],
	linkedin: ["linkedin.com"],
	facebook: ["facebook.com", "fb.com"],
	reddit: ["reddit.com"],
};

export const PROFILE_LINK_VALUE_MAX_LENGTH = 2048;

export type ProfileLinkValueError =
	| { code: "empty" }
	| { code: "too-long" }
	| { code: "invalid-unicode" }
	| { code: "unsupported-scheme" }
	| { code: "wechat-url" }
	| { code: "platform-url"; platform: string; domain: string }
	| { code: "invalid-url" }
	| { code: "wechat-spaces" }
	| { code: "wechat-format" }
	| { code: "handle-spaces" }
	| { code: "github-format" }
	| { code: "twitter-format" }
	| { code: "telegram-format" }
	| { code: "bluesky-format" }
	| { code: "mastodon-format" };

const LEADING_WWW_RE = /^www\./;
const WHITESPACE_RE = /\s/;
const WECHAT_ID_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const GITHUB_HANDLE_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const TWITTER_HANDLE_RE = /^[a-zA-Z0-9_]{1,15}$/;
const TELEGRAM_HANDLE_RE = /^[a-zA-Z0-9_]{5,32}$/;
const BLUESKY_HOST_RE = /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const BLUESKY_HANDLE_RE = /^[a-zA-Z0-9_]{1,64}$/;
const MASTODON_HANDLE_RE = /^([^@\s]+)@([^@\s]+\.[a-zA-Z]{2,})$/;
const LEADING_AT_RE = /^@/;

export function hasWellFormedUnicode(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
			index++;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return false;
		}
	}
	return true;
}

export function validateProfileLinkValue(
	platform: string,
	value: string,
): ProfileLinkValueError | null {
	const trimmed = value.trim();
	if (!trimmed) return { code: "empty" };
	if (!hasWellFormedUnicode(trimmed)) return { code: "invalid-unicode" };
	if (trimmed.length > PROFILE_LINK_VALUE_MAX_LENGTH) return { code: "too-long" };

	let parsed: URL | null = null;
	try {
		parsed = new URL(trimmed);
	} catch {
		parsed = null;
	}

	if (parsed) {
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return { code: "unsupported-scheme" };
		}
		if (platform === "wechat") return { code: "wechat-url" };
		if (platform === "custom") return null;
		const allowedHosts = Object.hasOwn(PLATFORM_URL_DOMAINS, platform)
			? PLATFORM_URL_DOMAINS[platform]
			: undefined;
		const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
		if (
			allowedHosts &&
			!allowedHosts.some((domain) => host === domain || host.endsWith(`.${domain}`))
		) {
			const domain = allowedHosts[0];
			if (domain) return { code: "platform-url", platform, domain };
		}
		return null;
	}

	if (trimmed.includes("://")) return { code: "invalid-url" };
	if (platform === "custom") return null;

	if (platform === "wechat") {
		if (WHITESPACE_RE.test(trimmed)) return { code: "wechat-spaces" };
		if (!WECHAT_ID_RE.test(trimmed)) return { code: "wechat-format" };
		return null;
	}

	if (WHITESPACE_RE.test(trimmed)) return { code: "handle-spaces" };

	const cleanHandle = trimmed.replace(LEADING_AT_RE, "");
	if (platform === "github" && !GITHUB_HANDLE_RE.test(cleanHandle)) {
		return { code: "github-format" };
	}
	if (platform === "twitter" && !TWITTER_HANDLE_RE.test(cleanHandle)) {
		return { code: "twitter-format" };
	}
	if (platform === "telegram" && !TELEGRAM_HANDLE_RE.test(cleanHandle)) {
		return { code: "telegram-format" };
	}
	if (
		platform === "bluesky" &&
		!BLUESKY_HOST_RE.test(cleanHandle) &&
		!BLUESKY_HANDLE_RE.test(cleanHandle)
	) {
		return { code: "bluesky-format" };
	}
	if (platform === "mastodon" && !MASTODON_HANDLE_RE.test(cleanHandle)) {
		return { code: "mastodon-format" };
	}
	if (platform === "mastodon") {
		const instance = cleanHandle.slice(cleanHandle.indexOf("@") + 1);
		try {
			const instanceUrl = new URL(`https://${instance}`);
			if (instanceUrl.pathname !== "/" || instanceUrl.search || instanceUrl.hash) {
				return { code: "mastodon-format" };
			}
		} catch {
			return { code: "mastodon-format" };
		}
	}
	return null;
}

export function formatProfileLinkValueError(error: ProfileLinkValueError): string {
	switch (error.code) {
		case "empty":
			return "Value cannot be empty";
		case "too-long":
			return `Value exceeds maximum ${PROFILE_LINK_VALUE_MAX_LENGTH} characters`;
		case "invalid-unicode":
			return "Value contains invalid Unicode";
		case "unsupported-scheme":
			return "URL must use http or https scheme";
		case "wechat-url":
			return "WeChat ID must be a handle only, not a URL";
		case "platform-url":
			return `URL must be a ${error.domain} URL for ${error.platform}`;
		case "invalid-url":
			return "Invalid URL format";
		case "wechat-spaces":
			return "WeChat ID cannot contain spaces";
		case "wechat-format":
			return "WeChat ID must be 3-32 letters, numbers, hyphens, or underscores";
		case "handle-spaces":
			return "Handle cannot contain spaces";
		case "github-format":
			return "GitHub handle must be 1-39 letters, numbers, or hyphens";
		case "twitter-format":
			return "X/Twitter handle must be 1-15 letters, numbers, or underscores";
		case "telegram-format":
			return "Telegram handle must be 5-32 letters, numbers, or underscores";
		case "bluesky-format":
			return "Bluesky handle must be e.g. user.bsky.social";
		case "mastodon-format":
			return "Mastodon handle must be @user@instance (e.g. @user@mastodon.social) or a full profile URL";
	}
}
