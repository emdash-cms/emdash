// Moving through the header from the keyboard: the arrow keys walk its text in page order, from the
// title through lead text and text property rows, and on into the body. Enter leaves a lead the same way.

import type * as React from "react";

import { SELECTABLE_INPUT_TYPES } from "../block-field-keyboard.js";

type TextControl = HTMLInputElement | HTMLTextAreaElement;

/** The header's text controls in page order. Other controls keep the arrow keys for themselves. */
function textControls(header: HTMLElement): TextControl[] {
	return [...header.querySelectorAll<HTMLElement>("[data-editorial-field]")].flatMap((frame) => {
		const control = document.getElementById(`field-${frame.dataset.editorialField}`);
		const holdsText =
			control instanceof HTMLTextAreaElement ||
			(control instanceof HTMLInputElement &&
				SELECTABLE_INPUT_TYPES.has(control.type) &&
				control.role !== "combobox");
		return holdsText && !control.matches(":disabled") ? [control] : [];
	});
}

function focusAt(control: TextControl, end: "start" | "end"): void {
	control.focus();
	const at = end === "start" ? 0 : control.value.length;
	control.setSelectionRange(at, at);
}

/** Puts the caret at the start of the header's next text control after `from`. False when it has none. */
export function focusNextInHeader(header: HTMLElement, from: Element | null): boolean {
	const controls = textControls(header);
	const next = controls[controls.findIndex((control) => control === from) + 1];
	if (!next) return false;
	focusAt(next, "start");
	return true;
}

/** Puts the caret at the end of the header's last text control. */
export function focusHeaderEnd(header: HTMLElement | null | undefined): void {
	const last = header && textControls(header).at(-1);
	if (last) focusAt(last, "end");
}

/** Safari commits an IME composition with a 229 key press that isn't marked as composing. */
export function isComposing(event: React.KeyboardEvent): boolean {
	return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

/** Whether `control` is one of the header's lead texts, whose block is keyed by its kind. */
function isLead(control: TextControl): boolean {
	return control.closest('[data-header-block^="lead:"]') !== null;
}

/**
 * The down arrow at the end of a header text control goes on to the next one, or to the body with
 * `focusBody`; the up arrow at the start goes back, to the end of the one before. A one-line
 * input has no other lines, so both leave it from anywhere in its text. Enter at the end of a lead
 * goes where the down arrow does, and breaks the line when that is nowhere.
 */
export function moveThroughHeader(
	event: React.KeyboardEvent<HTMLElement>,
	focusBody: () => boolean,
): void {
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
	if (event.defaultPrevented || isComposing(event)) return;
	if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
	const controls = textControls(event.currentTarget);
	const index = controls.findIndex((control) => control === event.target);
	const control = controls[index];
	if (!control || control.selectionStart !== control.selectionEnd) return;
	if (event.key === "Enter" && !isLead(control)) return;
	const caret = control.selectionStart;
	const oneLine = control instanceof HTMLInputElement;
	if (event.key !== "ArrowUp") {
		if (!oneLine && caret !== control.value.length) return;
		const next = controls[index + 1];
		if (next) focusAt(next, "start");
		else if (!focusBody()) return;
	} else {
		if (!oneLine && caret !== 0) return;
		const previous = controls[index - 1];
		if (!previous) return;
		focusAt(previous, "end");
	}
	event.preventDefault();
}
