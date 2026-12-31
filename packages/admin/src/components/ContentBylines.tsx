import { Tooltip } from "@cloudflare/kumo";
import { Trans, useLingui } from "@lingui/react/macro";

import type { BylineSummary, ContentItem } from "../lib/api.js";
import { getMediaThumbnailUrl, localMediaFileUrl } from "../lib/media-utils.js";
import { UserAvatar } from "./UserAvatar.js";

type Credit = NonNullable<ContentItem["bylines"]>[number];

const MAX_AVATARS = 3;
const AVATAR_PX = 20;
const AVATAR_OVERLAP_PX = 6;

const LIFT_PX = -4;
const LIFT_FALLOFF = 0.45;
const LIFT_SCALE = 1.05;
const LIFT_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SETTLE_EASE = "cubic-bezier(0.34, 3.85, 0.64, 1)";

const AVATAR_SELECTOR = "[data-byline-avatar]";
const SVG_KEY = /\.svg$/i;

function formatBylineNames(credits: readonly Credit[], locale: string): string {
	return new Intl.ListFormat(locale, { type: "conjunction" }).format(
		credits.map((credit) => credit.byline.displayName),
	);
}

export function bylineAvatarSlots(items: readonly ContentItem[]): number {
	return Math.min(MAX_AVATARS, Math.max(0, ...items.map((item) => item.bylines?.length ?? 0)));
}

/** A byline's picture, or the one generated for it, at the size a line of text takes. */
export function BylineAvatar({ byline }: { byline: BylineSummary }) {
	const avatar = byline.avatarStorageKey ? avatarUrls(byline.avatarStorageKey) : null;
	return (
		<UserAvatar
			size={AVATAR_PX}
			user={{
				id: byline.translationGroup ?? byline.id,
				name: byline.displayName,
				avatarUrl: avatar?.thumbnail ?? null,
			}}
			fallbackAvatarUrl={avatar?.original}
		/>
	);
}

export function ContentBylines({
	credits,
	slots,
}: {
	credits: readonly Credit[];
	/** How many avatars' room to reserve, so names in neighbouring rows start on one line. */
	slots: number;
}) {
	if (credits.length === 0) return null;

	return (
		<div className="grid grid-cols-[auto_minmax(4rem,auto)] items-center justify-start gap-2">
			<div
				aria-hidden="true"
				className="emdash-byline-avatars flex shrink-0 items-center"
				style={{ minWidth: slots * AVATAR_PX - (slots - 1) * AVATAR_OVERLAP_PX }}
				onPointerOver={(event) => {
					const avatar = avatarOf(event.currentTarget, event.target);
					if (avatar) lift(event.currentTarget, avatar);
					else settle(event.currentTarget);
				}}
				onPointerLeave={(event) => settle(event.currentTarget)}
			>
				{credits.slice(0, MAX_AVATARS).map(({ byline, source }, index) => {
					const { displayName } = byline;
					return (
						<Tooltip
							key={byline.id}
							content={
								source === "inferred" ? (
									<Trans>
										<bdi>{displayName}</bdi> (automatic)
									</Trans>
								) : (
									<bdi>{displayName}</bdi>
								)
							}
							render={
								<span
									data-byline-avatar=""
									className="inline-flex rounded-full"
									style={index > 0 ? { marginInlineStart: -AVATAR_OVERLAP_PX } : undefined}
								>
									<span className="inline-flex rounded-full ring-2 ring-kumo-base [tr[data-selected]_&]:ring-kumo-tint">
										<BylineAvatar byline={byline} />
									</span>
								</span>
							}
						/>
					);
				})}
			</div>
			<ContentBylineNames credits={credits} />
		</div>
	);
}

export function ContentBylineNames({ credits }: { credits: readonly Credit[] }) {
	const { t, i18n } = useLingui();
	const first = credits[0];
	if (!first) return null;

	const names = formatBylineNames(credits, i18n.locale);
	const automatic = first.source === "inferred";
	const label = automatic ? t`${names} (automatic)` : names;
	const more = credits.length - 1;

	return (
		<span className="min-w-0 @2xl:flex">
			<span aria-hidden="true" className="min-w-0 @max-2xl:wrap-anywhere @2xl:flex" title={label}>
				<bdi className="@2xl:truncate">{first.byline.displayName}</bdi>
				{(automatic || more > 0) && (
					<span className="ms-1 shrink-0 text-kumo-subtle">
						{automatic ? t`(automatic)` : t`+${more}`}
					</span>
				)}
			</span>
			{/* RowMeta sets white-space on its descendants; sr-only text must not wrap. */}
			<span className="sr-only whitespace-nowrap!">{label}</span>
		</span>
	);
}

function avatarUrls(storageKey: string) {
	const original = localMediaFileUrl(storageKey);
	if (!original) return null;
	const mimeType = SVG_KEY.test(storageKey) ? "image/svg+xml" : "image/*";
	return { original, thumbnail: getMediaThumbnailUrl(original, mimeType, AVATAR_PX * 2) };
}

function avatarOf(group: HTMLElement, target: EventTarget): HTMLElement | null {
	if (!(target instanceof Element)) return null;
	const avatar = target.closest<HTMLElement>(AVATAR_SELECTOR);
	return avatar?.parentElement === group ? avatar : null;
}

/** Writes the styles directly, so hovering renders nothing. */
function lift(group: HTMLElement, active: HTMLElement) {
	const avatars = group.querySelectorAll<HTMLElement>(`:scope > ${AVATAR_SELECTOR}`);
	const index = Array.prototype.indexOf.call(avatars, active);
	group.style.setProperty("--emdash-byline-ease", LIFT_EASE);
	avatars.forEach((avatar, position) => {
		const shift = LIFT_PX * LIFT_FALLOFF ** Math.abs(position - index);
		avatar.style.setProperty("--shift", `${Math.round(shift * 100) / 100}px`);
		avatar.style.setProperty("--scale-active", position === index ? String(LIFT_SCALE) : "1");
	});
}

function settle(group: HTMLElement) {
	group.style.setProperty("--emdash-byline-ease", SETTLE_EASE);
	for (const avatar of group.querySelectorAll<HTMLElement>(`:scope > ${AVATAR_SELECTOR}`)) {
		avatar.style.setProperty("--shift", "0px");
		avatar.style.setProperty("--scale-active", "1");
	}
}
