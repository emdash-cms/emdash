import * as React from "react";

import type { EditorialThread } from "../../lib/api/editorial-threads.js";
import type { RoomEditing } from "../../lib/co-editing/types.js";
import { FieldCommentsButton } from "../editorial/FieldCommentsButton.js";
import { FieldPresence } from "../presence/FieldPresence.js";

export interface FieldFrameComments {
	label: string;
	threads: EditorialThread[];
	activeThreadId: string | null;
	onOpen: (threadId: string) => void;
	onStart: () => void;
}

const FieldScopeContext = React.createContext<React.RefObject<HTMLDivElement | null> | null>(null);

/** The element around a field in a room, which holds focus while someone edits it. */
export function useFieldScope(): React.RefObject<HTMLDivElement | null> {
	const scope = React.useContext(FieldScopeContext);
	const fallback = React.useRef<HTMLDivElement>(null);
	return scope ?? fallback;
}

/**
 * Wraps one field of the content editor: its editorial comment control, the room's presence
 * marker, and the attributes comments and co-editing find the field by.
 */
export function FieldFrame({
	name,
	comments,
	room,
	disabled,
	children,
}: {
	name: string;
	/** Null when comments can't be shown on the field. */
	comments: FieldFrameComments | null;
	room?: RoomEditing | null;
	disabled: boolean;
	children: React.ReactNode;
}) {
	const scope = React.useRef<HTMLDivElement>(null);
	return (
		<div data-editorial-field={name} className={comments ? "group/field relative" : undefined}>
			{comments && (
				<FieldCommentsButton
					label={comments.label}
					threads={comments.threads}
					activeThreadId={comments.activeThreadId}
					onOpen={comments.onOpen}
					onStart={comments.onStart}
				/>
			)}
			<fieldset disabled={disabled} className="contents">
				{room ? (
					<div ref={scope} data-co-editing-field={name} className="relative">
						<FieldScopeContext.Provider value={scope}>{children}</FieldScopeContext.Provider>
						<FieldPresence room={room} field={name} />
					</div>
				) : (
					children
				)}
			</fieldset>
		</div>
	);
}
