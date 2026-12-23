import { Loader } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { Check, CloudSlash, CloudWarning, FloppyDisk } from "@phosphor-icons/react";
import * as React from "react";

import { cn } from "../lib/utils";
import type { SyncProblem } from "./co-editing/SyncStatus";
import { FeedbackButton, useActionPhase } from "./FeedbackButton.js";
import type { ActionPhase, FeedbackButtonProps, FeedbackLabel } from "./FeedbackButton.js";

type SyncKind = SyncProblem["kind"];
type SaveState = "save" | "saving" | "saved" | SyncKind;

export interface SaveButtonProps extends Omit<
	FeedbackButtonProps,
	| "busyLabel"
	| "children"
	| "doneLabel"
	| "enters"
	| "label"
	| "labels"
	| "leavesWhenDone"
	| "phase"
> {
	isDirty: boolean;
	isSaving: boolean;
	/** The save's `useActionPhase`, for a caller that paces something else with it. */
	phase?: ActionPhase;
	/** The variant once everything is saved, or while `sync` shows a problem. */
	restingVariant?: FeedbackButtonProps["variant"];
	announce?: boolean;
	/** Classes for the visible label, e.g. to hide it on small screens and keep only the icon. */
	labelClassName?: string;
	/** Replaces the "Save" label, e.g. "Save draft". */
	saveLabel?: string;
	/**
	 * Shows the button only while there's something to save. It confirms the save before it leaves,
	 * and calls `onLeave` once it has.
	 */
	transient?: boolean;
	onLeave?: () => void;
	/**
	 * A co-editing problem to show instead of the save state. The button then stays enabled, to
	 * explain the problem. Set it, to a kind or null, wherever the button can show one, so the
	 * button keeps one width across every state.
	 */
	sync?: SyncKind | null;
}

export const SaveButton = React.forwardRef<HTMLButtonElement, SaveButtonProps>(function SaveButton(
	{
		isDirty,
		isSaving,
		phase: phaseProp,
		announce = true,
		labelClassName,
		saveLabel,
		transient = false,
		onLeave,
		sync,
		className,
		disabled,
		variant = "primary",
		restingVariant = "secondary",
		"aria-label": ariaLabel,
		...props
	},
	ref,
) {
	const { t } = useLingui();
	const ownPhase = useActionPhase(isSaving && !sync, !isDirty);
	const phase = phaseProp ?? ownPhase;
	const present = !transient || isDirty || isSaving || phase !== "idle";
	const wasPresent = React.useRef(present);
	React.useLayoutEffect(() => {
		if (wasPresent.current && !present) onLeave?.();
		wasPresent.current = present;
	}, [present, onLeave]);
	if (!present) return null;

	const names: Record<SaveState, string> = {
		save: saveLabel ?? t`Save`,
		saving: t`Saving...`,
		saved: t`Saved`,
		joining: t`Joining…`,
		offline: t`Offline`,
		"not-saved": t`Not saved`,
		"not-kept": t`Not saved`,
	};
	const icons: Record<SaveState, React.ReactNode> = {
		save: <FloppyDisk />,
		saving: null,
		saved: <Check />,
		joining: sync === "joining" ? <Loader size="sm" /> : null,
		offline: <CloudSlash />,
		"not-saved": <CloudWarning />,
		"not-kept": <CloudWarning />,
	};
	const states: SaveState[] = ["save", "saving", "saved"];
	if (sync !== undefined) states.push("joining", "offline", "not-saved", "not-kept");
	const labels = states.map((state): FeedbackLabel => ({
		id: state,
		icon: icons[state],
		text: <span className={labelClassName}>{names[state]}</span>,
		className: state === "not-saved" || state === "not-kept" ? "text-kumo-warning" : undefined,
	}));
	const accessibleName = sync
		? names[sync]
		: isSaving
			? names.saving
			: isDirty
				? names.save
				: names.saved;
	const resting = sync || (!isDirty && phase === "idle");

	return (
		<FeedbackButton
			{...props}
			ref={ref}
			phase={phase}
			labels={labels}
			label={sync ?? (isDirty || transient ? "save" : "saved")}
			busyLabel="saving"
			doneLabel="saved"
			enters={transient}
			leavesWhenDone={transient}
			className={cn("min-w-[100px]", className)}
			disabled={sync ? disabled : disabled || !isDirty}
			variant={resting ? restingVariant : variant}
			aria-label={ariaLabel ?? accessibleName}
		>
			<span
				className="sr-only"
				role={announce ? "status" : undefined}
				aria-live={announce ? "polite" : undefined}
				aria-atomic={announce || undefined}
			>
				{accessibleName}
			</span>
		</FeedbackButton>
	);
});

export default SaveButton;
