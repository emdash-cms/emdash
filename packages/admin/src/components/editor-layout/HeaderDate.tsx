import { Button } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";

import { useRoomOperations } from "../../lib/co-editing/operations.js";
import { formatPublishingInstant } from "../../lib/publishing-datetime.js";
import { cn, formatDate, isolate } from "../../lib/utils.js";
import { PublicationDateDialog } from "../PublishingDateTimeEditor.js";

export interface HeaderDateProps {
	/** Changes with the entry, so a dialog never saves to one it wasn't opened on. */
	entryKey: string;
	publishedAt: string | null;
	scheduledAt: string | null;
	/** Omitted when the person can't change the publication date. */
	onPublishedAtChange?: (publishedAt: string) => void | Promise<void>;
	isUpdatingPublishedAt?: boolean;
	/** Opens the schedule dialog. Omitted when the entry can't be scheduled. */
	onOpenSchedule?: () => void;
}

// As tall as the row it sits in, and 44px to a finger.
const DATE_BUTTON =
	"relative -mx-1 h-7 rounded-md px-1 text-base leading-5 font-normal text-kumo-subtle hover:text-kumo-default pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2";

/**
 * When the page says it was published, changed where it shows: the publication date, or the
 * schedule until there is one. The page shows only the day, so only a schedule shows its time.
 */
export function HeaderDate({
	entryKey,
	publishedAt,
	scheduledAt,
	onPublishedAtChange,
	isUpdatingPublishedAt,
	onOpenSchedule,
}: HeaderDateProps) {
	const { t, i18n } = useLingui();
	const { blocked } = useRoomOperations();

	if (publishedAt) {
		const date = formatDate(publishedAt, i18n.locale, { dateStyle: "medium" }) || t`Unknown date`;
		return onPublishedAtChange ? (
			<div data-emdash-outside="publishedAt" className="contents">
				<PublicationDateDialog
					entryKey={entryKey}
					publishedAt={publishedAt}
					formattedValue={date}
					isPending={isUpdatingPublishedAt}
					onPublishedAtChange={onPublishedAtChange}
					trigger={
						<Button
							type="button"
							variant="ghost"
							className={DATE_BUTTON}
							title={t`Change publication date`}
						/>
					}
				/>
			</div>
		) : (
			<time dateTime={publishedAt}>
				<bdi>{date}</bdi>
			</time>
		);
	}

	let state = t`Not published yet`;
	if (scheduledAt) {
		const when = formatPublishingInstant(scheduledAt, i18n.locale);
		state = when ? t`Scheduled for ${isolate(when)}` : t`Scheduled for an unknown date`;
	}
	const text = <bdi>{state}</bdi>;
	if (!onOpenSchedule) return text;
	// One button whether or not there's a schedule, so focus comes back to it once one is saved.
	return (
		<Button
			type="button"
			variant="ghost"
			className={cn(DATE_BUTTON, "aria-disabled:cursor-not-allowed aria-disabled:opacity-50")}
			title={scheduledAt ? t`Change schedule` : t`Schedule publication`}
			aria-label={
				scheduledAt
					? t`Change schedule: ${isolate(state)}`
					: t`Schedule publication: ${isolate(state)}`
			}
			aria-haspopup="dialog"
			// Kumo replaces a button with a title once it's disabled, and an open dialog couldn't give the
			// focus back to it.
			aria-disabled={blocked || undefined}
			onClick={(event) => {
				if (blocked) return;
				// Safari doesn't focus a clicked button, and the dialog gives focus back to what had it.
				event.currentTarget.focus();
				onOpenSchedule();
			}}
		>
			{text}
		</Button>
	);
}
