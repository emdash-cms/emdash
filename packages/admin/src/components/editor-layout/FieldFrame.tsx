import * as React from "react";

import type { EditorialThread } from "../../lib/api/editorial-threads.js";
import type { RoomEditing } from "../../lib/co-editing/types.js";
import { cn } from "../../lib/utils.js";
import { FieldCommentsButton, type FieldCommentsPlace } from "../editorial/FieldCommentsButton.js";
import { FieldPresence } from "../presence/FieldPresence.js";
import { RequiredFieldMessage } from "../RequiredFieldError.js";

export interface FieldFrameComments {
	label: string;
	threads: EditorialThread[];
	activeThreadId: string | null;
	onOpen: (threadId: string) => void;
	onStart: () => void;
	/** Where the frame draws the control. `field` leaves it to the field, which draws it inside. */
	place: FieldCommentsPlace | "field";
}

/**
 * Where a field's label goes. `control`: the control draws it above itself. `hidden`: it names
 * the control without showing. `row`: on the start side, with the control on the end side.
 */
export type FieldLabelMode = "control" | "hidden" | "row";

/** Property rows, closer together where each keeps to one line. */
export const PROPERTY_LIST = "grid gap-3 @md/header:gap-0.5";

/** A row's grid: label and control side by side in a wide header, stacked in a narrow one. */
export const PROPERTY_ROW =
	"grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-0.5 text-base leading-5 @md/header:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]";

/** A row label's cell, whose first line is level with the control's. */
export const PROPERTY_LABEL_CELL =
	"relative flex min-w-0 items-start @md/header:min-h-8 @md/header:py-1.5";

/** A row label: up to two lines. */
export const PROPERTY_LABEL = "line-clamp-2 text-kumo-subtle [overflow-wrap:anywhere]";

/** A row control's cell. Stacked, it reaches out by the control's own inset, so its text starts under the label. */
export const PROPERTY_CONTROL_CELL = "-mx-2 min-w-0 @md/header:mx-0";

const FieldScopeContext = React.createContext<React.RefObject<HTMLDivElement | null> | null>(null);

/** The element around a field in a room, which holds focus while someone edits it. */
export function useFieldScope(): React.RefObject<HTMLDivElement | null> {
	const scope = React.useContext(FieldScopeContext);
	const fallback = React.useRef<HTMLDivElement>(null);
	return scope ?? fallback;
}

/**
 * Links a Kumo `InputArea` to a message drawn outside it. Without one it passes no prop at all,
 * because an undefined `aria-describedby` replaces the link to the text area's own hint and error.
 */
export function describedByProps(id: string | undefined): { "aria-describedby"?: string } {
	return id ? { "aria-describedby": id } : {};
}

/** The id of the label a frame draws for a hidden or row label, which its control names itself by. */
export function fieldFrameLabelId(name: string): string {
	return `field-${name}-frame-label`;
}

/**
 * Wraps a field's label before the comment control at the end of its row. A label inside what
 * another label names is an option's, further down.
 */
const LABEL_BEFORE_COMMENTS = "[&_label]:pe-10 [&_[id$='-label']]:pe-10 [&_label~*_label]:pe-0";

export function fieldFrameErrorId(name: string): string {
	return `field-${name}-frame-error`;
}

/**
 * Wraps one field of the content editor in any place: its label when the control doesn't draw
 * one, its error, its editorial comment control, the room's presence marker, and the attributes
 * comments and co-editing find the field by.
 */
export function FieldFrame({
	name,
	label,
	labelMode = "control",
	required,
	error,
	comments,
	room,
	disabled,
	className,
	children,
}: {
	name: string;
	label?: React.ReactNode;
	labelMode?: FieldLabelMode;
	/** Marks a row's label, whose control says it's required only while empty. */
	required?: boolean;
	/** Shown under the control, and named by `fieldFrameErrorId`. */
	error?: React.ReactNode;
	/** Null when comments can't be shown on the field. */
	comments: FieldFrameComments | null;
	room?: RoomEditing | null;
	disabled: boolean;
	className?: string;
	children: React.ReactNode;
}) {
	const scope = React.useRef<HTMLDivElement>(null);
	const errorMessage = error ? (
		<RequiredFieldMessage id={fieldFrameErrorId(name)}>{error}</RequiredFieldMessage>
	) : null;
	const commentsButton = comments && comments.place !== "field" && (
		<FieldCommentsButton
			label={comments.label}
			threads={comments.threads}
			activeThreadId={comments.activeThreadId}
			onOpen={comments.onOpen}
			onStart={comments.onStart}
			place={comments.place}
		/>
	);
	const presence = room ? <FieldPresence room={room} field={name} /> : null;

	if (labelMode === "row") {
		const row = (
			<div className={PROPERTY_ROW}>
				<div className={PROPERTY_LABEL_CELL}>
					<span
						id={fieldFrameLabelId(name)}
						dir="auto"
						title={typeof label === "string" ? label : undefined}
						className={PROPERTY_LABEL}
					>
						{label}
					</span>
					{required && (
						<span aria-hidden="true" className="shrink-0 text-kumo-subtle">
							*
						</span>
					)}
					{presence}
				</div>
				<div className={cn(PROPERTY_CONTROL_CELL, "grid grid-cols-[minmax(0,1fr)] gap-2")}>
					<fieldset disabled={disabled} className="contents">
						{children}
					</fieldset>
					{errorMessage && <div className="px-2">{errorMessage}</div>}
				</div>
			</div>
		);
		return (
			<div
				data-editorial-field={name}
				className={cn(comments && "group/field", "relative", className)}
			>
				{room ? (
					<div ref={scope} data-co-editing-field={name}>
						<FieldScopeContext.Provider value={scope}>{row}</FieldScopeContext.Provider>
					</div>
				) : (
					row
				)}
				{commentsButton}
			</div>
		);
	}

	const content = (
		<>
			{labelMode === "hidden" && (
				<span id={fieldFrameLabelId(name)} className="sr-only">
					{label}
				</span>
			)}
			{children}
			{errorMessage}
		</>
	);
	// A message under the control gets the gap the control's own messages have.
	const spaced = Boolean(errorMessage) && labelMode === "control" && "grid gap-2";
	return (
		<div
			data-editorial-field={name}
			className={cn(
				comments && "group/field relative",
				comments?.place === "label" && LABEL_BEFORE_COMMENTS,
				// Holds the text area's margins, so the field's box is its lines.
				labelMode === "hidden" && "flow-root",
				!room && spaced,
				className,
			)}
		>
			{comments?.place === "label" && commentsButton}
			<fieldset disabled={disabled} className="contents">
				{room ? (
					<div
						ref={scope}
						data-co-editing-field={name}
						className={cn("relative", labelMode === "hidden" && "flow-root", spaced)}
					>
						<FieldScopeContext.Provider value={scope}>{content}</FieldScopeContext.Provider>
						{/* A field with no label row has its first line there, so the names sit above it. */}
						{labelMode === "hidden" ? (
							<div className="pointer-events-none absolute inset-x-0 bottom-full h-lh">
								{presence}
							</div>
						) : (
							presence
						)}
					</div>
				) : (
					content
				)}
			</fieldset>
			{comments?.place !== "label" && commentsButton}
		</div>
	);
}
