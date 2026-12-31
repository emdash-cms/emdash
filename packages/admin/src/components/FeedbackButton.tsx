import { Button, Loader } from "@cloudflare/kumo";
import * as React from "react";

import { cn } from "../lib/utils.js";

/** An action that ends sooner than this never shows the spinner. */
const SPINNER_DELAY_MS = 200;
/** A spinner that shows stays this long, so it never flashes. */
const SPINNER_MIN_MS = 500;
const DONE_HOLD_MS = 1000;
/** A form can count as clean a render or two after its save ends, so the outcome is read after this. */
const SETTLE_MS = 50;
const LABEL_EXIT_MS = 180;

/** `waiting` is a running action whose spinner hasn't shown yet. */
export type ActionPhase = "idle" | "waiting" | "busy" | "done";

/**
 * Paces what a button shows for an action, from its real state. `succeeded` is read just after
 * the action ends, and turning false afterwards ends the confirmation early.
 */
export function useActionPhase(busy: boolean, succeeded: boolean): ActionPhase {
	const [phase, setPhase] = React.useState<ActionPhase>("idle");
	const spinnerSince = React.useRef<number | null>(null);
	const succeededRef = React.useRef(succeeded);
	succeededRef.current = succeeded;

	React.useLayoutEffect(() => {
		if (busy) {
			setPhase((current) => (current === "busy" ? current : "waiting"));
			const timer = setTimeout(() => {
				spinnerSince.current ??= performance.now();
				setPhase("busy");
			}, SPINNER_DELAY_MS);
			return () => clearTimeout(timer);
		}
		const finish = () => {
			spinnerSince.current = null;
			setPhase((current) => {
				if (current !== "waiting" && current !== "busy") return current;
				return succeededRef.current ? "done" : "idle";
			});
		};
		const spinnerLeft =
			spinnerSince.current === null
				? 0
				: SPINNER_MIN_MS - (performance.now() - spinnerSince.current);
		const timer = setTimeout(finish, Math.max(SETTLE_MS, spinnerLeft));
		return () => clearTimeout(timer);
	}, [busy]);

	React.useEffect(() => {
		if (phase !== "done") return;
		const timer = setTimeout(setPhase, DONE_HOLD_MS, "idle");
		return () => clearTimeout(timer);
	}, [phase]);

	if (phase === "done" && !succeeded) setPhase("idle");
	return busy && phase !== "busy" ? "waiting" : phase;
}

/** Stays true while the busy label leaves after `wanted` turns false. */
function useSpinnerPresence(wanted: boolean): boolean {
	const [present, setPresent] = React.useState(wanted);
	if (wanted && !present) setPresent(true);
	React.useEffect(() => {
		if (wanted) return;
		const timer = setTimeout(setPresent, LABEL_EXIT_MS, false);
		return () => clearTimeout(timer);
	}, [wanted]);
	return present;
}

export interface FeedbackLabel {
	id: string;
	/** Leave it out for the busy label, which gets the spinner. */
	icon?: React.ReactNode;
	text: React.ReactNode;
	className?: string;
	/** Belongs to another action, so it's only there on its way out and takes no width. */
	aside?: boolean;
}

export interface FeedbackButtonProps extends Omit<
	React.ComponentProps<typeof Button>,
	"icon" | "loading" | "shape" | "size" | "title"
> {
	size?: "sm" | "base";
	phase: ActionPhase;
	/**
	 * Every label the button can show, in the order they follow each other: a later one rises into
	 * place and an earlier one comes back down. The widest sets the width, so an action never resizes
	 * its button.
	 */
	labels: FeedbackLabel[];
	/** The ids of the labels to show while idle, while busy, and once done. */
	label: string;
	busyLabel: string;
	doneLabel: string;
	/** Fades the button in when it mounts. */
	enters?: boolean;
	/** The button leaves once it's done, so it fades out at the end of its confirmation. */
	leavesWhenDone?: boolean;
	/** Content outside the swap, such as a caret. */
	children?: React.ReactNode;
}

/**
 * A Kumo button that says what its action is doing: each label rolls into the next, so there are
 * always words on it. Until the phase is idle again it ignores presses without being disabled, so it
 * keeps its focus and its full strength.
 */
export const FeedbackButton = React.forwardRef<HTMLButtonElement, FeedbackButtonProps>(
	function FeedbackButton(
		{
			phase,
			labels,
			label,
			busyLabel,
			doneLabel,
			enters = false,
			leavesWhenDone = false,
			size,
			variant,
			className,
			style,
			disabled,
			onClick,
			children,
			...props
		},
		ref,
	) {
		const working = phase !== "idle";
		const buttonStyle: React.CSSProperties & { "--emdash-done-hold": string } = {
			...style,
			"--emdash-done-hold": `${DONE_HOLD_MS}ms`,
		};
		const running = phase === "waiting" || phase === "busy";
		const spinnerPresent = useSpinnerPresence(running);
		const current = phase === "busy" ? busyLabel : phase === "done" ? doneLabel : label;
		const swapRef = React.useRef<HTMLSpanElement>(null);
		const [shown, setShown] = React.useState(current);
		const [settled, setSettled] = React.useState(current);
		// Kumo mounts a button's content again when its variant changes, and new elements don't
		// transition. Styling them as the old label first lets the swap run from there.
		React.useLayoutEffect(() => {
			swapRef.current?.getBoundingClientRect();
			setShown(current);
			const timer = setTimeout(setSettled, LABEL_EXIT_MS, current);
			return () => clearTimeout(timer);
		}, [current]);
		const present = labels.filter(({ id, aside }) => !aside || id === shown || id === settled);
		const shownIndex = present.findIndex(({ id }) => id === shown);

		return (
			<Button
				{...props}
				ref={ref}
				size={size}
				variant={variant}
				data-phase={phase}
				data-enters={enters ? "" : undefined}
				data-leaves={leavesWhenDone ? "" : undefined}
				className={cn(
					"emdash-feedback-button justify-center",
					// Kumo's own padding before an icon, which it only applies to its icon prop.
					size === "sm" ? "ps-1.5" : "ps-2.5",
					className,
				)}
				style={buttonStyle}
				disabled={!working && disabled}
				aria-disabled={working || undefined}
				aria-busy={running}
				onClick={(event) => {
					if (working) {
						event.preventDefault();
						return;
					}
					onClick?.(event);
				}}
			>
				<span ref={swapRef} className="emdash-swap" aria-hidden="true">
					{present.map(({ id, icon, text, className: labelClassName, aside }, index) => (
						<span
							key={id}
							data-label={id}
							data-shown={id === shown ? "" : undefined}
							data-past={index < shownIndex ? "" : undefined}
							data-aside={aside ? "" : undefined}
							className={cn(
								"flex min-w-0 max-w-full items-center justify-center",
								size === "sm" && variant !== "primary" ? "gap-1" : "gap-1.5",
								labelClassName,
							)}
						>
							{id === busyLabel ? (
								<span className="size-[1em] shrink-0">
									{spinnerPresent && <Loader className="size-full" />}
								</span>
							) : (
								icon
							)}
							{text}
						</span>
					))}
				</span>
				{children}
			</Button>
		);
	},
);
