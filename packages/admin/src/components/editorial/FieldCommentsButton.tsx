import { Button } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChatCircleText } from "@phosphor-icons/react";

import type { EditorialThread } from "../../lib/api/editorial-threads.js";
import { cn } from "../../lib/utils.js";
import { PHOTO_ACTION } from "../block-field-styles.js";

/** Open threads on each field, keyed by field name, oldest first. */
export function fieldThreadsByName(threads: EditorialThread[]): Map<string, EditorialThread[]> {
	const byName = new Map<string, EditorialThread[]>();
	for (const thread of threads) {
		if (thread.status !== "open" || thread.anchor.type !== "field") continue;
		const list = byName.get(thread.anchor.field) ?? [];
		list.push(thread);
		byName.set(thread.anchor.field, list);
	}
	return byName;
}

/** How tall a field's first line stands, which a comment control in the page's margin centers on. */
const FIRST_LINE = {
	title: "h-10 sm:h-12",
	compactTitle: "h-8",
	lead: "h-7",
	property: "h-5 @md/header:h-8",
	prompt: "h-6 pointer-coarse:h-8",
	page: "h-5",
	blocks: "h-7",
} as const;

/**
 * Where a field's comment control sits. `label`: at the end of the field's label row. `photo`: in
 * the row of actions over a photo, with their backing. Otherwise in the page's margin beside the
 * field's first line, where it takes no width from the writing.
 */
export type FieldCommentsPlace = "label" | "photo" | keyof typeof FIRST_LINE;

// The margin is 1rem on a phone. The control fills it there, and takes a tap from a little over
// the end of the line too.
const MARGIN =
	"relative max-sm:w-(--emdash-editor-gutter) max-sm:justify-center max-sm:px-0 max-sm:after:absolute max-sm:after:-inset-y-1.5 max-sm:after:-start-2.5 max-sm:after:end-0 max-sm:focus-visible:ring-inset sm:ms-1.5";

const REVEAL =
	"opacity-0 group-focus-within/field:opacity-100 group-hover/field:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100";

/**
 * A field's comment control. With threads it shows their count and opens them, so a commented
 * field shows it while the margin is closed; without any it appears on hover or focus and starts
 * a comment on the field.
 */
export function FieldCommentsButton({
	label,
	threads,
	activeThreadId,
	onOpen,
	onStart,
	place = "label",
}: {
	label: string;
	threads: EditorialThread[];
	activeThreadId: string | null;
	onOpen: (threadId: string) => void;
	/** Omitted when the person can't start a comment here. */
	onStart?: () => void;
	place?: FieldCommentsPlace;
}) {
	const { t } = useLingui();
	const inMargin = place !== "label" && place !== "photo";
	const variant = place === "photo" ? "secondary" : "ghost";
	const size = place === "label" ? "xs" : "sm";
	const placed =
		place === "label" ? "absolute end-0 top-0 z-10" : place === "photo" ? PHOTO_ACTION : MARGIN;
	const first = threads[0];
	if (!first && !onStart) return null;
	const count = threads.length;
	const active = threads.some((thread) => thread.id === activeThreadId);
	const button = first ? (
		<Button
			variant={active ? "secondary" : variant}
			size={size}
			type="button"
			aria-pressed={active}
			aria-label={plural(count, {
				one: `# comment thread on ${label}`,
				other: `# comment threads on ${label}`,
			})}
			title={t`Show comments`}
			className={cn("gap-1 px-1.5", placed)}
			onClick={() => onOpen(first.id)}
		>
			<ChatCircleText
				className={cn("h-3.5 w-3.5", inMargin && "max-sm:hidden")}
				aria-hidden="true"
			/>
			<span
				className={cn(
					"tabular-nums",
					inMargin &&
						"max-sm:flex max-sm:h-4 max-sm:min-w-4 max-sm:items-center max-sm:justify-center max-sm:rounded-lg max-sm:rounded-es-xs max-sm:bg-kumo-contrast max-sm:px-1 max-sm:text-[10px] max-sm:font-semibold max-sm:text-kumo-inverse",
				)}
			>
				{count}
			</span>
		</Button>
	) : (
		<Button
			variant={variant}
			size={size}
			shape="square"
			type="button"
			aria-label={t`Comment on ${label}`}
			title={t`Comment on ${label}`}
			className={cn(placed, REVEAL, place !== "photo" && "text-kumo-subtle")}
			onClick={onStart}
		>
			<ChatCircleText className="h-3.5 w-3.5" aria-hidden="true" />
		</Button>
	);
	if (!inMargin) return button;
	return (
		<div className={cn("absolute start-full top-0 z-10 flex items-center", FIRST_LINE[place])}>
			{button}
		</div>
	);
}
