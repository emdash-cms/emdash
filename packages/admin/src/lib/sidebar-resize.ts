/**
 * How far past the minimum width a drag must pull before the sidebar
 * collapses to the icon rail. Short of that, the sidebar holds at the minimum.
 */
export const SIDEBAR_COLLAPSE_PULL = 72;

/**
 * A drag that collapsed the sidebar reopens it only this much further out, so
 * pointer jitter at the line can't toggle it back and forth.
 */
export const SIDEBAR_REOPEN_SLACK = 16;

export interface SidebarDragTarget {
	collapsed: boolean;
	/** The expanded width, kept within the bounds. */
	width: number;
}

/**
 * Where a resize drag puts the sidebar. `pointerWidth` is the width the
 * sidebar would have if its edge followed the pointer exactly, and `collapsed`
 * is its state before this move.
 */
export function resolveSidebarDrag(
	pointerWidth: number,
	collapsed: boolean,
	bounds: { min: number; max: number },
): SidebarDragTarget {
	const collapseBelow = bounds.min - SIDEBAR_COLLAPSE_PULL;
	return {
		collapsed: collapsed
			? pointerWidth < collapseBelow + SIDEBAR_REOPEN_SLACK
			: pointerWidth < collapseBelow,
		width: Math.min(bounds.max, Math.max(bounds.min, pointerWidth)),
	};
}
