import { InputArea } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import * as React from "react";

import { hasLetter } from "../../lib/content-direction.js";
import { cn } from "../../lib/utils.js";
import { describedByProps } from "./FieldFrame.js";

const LINE_BREAKS = /[\r\n]+/g;
const OUTER_LINE_BREAKS = /^[\r\n]+|[\r\n]+$/g;

/** Grows a text area to fit its text, and again when its width or its font changes. */
function useFitHeight(value: string) {
	const ref = React.useRef<HTMLTextAreaElement>(null);
	const fit = React.useCallback(() => {
		const element = ref.current;
		if (!element) return;
		element.style.height = "auto";
		element.style.height = `${element.scrollHeight}px`;
	}, []);
	React.useLayoutEffect(fit, [fit, value]);
	React.useEffect(() => {
		document.fonts.addEventListener("loadingdone", fit);
		return () => document.fonts.removeEventListener("loadingdone", fit);
	}, [fit]);
	React.useEffect(() => {
		const element = ref.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		let width = element.offsetWidth;
		const observer = new ResizeObserver(() => {
			if (element.offsetWidth === width) return;
			width = element.offsetWidth;
			fit();
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [fit]);
	return ref;
}

function setRefs<T>(value: T, ...refs: Array<React.Ref<T> | undefined>) {
	for (const ref of refs) {
		if (typeof ref === "function") ref(value);
		else if (ref) (ref as React.MutableRefObject<T>).current = value;
	}
}

// A glyph can reach past its line, where a text area clips it and counts it as height. Padding
// gives it the room, and a margin takes the padding back, so the box stands as tall as its lines.
const BARE =
	"block w-full min-h-0 resize-none overflow-hidden rounded-none border-0 bg-transparent px-0 shadow-none ring-0 focus:ring-0 focus-visible:ring-0 placeholder:text-kumo-placeholder";

interface HeaderTextProps {
	id: string;
	labelledBy: string;
	value: string;
	onChange: (value: string) => void;
	required?: boolean;
	maxLength?: number;
	invalid?: boolean;
	/** The id of a message about the value drawn outside the control. */
	describedBy?: string;
	description?: React.ReactNode;
	error?: React.ComponentProps<typeof InputArea>["error"];
}

/**
 * A header text reads in its own words' direction. Until it has a letter it follows the header, so
 * its placeholder, or a digit or quote that starts it, stands where the words will.
 */
function textDir(value: string): "auto" | undefined {
	return hasLetter(value) ? "auto" : undefined;
}

/**
 * The title with its line breaks turned into spaces. Puts the text in the control too, keeping the
 * caret where it was, which React would otherwise move to the end.
 */
function withoutLineBreaks(input: HTMLTextAreaElement): string {
	const text = input.value.replace(LINE_BREAKS, " ");
	if (text !== input.value) {
		const caret = input.value.slice(0, input.selectionEnd).replace(LINE_BREAKS, " ").length;
		input.value = text;
		input.setSelectionRange(caret, caret);
	}
	return text;
}

/**
 * Pastes text that has line breaks as one line. It is inserted as typing is, so one undo takes it
 * back, where putting it in the control would drop the undo history.
 */
function pasteOnOneLine(event: React.ClipboardEvent<HTMLTextAreaElement>) {
	const text = event.clipboardData.getData("text/plain");
	const line = text.replace(OUTER_LINE_BREAKS, "").replace(LINE_BREAKS, " ");
	if (line === text) return;
	if (document.execCommand("insertText", false, line)) event.preventDefault();
}

/** Submits `form` the way Enter in a text input does: with its default button, unless that is disabled. */
function submitImplicitly(form: HTMLFormElement) {
	const submitter = [...form.elements].find(
		(element): element is HTMLButtonElement | HTMLInputElement =>
			(element instanceof HTMLButtonElement || element instanceof HTMLInputElement) &&
			element.type === "submit",
	);
	if (!submitter) form.requestSubmit();
	else if (!submitter.disabled) submitter.click();
}

/**
 * The page heading for the title field: no box and no visible label. A long title wraps, and a
 * line break can't be typed or pasted into it. Enter, or the down arrow at its end, moves on;
 * `onExit` returns false when there's nothing to move on to, and Enter then submits the form.
 */
export const HeaderTitle = React.forwardRef<
	HTMLTextAreaElement,
	HeaderTextProps & {
		onExit?: () => boolean;
		/** A smaller heading, for a page with no body, such as one made of blocks. */
		compact?: boolean;
	}
>(function HeaderTitle(
	{
		id,
		labelledBy,
		value,
		onChange,
		required,
		maxLength,
		invalid,
		describedBy,
		description,
		error,
		onExit,
		compact,
	},
	forwardedRef,
) {
	const { t } = useLingui();
	const ref = useFitHeight(value);
	return (
		<InputArea
			ref={(element: HTMLTextAreaElement | null) => setRefs(element, ref, forwardedRef)}
			id={id}
			rows={1}
			aria-labelledby={labelledBy}
			aria-required={required || undefined}
			aria-invalid={invalid || undefined}
			{...describedByProps(describedBy)}
			value={value}
			maxLength={maxLength}
			dir={textDir(value)}
			placeholder={t`Untitled`}
			description={description}
			error={error}
			onPaste={pasteOnOneLine}
			onChange={(event) => onChange(withoutLineBreaks(event.currentTarget))}
			onKeyDown={(event) => {
				if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
					if (event.key === "Enter") event.preventDefault();
					return;
				}
				// Safari commits an IME composition with a 229 key press that isn't marked as composing.
				if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
				const input = event.currentTarget;
				const atEnd =
					input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
				if (event.key !== "Enter" && !(event.key === "ArrowDown" && atEnd)) return;
				event.preventDefault();
				if (onExit?.()) return;
				if (event.key === "Enter" && input.form) submitImplicitly(input.form);
			}}
			// The editor's field column sets text-base and font-normal on its text areas, which only `!` outranks.
			className={cn(
				BARE,
				"font-semibold! text-kumo-default",
				compact
					? "-my-1 py-1 text-2xl! leading-8 tracking-[-0.015em]"
					: "-my-2 py-2 text-[2.5rem]! leading-12 tracking-[-0.025em] max-sm:text-[2rem]! max-sm:leading-10 max-sm:tracking-[-0.02em]",
			)}
		/>
	);
});

/** A text field in the header, drawn as lead text: no box, its label as a faint placeholder. */
export function HeaderLead({
	label,
	...props
}: HeaderTextProps & {
	label: string;
}) {
	const ref = useFitHeight(props.value);
	return (
		<InputArea
			ref={ref}
			id={props.id}
			rows={1}
			aria-labelledby={props.labelledBy}
			aria-required={props.required || undefined}
			aria-invalid={props.invalid || undefined}
			{...describedByProps(props.describedBy)}
			value={props.value}
			maxLength={props.maxLength}
			dir={textDir(props.value)}
			placeholder={label}
			description={props.description}
			error={props.error}
			onChange={(event) => props.onChange(event.target.value)}
			className={cn(BARE, "-my-1 py-1 text-xl! leading-7 text-kumo-subtle")}
		/>
	);
}
