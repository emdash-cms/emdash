import { Button } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";

import { useRoomOperations } from "../../lib/co-editing/operations.js";
import { isolate } from "../../lib/utils.js";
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
 * schedule until there is one.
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
	const format = (value: string) => i18n.date(value, { dateStyle: "medium" });

	if (publishedAt) {
		const date = format(publishedAt);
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

	const state = scheduledAt ? t`Scheduled for ${format(scheduledAt)}` : t`Not published yet`;
	const text = <bdi>{state}</bdi>;
	if (!onOpenSchedule) return text;
	// One button whether or not there's a schedule, so focus comes back to it once one is saved.
	return (
		<Button
			type="button"
			variant="ghost"
			className={DATE_BUTTON}
			title={scheduledAt ? t`Change schedule` : t`Schedule publication`}
			aria-label={
				scheduledAt
					? t`Change schedule: ${isolate(state)}`
					: t`Schedule publication: ${isolate(state)}`
			}
			aria-haspopup="dialog"
			disabled={blocked}
			onClick={onOpenSchedule}
		>
			{text}
		</Button>
	);
}
