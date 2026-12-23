import { isRecord } from "../plugin-utils.js";
import { extractLegacyHandle, getPlatform, LEGACY_PLATFORM_KEYS } from "./registry.js";
import { validateProfileLinkValue } from "./schemas.js";
import type { ProfileLink } from "./types.js";

const KNOWN_LEGACY_PLATFORMS = new Set<string>(LEGACY_PLATFORM_KEYS);
const PLATFORM_KEY_RE = /^[a-z0-9_-]+$/;

const LEGACY_PLATFORM_LABELS: Record<string, string> = {
	twitter: "X (Twitter)",
	github: "GitHub",
	facebook: "Facebook",
	instagram: "Instagram",
	linkedin: "LinkedIn",
	youtube: "YouTube",
};

/**
 * Normalizes an array of ProfileLinks.
 * Enforces unique IDs, trims values, ignores forbidden URI schemes, and sets defaults.
 */
export function normalizeProfileLinks(links: unknown): ProfileLink[] {
	if (!Array.isArray(links)) return [];
	const seenIds = new Set<string>();
	const normalized: ProfileLink[] = [];

	for (const raw of links) {
		if (!isRecord(raw)) continue;
		const item = raw;
		if (typeof item.value !== "string" || !item.value.trim()) continue;
		const value = item.value.trim();
		if (value.length > 2048) continue;

		const platform =
			typeof item.platform === "string" && item.platform.trim()
				? item.platform.trim().toLowerCase()
				: "custom";
		if (validateProfileLinkValue(platform, value) !== null) continue;
		const def = getPlatform(platform);
		const label =
			typeof item.label === "string" && item.label.trim()
				? item.label.trim()
				: (def?.displayName ??
					(platform === "custom"
						? "Custom Link"
						: platform.charAt(0).toUpperCase() + platform.slice(1)));

		const sameAs = item.sameAs === true;
		const relMe = item.relMe === true;

		let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `link-${platform}`;
		if (seenIds.has(id)) {
			let counter = 1;
			while (seenIds.has(`${id}-${counter}`)) {
				counter++;
			}
			id = `${id}-${counter}`;
		}
		seenIds.add(id);

		normalized.push({
			id,
			platform,
			label,
			value,
			sameAs,
			relMe,
		});
		if (normalized.length >= 50) break;
	}
	return normalized;
}

/**
 * Converts a legacy site:social map into canonical ProfileLink array.
 * Emits sameAs: true and relMe: false by default for legacy profiles.
 */
export function legacySocialToProfileLinks(
	social: Record<string, unknown> | null | undefined,
): ProfileLink[] {
	if (!social || typeof social !== "object") return [];
	const links: ProfileLink[] = [];
	for (const [platform, raw] of Object.entries(social)) {
		if (typeof raw !== "string" || !raw.trim()) continue;
		const platformKey = platform.toLowerCase();
		const def = getPlatform(platformKey);
		links.push({
			id: `legacy-${platformKey}`,
			platform: platformKey,
			label: def?.displayName ?? (LEGACY_PLATFORM_LABELS[platformKey] || platform),
			value: raw.trim(),
			sameAs: true,
			relMe: false,
		});
	}
	return links;
}

/**
 * Extracts legacy site:social key-value map from ProfileLinks.
 * Uses the first matching link for each of the 6 legacy platforms.
 */
export function profileLinksToLegacySocial(
	links: ProfileLink[] | undefined,
): Record<string, string | undefined> {
	const result: Record<string, string | undefined> = {};
	if (!links || !Array.isArray(links)) return result;
	for (const link of links) {
		if (!link || typeof link !== "object") continue;
		const platform = link.platform?.toLowerCase();
		if (
			platform &&
			KNOWN_LEGACY_PLATFORMS.has(platform) &&
			link.value &&
			result[platform] === undefined
		) {
			const handle = extractLegacyHandle(platform, link.value);
			result[platform] = handle || link.value;
		}
	}
	return result;
}

export function validateLegacySocialPatch(patch: Record<string, unknown>): void {
	for (const [platform, rawValue] of Object.entries(patch)) {
		if (!KNOWN_LEGACY_PLATFORMS.has(platform)) {
			throw new Error(`Unsupported legacy social platform "${platform}"`);
		}
		if (rawValue === null || rawValue === undefined) continue;
		if (typeof rawValue !== "string") {
			throw new Error(`Invalid ${platform} profile value: expected a string`);
		}
		const value = rawValue.trim();
		if (!value) continue;
		const error = validateProfileLinkValue(platform, value);
		if (error) throw new Error(`Invalid ${platform} profile value: ${error}`);
	}
}

/**
 * Non-destructively merges updates from a legacy site:social patch into ProfileLinks.
 * Leaves custom links and switches untouched.
 */
export function mergeLegacySocialPatchIntoIdentityLinks(
	existingLinks: ProfileLink[],
	patch: Record<string, unknown>,
): ProfileLink[] {
	validateLegacySocialPatch(patch);
	const links = [...existingLinks];

	for (const [platform, rawValue] of Object.entries(patch)) {
		const platformKey = platform.toLowerCase();
		const existingIndex = links.findIndex((l) => l.platform?.toLowerCase() === platformKey);

		if (rawValue === null || rawValue === "" || rawValue === undefined) {
			if (existingIndex !== -1) {
				links.splice(existingIndex, 1);
			}
			continue;
		}

		if (typeof rawValue !== "string" || !rawValue.trim()) continue;
		const val = rawValue.trim();

		if (existingIndex !== -1) {
			const current = links[existingIndex];
			links[existingIndex] = {
				...current,
				value: val,
			};
		} else {
			const def = getPlatform(platformKey);
			links.push({
				id: `legacy-${platformKey}`,
				platform: platformKey,
				label: def?.displayName ?? (LEGACY_PLATFORM_LABELS[platformKey] || platformKey),
				value: val,
				sameAs: true,
				relMe: false,
			});
		}
	}

	return links;
}

/**
 * Returns only the profile links that pass validation, logging each dropped
 * entry with the `[seo]` prefix. Used on read/output paths: invalid stored
 * links stay in storage for the admin to surface and fix, but never reach
 * rendered structured data or identity tags.
 */
export function filterValidProfileLinks(
	links: unknown,
	source = "profile links",
	options: { log?: boolean } = {},
): ProfileLink[] {
	const log = options.log !== false;
	if (!Array.isArray(links)) {
		if (log && links !== undefined && links !== null) {
			console.warn(`[seo] Ignoring invalid ${source}: expected a list`);
		}
		return [];
	}

	const seenIds = new Set<string>();
	const valid: ProfileLink[] = [];

	for (const [index, raw] of links.entries()) {
		if (!isRecord(raw)) {
			if (log) {
				console.warn(
					`[seo] Ignoring invalid profile link in ${source} at index ${index}: not an object`,
				);
			}
			continue;
		}
		const item = raw;
		const id = typeof item.id === "string" ? item.id.trim() : "";
		const platform = typeof item.platform === "string" ? item.platform.trim().toLowerCase() : "";
		const value = typeof item.value === "string" ? item.value.trim() : "";
		const label = typeof item.label === "string" ? item.label.trim() : undefined;

		let reason: string | null = null;
		if (!id) reason = "missing id";
		else if (id.length > 64) reason = "id exceeds 64 characters";
		else if (seenIds.has(id)) reason = "duplicate id";
		else if (!platform || platform.length > 32 || !PLATFORM_KEY_RE.test(platform)) {
			reason = "invalid platform";
		} else if (label !== undefined && label.length > 100) reason = "label exceeds 100 characters";
		else if (platform === "custom" && !label) reason = "label is required for custom links";
		else if (!value) reason = "empty value";
		else {
			const error = validateProfileLinkValue(platform, value);
			if (error) reason = error;
		}

		if (reason) {
			if (log) {
				console.warn(
					`[seo] Ignoring invalid profile link in ${source} at index ${index}: ${reason}`,
				);
			}
			continue;
		}
		if (valid.length >= 50) {
			if (log) {
				console.warn(
					`[seo] Ignoring extra profile link in ${source} at index ${index}: list exceeds 50 links`,
				);
			}
			continue;
		}

		seenIds.add(id);
		valid.push({
			id,
			platform,
			...(label ? { label } : {}),
			value,
			sameAs: item.sameAs === true,
			relMe: item.relMe === true,
		});
	}

	return valid;
}
