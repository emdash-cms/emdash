import { Tooltip } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";

import type { ContentItem } from "../lib/api.js";
import { localMediaFileUrl } from "../lib/media-utils.js";
import { cn } from "../lib/utils.js";
import { UserAvatar } from "./UserAvatar.js";

type Credit = NonNullable<ContentItem["bylines"]>[number];

const MAX_AVATARS = 3;
const AVATAR_PX = 20;

const LIFT_PX = -4;
const LIFT_FALLOFF = 0.45;
const LIFT_SCALE = 1.05;
const LIFT_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SETTLE_EASE = "cubic-bezier(0.34, 3.85, 0.64, 1)";

const AVATAR_SELECTOR = "[data-byline-avatar]";

function formatBylineNames(credits: readonly Credit[], locale: string): string {
	return new Intl.ListFormat(locale, { type: "conjunction" }).format(
		credits.map((credit) => credit.byline.displayName),
	);
}

export function ContentBylines({ credits }: { credits: readonly Credit[] }) {
	if (credits.length === 0) return null;

	return (
		<div className="grid grid-cols-[auto_minmax(4rem,auto)] items-center justify-start gap-2">
			<div
				aria-hidden="true"
				className="emdash-byline-avatars flex shrink-0 items-center"
				onPointerOver={(event) => {
					const avatar = avatarOf(event.currentTarget, event.target);
					if (avatar) lift(event.currentTarget, avatar);
				}}
				onPointerLeave={(event) => settle(event.currentTarget)}
			>
				{credits.slice(0, MAX_AVATARS).map(({ byline }, index) => (
					<Tooltip
						key={byline.id}
						content={byline.displayName}
						render={
							<span
								data-byline-avatar=""
								className={cn(
									"inline-flex rounded-full ring-2 ring-kumo-base [tr[data-selected]_&]:ring-kumo-tint",
									index > 0 && "-ms-1.5",
								)}
							>
								<UserAvatar
									size={AVATAR_PX}
									user={{
										id: byline.id,
										name: byline.displayName,
										avatarUrl: byline.avatarStorageKey
											? localMediaFileUrl(byline.avatarStorageKey) || null
											: null,
									}}
								/>
							</span>
						}
					/>
				))}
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
	const more = credits.length - 1;

	return (
		<span className="flex min-w-0">
			<span aria-hidden="true" className="flex min-w-0" title={names}>
				<span className="truncate">{first.byline.displayName}</span>
				{more > 0 && <span className="ms-1 shrink-0 text-kumo-subtle">{t`+${more}`}</span>}
			</span>
			<span className="sr-only">{names}</span>
		</span>
	);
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
