import * as React from "react";

import type { MenuItem } from "../../lib/api";

const TINT = "color-mix(in oklab, var(--color-kumo-brand) 14%, transparent)";
const HIGHLIGHT: Keyframe[] = [
	{ backgroundColor: TINT },
	{ backgroundColor: TINT, offset: 0.5 },
	{ backgroundColor: "transparent" },
];

/**
 * Scrolls the first of the given rows into view and briefly tints each one. New
 * items appear once the menu reloads, so rows not found yet get one more look
 * when `items` next changes; after that they're dropped, so a reload that
 * doesn't hold them (another locale, say) can't reveal them later.
 */
export function useRevealRows(ids: readonly string[], items: readonly MenuItem[]) {
	const pending = React.useRef<{ ids: readonly string[]; left: Set<string>; looks: number }>({
		ids: [],
		left: new Set(),
		looks: 0,
	});

	React.useEffect(() => {
		if (pending.current.ids !== ids) pending.current = { ids, left: new Set(ids), looks: 0 };
		const { left } = pending.current;
		if (left.size === 0) return;
		pending.current.looks += 1;
		const rows = [...left].flatMap((id) => {
			const row = document.querySelector(`[data-menu-item-id="${CSS.escape(id)}"] > div`);
			if (!row) return [];
			left.delete(id);
			return [row];
		});
		if (pending.current.looks >= 2) left.clear();
		if (rows.length === 0) return;
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		rows[0]!.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
		for (const row of rows) row.animate(HIGHLIGHT, { duration: 2000, easing: "ease-out" });
	}, [ids, items]);
}
