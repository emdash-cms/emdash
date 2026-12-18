import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { PREVIEW_LINK_LIFETIMES } from "./api/preview-links.js";

const LIFETIME_LABELS: Record<(typeof PREVIEW_LINK_LIFETIMES)[number], MessageDescriptor> = {
	3600: msg`1 hour`,
	86_400: msg`1 day`,
	604_800: msg`7 days`,
	1_209_600: msg`14 days`,
	2_592_000: msg`30 days`,
};

/** The share link lifetimes up to `max` seconds, with their labels. */
export function previewLinkLifetimeOptions(
	max: number = Number.POSITIVE_INFINITY,
): { seconds: number; label: MessageDescriptor }[] {
	return PREVIEW_LINK_LIFETIMES.filter((seconds) => seconds <= max).map((seconds) => ({
		seconds,
		label: LIFETIME_LABELS[seconds],
	}));
}

/** "in 6 days" for a time ahead of now, in the given locale. */
export function formatTimeUntil(iso: string, locale: string, now: number = Date.now()): string {
	const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
	if (seconds < 3600) return format.format(Math.max(1, Math.round(seconds / 60)), "minute");
	if (seconds < 86_400) return format.format(Math.round(seconds / 3600), "hour");
	return format.format(Math.round(seconds / 86_400), "day");
}
