/**
 * Shows people what a field link, a presence avatar or a blocked save points at: brings it into
 * view when it isn't, and washes it with a tint that fades.
 */

import { revealBy, scrollerOf } from "./block-field-motion.js";
import { prefersReducedMotion } from "./presence/presence-motion.js";

const TINT_ANIMATION_ID = "emdash-reveal";
const TINT_MS = 1200;
/** The part of the tint's time it holds before it fades, long enough for a scroll to land. */
const TINT_HOLD = 0.4;
const TINT_COLOR =
	"light-dark(color-mix(in oklab, var(--color-kumo-brand) 10%, transparent), color-mix(in oklab, var(--color-kumo-brand) 18%, transparent))";

/** Scrolls an element's own scroller, and only when part of the element is out of view. */
export function bringIntoView(element: Element): void {
	const { top, bottom, height } = element.getBoundingClientRect();
	const scroller = scrollerOf(element);
	if (!scroller || revealBy(scroller, top, bottom) === 0) return;
	element.scrollIntoView({
		behavior: prefersReducedMotion() ? "instant" : "smooth",
		block: height < scroller.clientHeight * 0.8 ? "center" : "start",
	});
}

/**
 * Tints an element's background for a moment. A `field` is tinted a little past its edges, a
 * `section` only between them. Painting is all that changes, so nothing around it moves.
 */
export function tintRevealed(element: HTMLElement, kind: "field" | "section"): void {
	for (const animation of element.getAnimations()) {
		if (animation.id === TINT_ANIMATION_ID) animation.cancel();
	}
	// Forced colors drop backgrounds and shadows, but not outlines.
	const outlined = window.matchMedia("(forced-colors: active)").matches;
	const look = (color: string): Keyframe => ({
		backgroundColor: color,
		...(kind === "field" && { boxShadow: `0 0 0 0.5rem ${color}`, borderRadius: "0.5rem" }),
		...(outlined && {
			outline: "2px solid Highlight",
			outlineOffset: kind === "field" ? "0.375rem" : "-2px",
		}),
	});
	const tint = element.animate(
		prefersReducedMotion()
			? [look(TINT_COLOR), look(TINT_COLOR)]
			: [
					look(TINT_COLOR),
					{ ...look(TINT_COLOR), offset: TINT_HOLD, easing: "ease-out" },
					look("transparent"),
				],
		TINT_MS,
	);
	tint.id = TINT_ANIMATION_ID;
}
