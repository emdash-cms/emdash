/**
 * Pure edits of a layout document for the canvas. Every function returns a new
 * value and leaves its input alone. Style goes through `styleToCss` and
 * `columnsToCss`, the mappers the public renderer uses.
 */

import type {
	Background,
	Block,
	Border,
	Column,
	LayoutDocument,
	MediaRef,
	Section,
	Sides,
	Style,
	StylePartial,
} from "@emdash-cms/visual-builder/document";
import type { ResolveMedia } from "@emdash-cms/visual-builder/render";
import {
	columnsToCss,
	styleToCss,
	type Device,
	type StyleTarget,
} from "@emdash-cms/visual-builder/style";

export type { Device };

export const DEVICES: readonly Device[] = ["desktop", "tablet", "mobile"];

/**
 * Canvas width of each device, in CSS pixels. The preview frame takes this as its
 * viewport, so each width has to fall in the range the renderer's media queries
 * give that device: above 1024 for desktop, 641 to 1024 for tablet, up to 640
 * for mobile. A frame that does not fit the screen scrolls; it is never narrowed.
 */
export const DEVICE_WIDTH: Readonly<Record<Device, number>> = {
	desktop: 1280,
	tablet: 768,
	mobile: 375,
};

/**
 * The `#rrggbb` a color input shows for a stored hex color. An input accepts only
 * that form, so `#rgb` is expanded and any alpha digits are left out of the
 * display; the stored value is not changed until the user picks a color.
 */
export function toColorInputValue(value: string): string {
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/i.exec(value);
	if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
	const long = /^(#[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value);
	return long ? long[1]! : value;
}

export type TextBlockType = "heading" | "text" | "button" | "spacer";

export type SelectionPath = { section: number; column?: number; block?: number };

// ---------------------------------------------------------------------------
// Tree edits
// ---------------------------------------------------------------------------

export function newStyle(): Style {
	return { base: {} };
}

export function newSection(): Section {
	return { style: newStyle(), columns: [{ share: 12, blocks: [] }] };
}

export function newBlock(type: TextBlockType): Block {
	switch (type) {
		case "heading":
			return { type, text: "", level: 2, style: newStyle() };
		case "text":
			return { type, text: "", style: newStyle() };
		case "button":
			return { type, label: "", url: "/", newTab: false, style: newStyle() };
		case "spacer":
			return { type, style: newStyle() };
	}
}

export function newImageBlock(image: MediaRef): Block {
	return { type: "image", image, style: newStyle() };
}

export function updateSection(
	doc: LayoutDocument,
	index: number,
	update: (section: Section) => Section,
): LayoutDocument {
	return { sections: doc.sections.map((s, i) => (i === index ? update(s) : s)) };
}

export function updateBlock(
	doc: LayoutDocument,
	path: { section: number; column: number; block: number },
	update: (block: Block) => Block,
): LayoutDocument {
	return updateSection(doc, path.section, (section) => ({
		...section,
		columns: section.columns.map((column, c) =>
			c === path.column
				? { ...column, blocks: column.blocks.map((b, i) => (i === path.block ? update(b) : b)) }
				: column,
		),
	}));
}

export function addBlock(
	doc: LayoutDocument,
	path: { section: number; column: number },
	block: Block,
): LayoutDocument {
	return updateSection(doc, path.section, (section) => ({
		...section,
		columns: section.columns.map((column, c) =>
			c === path.column ? { ...column, blocks: [...column.blocks, block] } : column,
		),
	}));
}

export function removeSection(doc: LayoutDocument, index: number): LayoutDocument {
	return { sections: doc.sections.filter((_, i) => i !== index) };
}

export function removeBlock(
	doc: LayoutDocument,
	path: { section: number; column: number; block: number },
): LayoutDocument {
	return updateSection(doc, path.section, (section) => ({
		...section,
		columns: section.columns.map((column, c) =>
			c === path.column
				? { ...column, blocks: column.blocks.filter((_, i) => i !== path.block) }
				: column,
		),
	}));
}

function moved<T>(items: readonly T[], from: number, to: number): T[] {
	const next = [...items];
	const [item] = next.splice(from, 1);
	next.splice(to, 0, item!);
	return next;
}

export function moveSection(doc: LayoutDocument, index: number, delta: -1 | 1): LayoutDocument {
	const to = index + delta;
	if (to < 0 || to >= doc.sections.length) return doc;
	return { sections: moved(doc.sections, index, to) };
}

export function moveBlock(
	doc: LayoutDocument,
	path: { section: number; column: number; block: number },
	delta: -1 | 1,
): LayoutDocument {
	return updateSection(doc, path.section, (section) => ({
		...section,
		columns: section.columns.map((column, c) => {
			const to = path.block + delta;
			if (c !== path.column || to < 0 || to >= column.blocks.length) return column;
			return { ...column, blocks: moved(column.blocks, path.block, to) };
		}),
	}));
}

// ---------------------------------------------------------------------------
// Column layouts
// ---------------------------------------------------------------------------

/** The 12-grid splits offered for a section, keyed by column count. */
export const COLUMN_SPLITS: Readonly<Record<number, readonly (readonly number[])[]>> = {
	1: [[12]],
	2: [
		[6, 6],
		[8, 4],
		[4, 8],
	],
	3: [
		[4, 4, 4],
		[6, 3, 3],
		[3, 6, 3],
		[3, 3, 6],
	],
};

export const MAX_COLUMNS = 3;

export function splitKey(shares: readonly number[]): string {
	return shares.join("-");
}

function sharesOf(columns: readonly Column[], device: Device): number[] | undefined {
	if (device === "desktop") return columns.map((c) => c.share);
	const shares = columns.map((c) => (device === "tablet" ? c.tablet : c.mobile));
	return shares.every((s): s is number => typeof s === "number") ? shares : undefined;
}

/** The split set on `device`, or `undefined` when the device follows the wider one. */
export function currentSplit(section: Section, device: Device): string | undefined {
	const shares = sharesOf(section.columns, device);
	return shares ? splitKey(shares) : undefined;
}

/**
 * Change the number of columns. Blocks of removed columns move to the last
 * column kept. Tablet and mobile splits no longer fit, so they are cleared.
 */
export function setColumnCount(section: Section, count: number): Section {
	const split = COLUMN_SPLITS[count]?.[0];
	if (!split) return section;
	const columns: Column[] = split.map((share, i) => ({
		share,
		blocks: section.columns[i]?.blocks ?? [],
	}));
	const overflow = section.columns.slice(count).flatMap((c) => c.blocks);
	const last = columns.at(-1)!;
	columns[columns.length - 1] = { ...last, blocks: [...last.blocks, ...overflow] };
	return { ...section, columns };
}

/**
 * Set the split of `device`. `undefined` clears the tablet or mobile override,
 * so the device follows the wider one.
 */
export function setSplit(section: Section, device: Device, key: string | undefined): Section {
	const shares = key === undefined ? undefined : key.split("-").map(Number);
	if (shares && shares.length !== section.columns.length) return section;
	return {
		...section,
		columns: section.columns.map((column, i) => {
			const share = shares?.[i];
			if (device === "desktop") return { ...column, share: share ?? column.share };
			const { [device]: _previous, ...rest } = column;
			return share === undefined ? rest : { ...rest, [device]: share };
		}),
	};
}

// ---------------------------------------------------------------------------
// Style edits
// ---------------------------------------------------------------------------

const DEVICE_KEY = { desktop: "base", tablet: "tablet", mobile: "mobile" } as const;

/** Apply `update` to the values set on `device`. Other devices are untouched. */
export function updateDeviceStyle(
	style: Style,
	device: Device,
	update: (values: StylePartial) => StylePartial,
): Style {
	const key = DEVICE_KEY[device];
	const next = update({ ...style[key] });
	if (key === "base") return { ...style, base: next };
	const { [key]: _previous, ...rest } = style;
	return Object.keys(next).length === 0 ? rest : { ...rest, [key]: next };
}

type Scalar = Exclude<keyof StylePartial, "margin" | "padding" | "background" | "border">;
type Group = "margin" | "padding" | "background" | "border";

/** Set one value, or remove it when `value` is `undefined`. */
export function withValue<K extends Scalar>(
	values: StylePartial,
	key: K,
	value: StylePartial[K] | undefined,
): StylePartial {
	const { [key]: _previous, ...rest } = values;
	return value === undefined ? rest : { ...rest, [key]: value };
}

function withGroup<K extends Group>(
	values: StylePartial,
	key: K,
	group: NonNullable<StylePartial[K]>,
): StylePartial {
	const { [key]: _previous, ...rest } = values;
	return Object.keys(group).length === 0 ? rest : { ...rest, [key]: group };
}

export function withSide(
	values: StylePartial,
	group: "margin" | "padding",
	side: keyof Sides,
	value: number | undefined,
): StylePartial {
	const { [side]: _previous, ...rest } = values[group] ?? {};
	return withGroup(values, group, value === undefined ? rest : { ...rest, [side]: value });
}

export function withBorder(
	values: StylePartial,
	key: keyof Border,
	value: Border[keyof Border],
): StylePartial {
	const { [key]: _previous, ...rest } = values.border ?? {};
	return withGroup(values, "border", value === undefined ? rest : { ...rest, [key]: value });
}

export function withBackground(
	values: StylePartial,
	key: keyof Background,
	value: Background[keyof Background],
): StylePartial {
	const { [key]: _previous, ...rest } = values.background ?? {};
	return withGroup(values, "background", value === undefined ? rest : { ...rest, [key]: value });
}

// ---------------------------------------------------------------------------
// Canvas CSS
// ---------------------------------------------------------------------------

export function sectionClass(s: number): string {
	return `vbc-${s}`;
}

export function blockClass(s: number, c: number, b: number): string {
	return `vbc-${s}-${c}-${b}`;
}

/**
 * A hidden element stays on the canvas, dimmed, so it can be selected and shown
 * again. Public pages and the preview hide it.
 */
function canvasDeclarations(style: Style, device: Device, target: StyleTarget): string {
	return styleToCss(style, device, target).replace(/(^|;)display:none(?=;|$)/, "$1opacity:0.4");
}

function rule(selector: string, ...declarations: string[]): string {
	const body = declarations.filter(Boolean).join(";");
	return body ? `${selector}{${body}}` : "";
}

const BLOCK_BASE: Readonly<Record<Block["type"], string>> = {
	heading: "",
	text: "",
	image: "display:block;max-width:100%;height:auto",
	button: "display:inline-block",
	spacer: "min-height:16px",
};

/** The stylesheet that styles the editable canvas for one device. */
export function canvasCss(doc: LayoutDocument, device: Device): string {
	const rules: string[] = [];
	doc.sections.forEach((section, s) => {
		rules.push(
			rule(
				`.${sectionClass(s)}`,
				"display:grid",
				canvasDeclarations(section.style, device, "section"),
				columnsToCss(section.columns, device),
			),
		);
		section.columns.forEach((column, c) => {
			column.blocks.forEach((block, b) => {
				rules.push(
					rule(
						`.${blockClass(s, c, b)}`,
						BLOCK_BASE[block.type],
						canvasDeclarations(block.style, device, block.type === "image" ? "image" : "block"),
					),
				);
			});
		});
	});
	// "<" can only come from a stored image URL; keep it from closing the style element.
	return rules.filter(Boolean).join("").replaceAll("<", "%3C");
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

/** Resolve an image block's media from the reference the document stores. */
export function mediaResolver(doc: LayoutDocument): ResolveMedia {
	const media = new Map<string, { src: string; alt: string }>();
	for (const section of doc.sections) {
		for (const column of section.columns) {
			for (const block of column.blocks) {
				if (block.type === "image") {
					media.set(block.image.id, { src: block.image.src, alt: block.image.alt });
				}
			}
		}
	}
	return (id) => media.get(id) ?? null;
}

/** The page the preview frame shows: the renderer's markup inside a bare document. */
export function previewDocument(markup: string): string {
	return (
		'<!doctype html><html><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width, initial-scale=1">' +
		`</head><body style="margin:0">${markup}</body></html>`
	);
}
