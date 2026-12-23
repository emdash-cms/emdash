import * as React from "react";

import { DISCLOSURE_EASE } from "./block-field-styles.js";

const SLIDE_MS = 260;

interface ActionRowProps {
	/** Changes when the row shows different actions. */
	arrangement: string;
	className?: string;
	children: React.ReactNode;
}

type Places = Map<Element, DOMRect>;

/**
 * A row of buttons against its end edge. When `arrangement` changes, the buttons slide to their new
 * places instead of jumping there, except for the last, which the edge holds.
 */
export class ActionRow extends React.Component<ActionRowProps> {
	private readonly row = React.createRef<HTMLDivElement>();

	private buttons(): Element[] {
		return [...(this.row.current?.querySelectorAll("a, button") ?? [])].slice(0, -1);
	}

	override getSnapshotBeforeUpdate(previous: ActionRowProps): Places | null {
		if (previous.arrangement === this.props.arrangement) return null;
		return new Map(
			this.buttons().map((button) => [button, button.getBoundingClientRect()] as const),
		);
	}

	override componentDidUpdate(
		_previousProps: ActionRowProps,
		_previousState: unknown,
		places: Places | null,
	) {
		const row = this.row.current;
		if (!row || !places) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const rtl = getComputedStyle(row).direction === "rtl";
		for (const button of this.buttons()) {
			const from = places.get(button);
			if (!from) continue;
			const to = button.getBoundingClientRect();
			const distance = rtl ? from.right - to.right : from.left - to.left;
			if (Math.abs(distance) < 1) continue;
			// A longer label shows as its button makes room for it, or it would cover the next button.
			const hidden = to.width > from.width ? Math.max(0, rtl ? -distance : distance) : 0;
			const clip = (end: string) =>
				rtl ? `inset(-4px -4px -4px ${end})` : `inset(-4px ${end} -4px -4px)`;
			button.animate(
				{
					transform: [`translateX(${distance}px)`, "none"],
					clipPath: [clip(hidden > 0 ? `${hidden}px` : "-4px"), clip("-4px")],
				},
				{ duration: SLIDE_MS, easing: DISCLOSURE_EASE },
			);
		}
	}

	override render() {
		return (
			<div ref={this.row} className={this.props.className}>
				{this.props.children}
			</div>
		);
	}
}
