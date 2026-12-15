/**
 * Layout document for the visual builder.
 *
 * A document is a tree: sections -> columns -> blocks. Every object has a fixed
 * set of keys. Anything outside that set is rejected, never stored. Style values
 * are validated numbers, enumerated words, hex colors, or media references.
 * No CSS strings or HTML from the administrator are accepted.
 */

export type LayoutRejectedCode = "UNKNOWN_KEY" | "BAD_URL" | "TOO_LARGE" | "BAD_TREE" | "BAD_SHARE";

export class LayoutRejected extends Error {
	readonly code: LayoutRejectedCode;

	constructor(code: LayoutRejectedCode, message: string) {
		super(message);
		this.name = "LayoutRejected";
		this.code = code;
	}
}

/** Largest accepted serialized document, in bytes. */
export const MAX_LAYOUT_BYTES = 256 * 1024;

/** Column shares in a section sum to this. */
export const COLUMN_GRID = 12;

export interface MediaRef {
	id: string;
	src: string;
	alt: string;
}

export interface Sides {
	top?: number;
	right?: number;
	bottom?: number;
	left?: number;
}

export interface Background {
	color?: string;
	image?: MediaRef;
}

export interface Border {
	width?: number;
	radius?: number;
	color?: string;
}

/** The control keys an administrator may set on one device. */
export interface StylePartial {
	contentWidth?: "full" | "boxed";
	gap?: number;
	alignX?: "start" | "center" | "end";
	alignY?: "start" | "center" | "end";
	minHeight?: number;
	visibility?: "visible" | "hidden";
	margin?: Sides;
	padding?: Sides;
	fontFamily?: string;
	fontSize?: number;
	fontWeight?: number;
	lineHeight?: number;
	color?: string;
	background?: Background;
	border?: Border;
}

export interface Style {
	base: StylePartial;
	tablet?: StylePartial;
	mobile?: StylePartial;
}

export type Block =
	| { type: "heading"; text: string; level: 1 | 2 | 3 | 4; style: Style }
	| { type: "text"; text: string; style: Style }
	| { type: "image"; image: MediaRef; style: Style }
	| { type: "button"; label: string; url: string; newTab: boolean; style: Style }
	| { type: "spacer"; style: Style };

export interface Column {
	/** Desktop (base) integer share of the 12-column grid. Shares in a section sum to 12. */
	share: number;
	/**
	 * Optional tablet and mobile overrides. When any column in a section sets a
	 * device, every column sets it and those shares sum to 12. Unset: tablet keeps
	 * the desktop shares and mobile stacks the columns.
	 */
	tablet?: number;
	mobile?: number;
	blocks: Block[];
}

export interface Section {
	columns: Column[];
	style: Style;
}

export interface LayoutDocument {
	sections: Section[];
}

// ---------------------------------------------------------------------------
// Primitive readers
// ---------------------------------------------------------------------------

type Reader<T> = (value: unknown, path: string) => T;

function reject(code: LayoutRejectedCode, message: string): never {
	throw new LayoutRejected(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
	if (!isRecord(value)) return reject("BAD_TREE", `${path} must be an object`);
	return value;
}

function asArray(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) return reject("BAD_TREE", `${path} must be an array`);
	return value;
}

function describeKey(key: string): string {
	return JSON.stringify(key.length > 40 ? `${key.slice(0, 40)}...` : key);
}

/**
 * Read an object with a closed set of keys. Keys not in `shape` are rejected
 * with UNKNOWN_KEY. Keys in `required` must be present.
 */
function readShape(
	value: unknown,
	path: string,
	shape: Readonly<Record<string, Reader<unknown>>>,
	required: readonly string[] = [],
): Record<string, unknown> {
	const input = asRecord(value, path);
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(input)) {
		if (!Object.hasOwn(shape, key)) {
			return reject("UNKNOWN_KEY", `Unknown key ${describeKey(key)} at ${path}`);
		}
	}
	for (const key of required) {
		if (!Object.hasOwn(input, key)) return reject("BAD_TREE", `${path}.${key} is required`);
	}
	for (const key of Object.keys(shape)) {
		if (Object.hasOwn(input, key) && input[key] !== undefined) {
			out[key] = shape[key]!(input[key], `${path}.${key}`);
		}
	}
	return out;
}

function readString(max: number): Reader<string> {
	return (value, path) => {
		if (typeof value !== "string") return reject("BAD_TREE", `${path} must be a string`);
		if (value.length > max) return reject("BAD_TREE", `${path} is too long`);
		return value;
	};
}

const readBoolean: Reader<boolean> = (value, path) => {
	if (typeof value !== "boolean") return reject("BAD_TREE", `${path} must be a boolean`);
	return value;
};

function readNumber(min: number, max: number): Reader<number> {
	return (value, path) => {
		if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
			return reject("BAD_TREE", `${path} must be a number from ${min} to ${max}`);
		}
		return value;
	};
}

function readEnum<T extends string>(...allowed: readonly T[]): Reader<T> {
	return (value, path) => {
		if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
			return reject("BAD_TREE", `${path} must be one of ${allowed.join(", ")}`);
		}
		return value as T;
	};
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const readColor: Reader<string> = (value, path) => {
	if (typeof value !== "string" || !HEX_COLOR.test(value)) {
		return reject("BAD_TREE", `${path} must be a hex color`);
	}
	return value;
};

/** Font choices are identifiers from the site's enumerated list, never CSS. */
export const FONT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const readFontFamily: Reader<string> = (value, path) => {
	if (typeof value !== "string" || !FONT_ID.test(value)) {
		return reject("BAD_TREE", `${path} must be a font identifier`);
	}
	return value;
};

const readFontWeight: Reader<number> = (value, path) => {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 100 ||
		value > 900 ||
		value % 100 !== 0
	) {
		return reject("BAD_TREE", `${path} must be 100, 200, ... 900`);
	}
	return value;
};

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

// Whitespace and control characters (including tab/newline tricks such as
// "java\tscript:") are never valid in a stored URL.
// oxlint-disable-next-line no-control-regex
const URL_FORBIDDEN_CHARS = /[\u0000-\u0020\u007f-\u009f\\]/;
const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;

function readUrl(allowedSchemes: readonly string[]): Reader<string> {
	return (value, path) => {
		if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
			return reject("BAD_URL", `${path} must be a URL`);
		}
		if (URL_FORBIDDEN_CHARS.test(value)) return reject("BAD_URL", `${path} is not a valid URL`);
		const scheme = URL_SCHEME.exec(value);
		if (scheme) {
			if (!allowedSchemes.includes(scheme[1]!.toLowerCase())) {
				return reject("BAD_URL", `${path} uses a scheme that is not allowed`);
			}
			return value;
		}
		// Root-relative only. "//host" is protocol-relative, not root-relative.
		if (!value.startsWith("/") || value.startsWith("//")) {
			return reject("BAD_URL", `${path} must be an absolute or root-relative URL`);
		}
		return value;
	};
}

const readLinkUrl = readUrl(["http", "https", "mailto", "tel"]);
const readImageUrl = readUrl(["http", "https"]);

const readMediaRef: Reader<MediaRef> = (value, path) =>
	readShape(
		value,
		path,
		{ id: readString(200), src: readImageUrl, alt: readString(1000) },
		["id", "src", "alt"],
	) as unknown as MediaRef;

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

const readSpacing = (min: number): Reader<Sides> => {
	const side = readNumber(min, 400);
	return (value, path) =>
		readShape(value, path, { top: side, right: side, bottom: side, left: side }) as Sides;
};

const readBackground: Reader<Background> = (value, path) =>
	readShape(value, path, { color: readColor, image: readMediaRef }) as Background;

const readBorder: Reader<Border> = (value, path) =>
	readShape(value, path, {
		width: readNumber(0, 50),
		radius: readNumber(0, 500),
		color: readColor,
	}) as Border;

const STYLE_PARTIAL_SHAPE: Readonly<Record<string, Reader<unknown>>> = {
	contentWidth: readEnum("full", "boxed"),
	gap: readNumber(0, 400),
	alignX: readEnum("start", "center", "end"),
	alignY: readEnum("start", "center", "end"),
	minHeight: readNumber(0, 2000),
	visibility: readEnum("visible", "hidden"),
	margin: readSpacing(-400),
	padding: readSpacing(0),
	fontFamily: readFontFamily,
	fontSize: readNumber(8, 200),
	fontWeight: readFontWeight,
	lineHeight: readNumber(0.5, 4),
	color: readColor,
	background: readBackground,
	border: readBorder,
};

const readStylePartial: Reader<StylePartial> = (value, path) =>
	readShape(value, path, STYLE_PARTIAL_SHAPE) as StylePartial;

const readStyle: Reader<Style> = (value, path) => {
	const parsed = readShape(value, path, {
		base: readStylePartial,
		tablet: readStylePartial,
		mobile: readStylePartial,
	});
	return { ...parsed, base: parsed.base ?? {} } as unknown as Style;
};

function readOptionalStyle(input: Record<string, unknown>, path: string): Style {
	return Object.hasOwn(input, "style") ? readStyle(input.style, `${path}.style`) : { base: {} };
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

const STRUCTURE_TYPES: readonly string[] = ["section", "column", "columns"];

const readHeadingLevel: Reader<1 | 2 | 3 | 4> = (value, path) => {
	if (value !== 1 && value !== 2 && value !== 3 && value !== 4) {
		return reject("BAD_TREE", `${path} must be 1, 2, 3, or 4`);
	}
	return value;
};

function readBlock(value: unknown, path: string): Block {
	const input = asRecord(value, path);
	const type = input.type;
	if (typeof type !== "string") return reject("BAD_TREE", `${path}.type must be a string`);
	if (STRUCTURE_TYPES.includes(type)) {
		return reject("BAD_TREE", `${path}: sections and columns are structure, not blocks`);
	}

	const common = { type: readEnum("heading", "text", "image", "button", "spacer"), style: readStyle };
	let parsed: Record<string, unknown>;
	switch (type) {
		case "heading":
			parsed = readShape(
				input,
				path,
				{ ...common, text: readString(10_000), level: readHeadingLevel },
				["text", "level"],
			);
			break;
		case "text":
			parsed = readShape(input, path, { ...common, text: readString(100_000) }, ["text"]);
			break;
		case "image":
			parsed = readShape(input, path, { ...common, image: readMediaRef }, ["image"]);
			break;
		case "button":
			parsed = readShape(
				input,
				path,
				{ ...common, label: readString(200), url: readLinkUrl, newTab: readBoolean },
				["label", "url"],
			);
			parsed = { newTab: false, ...parsed };
			break;
		case "spacer":
			parsed = readShape(input, path, common);
			break;
		default:
			return reject("BAD_TREE", `${path}.type is not a known block type`);
	}
	return { ...parsed, style: parsed.style ?? { base: {} } } as unknown as Block;
}

function readShare(value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > COLUMN_GRID) {
		return reject("BAD_SHARE", `${path} must be an integer from 1 to ${COLUMN_GRID}`);
	}
	return value;
}

function readColumn(value: unknown, path: string): Column {
	const input = asRecord(value, path);
	if (Object.hasOwn(input, "columns")) {
		return reject("BAD_TREE", `${path}: columns cannot be nested`);
	}
	for (const key of Object.keys(input)) {
		if (key !== "share" && key !== "tablet" && key !== "mobile" && key !== "blocks") {
			return reject("UNKNOWN_KEY", `Unknown key ${describeKey(key)} at ${path}`);
		}
	}
	const column: Column = { share: readShare(input.share, `${path}.share`), blocks: [] };
	if (input.tablet !== undefined) column.tablet = readShare(input.tablet, `${path}.tablet`);
	if (input.mobile !== undefined) column.mobile = readShare(input.mobile, `${path}.mobile`);
	column.blocks = asArray(input.blocks, `${path}.blocks`).map((block, i) =>
		readBlock(block, `${path}.blocks[${i}]`),
	);
	return column;
}

function assertDeviceShares(columns: Column[], device: "tablet" | "mobile", path: string): void {
	const set = columns.filter((column) => column[device] !== undefined);
	if (set.length === 0) return;
	if (set.length !== columns.length) {
		return reject("BAD_SHARE", `${path}: every column must set ${device} when any column does`);
	}
	const total = set.reduce((sum, column) => sum + column[device]!, 0);
	if (total !== COLUMN_GRID) {
		return reject("BAD_SHARE", `${path} ${device} shares must sum to ${COLUMN_GRID}, got ${total}`);
	}
}

function readSection(value: unknown, path: string): Section {
	const input = asRecord(value, path);
	for (const key of Object.keys(input)) {
		if (key !== "columns" && key !== "style") {
			return reject("UNKNOWN_KEY", `Unknown key ${describeKey(key)} at ${path}`);
		}
	}
	const columns = asArray(input.columns, `${path}.columns`).map((column, i) =>
		readColumn(column, `${path}.columns[${i}]`),
	);
	const total = columns.reduce((sum, column) => sum + column.share, 0);
	if (total !== COLUMN_GRID) {
		return reject("BAD_SHARE", `${path}.columns shares must sum to ${COLUMN_GRID}, got ${total}`);
	}
	assertDeviceShares(columns, "tablet", `${path}.columns`);
	assertDeviceShares(columns, "mobile", `${path}.columns`);
	return { columns, style: readOptionalStyle(input, path) };
}

function assertSize(input: unknown): void {
	let json: string | undefined;
	try {
		json = JSON.stringify(input);
	} catch {
		return reject("BAD_TREE", "Layout must be JSON data");
	}
	if (json === undefined) return reject("BAD_TREE", "Layout must be JSON data");
	if (new TextEncoder().encode(json).byteLength > MAX_LAYOUT_BYTES) {
		return reject("TOO_LARGE", `Layout is larger than ${MAX_LAYOUT_BYTES} bytes`);
	}
}

/**
 * Validate an untrusted layout document and return a normalized copy.
 * The returned value contains only known keys. Throws LayoutRejected.
 */
export function parseLayout(input: unknown): LayoutDocument {
	assertSize(input);
	const root = asRecord(input, "layout");
	for (const key of Object.keys(root)) {
		if (key !== "sections") {
			return reject("UNKNOWN_KEY", `Unknown key ${describeKey(key)} at layout`);
		}
	}
	const sections = asArray(root.sections, "layout.sections").map((section, i) =>
		readSection(section, `layout.sections[${i}]`),
	);
	return { sections };
}
