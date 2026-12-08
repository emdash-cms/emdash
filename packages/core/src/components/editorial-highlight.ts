/**
 * How commented text is marked on the page, and in the comment popover's
 * quotes, which show that text as it looks highlighted.
 */
export const EDITORIAL_HIGHLIGHT = {
	/** The dotted line under commented text, and the bar beside a commented block. */
	line: "color-mix(in oklab, currentColor 55%, transparent)",
	/** Under hovered text, and under a quote. */
	wash: "color-mix(in oklab, currentColor 8%, transparent)",
	/** Under the text of the thread that is open. */
	activeWash: "color-mix(in oklab, currentColor 15%, transparent)",
	radius: "2px",
} as const;
