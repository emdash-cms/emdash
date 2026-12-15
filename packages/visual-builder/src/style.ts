/**
 * Map structured style data to CSS.
 *
 * Only the keys of `StylePartial` are ever read. Anything else on the input is
 * ignored, and every value is re-checked before it is written, so the output is
 * a declaration block that cannot carry text from the administrator.
 */

import type { Background, Border, Column, Sides, Style, StylePartial } from "./document.js";

export type Device = "desktop" | "tablet" | "mobile";

/** Width of the content box when `contentWidth` is `boxed`, in px. */
const BOXED_WIDTH = 1200;

const FLEX_ALIGN = { start: "flex-start", center: "center", end: "flex-end" } as const;
const INLINE_ALIGN = { start: "start", center: "center", end: "end" } as const;

/**
 * What a style belongs to, which decides how horizontal alignment is written:
 * - `section`: a grid. `text-align` moves the text and buttons inside it,
 *   `justify-items` moves each column's content within its track.
 * - `block`: text, heading, button or spacer. `text-align` moves the text.
 * - `image`: a block-level box. Auto margins move the box itself.
 */
export type StyleTarget = "section" | "block" | "image";

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FONT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * Generic families every browser has. They are the only font ids that do not
 * name a `--font-<id>` variable the site loads.
 */
export const GENERIC_FONT_IDS = ["sans-serif", "serif"] as const;
// Absolute http(s) or root-relative; nothing that could end a url("...") token.
const IMAGE_SRC = /^(?:https?:\/\/|\/(?!\/))[^\s"'()\\\u0000-\u001f\u007f-\u009f]+$/i;

const PARTIAL_KEYS = [
	"contentWidth",
	"gap",
	"alignX",
	"alignY",
	"minHeight",
	"visibility",
	"margin",
	"padding",
	"fontFamily",
	"fontSize",
	"fontWeight",
	"lineHeight",
	"color",
	"background",
	"border",
] as const satisfies readonly (keyof StylePartial)[];

const SIDE_KEYS = ["top", "right", "bottom", "left"] as const satisfies readonly (keyof Sides)[];
const BACKGROUND_KEYS = ["color", "image"] as const satisfies readonly (keyof Background)[];
const BORDER_KEYS = ["width", "radius", "color"] as const satisfies readonly (keyof Border)[];

const NESTED_KEYS: Readonly<Record<string, readonly string[]>> = {
	margin: SIDE_KEYS,
	padding: SIDE_KEYS,
	background: BACKGROUND_KEYS,
	border: BORDER_KEYS,
};

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(source: Record<string, unknown>, key: string): unknown {
	return Object.hasOwn(source, key) ? source[key] : undefined;
}

/** Copy known keys of `partial` over `target`. Nested groups merge per key. */
function overlay(target: Record<string, unknown>, partial: unknown): void {
	if (!isObject(partial)) return;
	for (const key of PARTIAL_KEYS) {
		const value = own(partial, key);
		if (value === undefined) continue;
		const nestedKeys = NESTED_KEYS[key];
		if (nestedKeys) {
			if (!isObject(value)) continue;
			const existing = target[key];
			const merged: Record<string, unknown> = isObject(existing) ? { ...existing } : {};
			for (const nestedKey of nestedKeys) {
				const nested = own(value, nestedKey);
				if (nested !== undefined) merged[nestedKey] = nested;
			}
			target[key] = merged;
		} else {
			target[key] = value;
		}
	}
}

/**
 * The effective style for one device. Desktop is the base. Tablet overrides
 * base. Mobile overrides tablet, which overrides base: a key unset on a device
 * falls through to the wider device, then to base.
 */
export function resolveDevice(style: Style, device: Device): StylePartial {
	const out: Record<string, unknown> = {};
	if (!isObject(style)) return out;
	overlay(out, own(style, "base"));
	if (device === "tablet" || device === "mobile") overlay(out, own(style, "tablet"));
	if (device === "mobile") overlay(out, own(style, "mobile"));
	return out as StylePartial;
}

function num(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function px(value: unknown): string | undefined {
	const n = num(value);
	return n === undefined ? undefined : `${n}px`;
}

function color(value: unknown): string | undefined {
	return typeof value === "string" && HEX_COLOR.test(value) ? value : undefined;
}

function sides(property: string, value: unknown, out: string[]): void {
	if (!isObject(value)) return;
	for (const side of SIDE_KEYS) {
		const v = px(own(value, side));
		if (v !== undefined) out.push(`${property}-${side}:${v}`);
	}
}

/**
 * CSS declarations (no braces) for the style on one device, `desktop` by
 * default. Returns an empty string when nothing is set.
 */
export function styleToCss(
	style: Style,
	device: Device = "desktop",
	target: StyleTarget = "block",
): string {
	const s = resolveDevice(style, device) as Record<string, unknown>;
	const out: string[] = [];

	if (s.contentWidth === "full") out.push("width:100%");
	else if (s.contentWidth === "boxed") {
		out.push("width:100%", `max-width:${BOXED_WIDTH}px`, "margin-left:auto", "margin-right:auto");
	}

	sides("margin", s.margin, out);
	sides("padding", s.padding, out);

	const gap = px(s.gap);
	if (gap !== undefined) out.push(`gap:${gap}`);

	if (typeof s.alignX === "string" && Object.hasOwn(INLINE_ALIGN, s.alignX)) {
		const align = INLINE_ALIGN[s.alignX as keyof typeof INLINE_ALIGN];
		if (target === "image") {
			if (align !== "start") out.push("margin-left:auto");
			if (align !== "end") out.push("margin-right:auto");
		} else {
			out.push(`text-align:${align}`);
			if (target === "section") out.push(`justify-items:${align}`);
		}
	}
	if (typeof s.alignY === "string" && Object.hasOwn(FLEX_ALIGN, s.alignY)) {
		out.push(`align-items:${FLEX_ALIGN[s.alignY as keyof typeof FLEX_ALIGN]}`);
	}

	const minHeight = px(s.minHeight);
	if (minHeight !== undefined) out.push(`min-height:${minHeight}`);

	if (typeof s.fontFamily === "string" && FONT_ID.test(s.fontFamily)) {
		const generic = GENERIC_FONT_IDS.find((id) => id === s.fontFamily);
		out.push(`font-family:${generic ?? `var(--font-${s.fontFamily})`}`);
	}
	const fontSize = px(s.fontSize);
	if (fontSize !== undefined) out.push(`font-size:${fontSize}`);
	const fontWeight = num(s.fontWeight);
	if (fontWeight !== undefined) out.push(`font-weight:${fontWeight}`);
	const lineHeight = num(s.lineHeight);
	if (lineHeight !== undefined) out.push(`line-height:${lineHeight}`);
	const textColor = color(s.color);
	if (textColor !== undefined) out.push(`color:${textColor}`);

	if (isObject(s.background)) {
		const bg = color(own(s.background, "color"));
		if (bg !== undefined) out.push(`background-color:${bg}`);
		const image = own(s.background, "image");
		const src = isObject(image) ? own(image, "src") : undefined;
		if (typeof src === "string" && IMAGE_SRC.test(src)) {
			out.push(`background-image:url("${src}")`, "background-size:cover", "background-position:center");
		}
	}

	if (isObject(s.border)) {
		const width = px(own(s.border, "width"));
		if (width !== undefined) out.push(`border-width:${width}`, "border-style:solid");
		const radius = px(own(s.border, "radius"));
		if (radius !== undefined) out.push(`border-radius:${radius}`);
		const borderColor = color(own(s.border, "color"));
		if (borderColor !== undefined) out.push(`border-color:${borderColor}`);
	}

	if (s.visibility === "hidden") out.push("display:none");

	return out.join(";");
}

function isShare(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 12;
}

/**
 * The 12-grid share of each column on a device. Tablet columns without a tablet
 * share keep their desktop share. Mobile columns without a mobile share stack
 * (each spans the full row).
 */
export function resolveColumnShares(columns: readonly Column[], device: Device): number[] {
	return columns.map((column) => {
		if (device === "desktop") return column.share;
		const set = device === "tablet" ? column.tablet : column.mobile;
		if (isShare(set)) return set;
		return device === "tablet" ? column.share : 12;
	});
}

/**
 * `grid-template-columns` value for a section's row on a device. A stacked row
 * (every column spans all 12) is a single track, never a 12-column row.
 */
export function columnsToCss(columns: readonly Column[], device: Device): string {
	const shares = resolveColumnShares(columns, device).filter(isShare);
	if (shares.length === 0 || shares.every((share) => share === 12)) return "grid-template-columns:1fr";
	return `grid-template-columns:${shares.map((share) => `minmax(0,${share}fr)`).join(" ")}`;
}
