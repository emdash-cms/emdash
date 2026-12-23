import { Button, Loader } from "@cloudflare/kumo";
import { Check } from "@phosphor-icons/react";
import * as React from "react";

import { cn } from "../lib/utils";

/** An action that ends sooner than this never shows the spinner. */
const SPINNER_DELAY_MS = 200;
/** A spinner that shows stays this long, so it never flashes. */
const SPINNER_MIN_MS = 400;
const DONE_HOLD_MS = 1000;
const SPINNER_EXIT_MS = 150;

/** `waiting` is a running action whose spinner hasn't shown yet. */
export type ActionPhase = "idle" | "waiting" | "busy" | "done";

/**
 * Paces what a button shows for an action, from its real state. `succeeded` is read when the action
 * ends, and turning false afterwards ends the confirmation early.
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
		const remaining =
			spinnerSince.current === null
				? 0
				: SPINNER_MIN_MS - (performance.now() - spinnerSince.current);
		if (remaining <= 0) {
			finish();
			return;
		}
		const timer = setTimeout(finish, remaining);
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

/** Stays true for the length of the spinner's exit after `wanted` turns false. */
function useSpinnerPresence(wanted: boolean): boolean {
	const [present, setPresent] = React.useState(wanted);
	if (wanted && !present) setPresent(true);
	React.useEffect(() => {
		if (wanted) return;
		const timer = setTimeout(setPresent, SPINNER_EXIT_MS, false);
		return () => clearTimeout(timer);
	}, [wanted]);
	return present;
}

export interface FeedbackLabel {
	id: string;
	icon: React.ReactNode;
	text: React.ReactNode;
	className?: string;
}

export interface FeedbackButtonProps extends Omit<
	React.ComponentProps<typeof Button>,
	"icon" | "loading" | "shape" | "size" | "title"
> {
	size?: "sm" | "base";
	phase: ActionPhase;
	/** Every label the button can show. The widest sets its width, so it never resizes. */
	labels: FeedbackLabel[];
	/** The id of the label to show while idle. */
	label: string;
	/** Fades the button in when it mounts. */
	enters?: boolean;
	/** The button leaves once it's done, so it fades out at the end of its confirmation. */
	leavesWhenDone?: boolean;
	/** Content outside the swap, such as a caret. */
	children?: React.ReactNode;
}

/**
 * A Kumo button that shows its action in place: its label gives way to a spinner, then to a check.
 * Until the phase is idle again it ignores presses without being disabled, so it keeps its focus and
 * its full strength.
 */
export const FeedbackButton = React.forwardRef<HTMLButtonElement, FeedbackButtonProps>(
	function FeedbackButton(
		{
			phase,
			labels,
			label,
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
		const part = phase === "busy" ? "spinner" : phase === "done" ? "check" : label;
		const swapRef = React.useRef<HTMLSpanElement>(null);
		const [shownPart, setShownPart] = React.useState(part);
		// Kumo mounts a button's content again when its variant changes, and new elements don't
		// transition. Styling them as the old part first lets the swap run from there.
		React.useLayoutEffect(() => {
			swapRef.current?.getBoundingClientRect();
			setShownPart(part);
		}, [part]);
		const partProps = (id: string) => ({
			"data-part": id,
			"data-shown": id === shownPart ? "" : undefined,
		});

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
					{labels.map(({ id, icon, text, className: labelClassName }) => (
						<span
							key={id}
							{...partProps(id)}
							className={cn(
								"flex min-w-0 max-w-full items-center justify-center",
								size === "sm" && variant !== "primary" ? "gap-1" : "gap-1.5",
								labelClassName,
							)}
						>
							{icon}
							{text}
						</span>
					))}
					<span {...partProps("spinner")} data-icon="">
						{spinnerPresent && <Loader size="sm" />}
					</span>
					<span {...partProps("check")} data-icon="">
						<Check size={16} weight="bold" />
					</span>
				</span>
				{children}
			</Button>
		);
	},
);
