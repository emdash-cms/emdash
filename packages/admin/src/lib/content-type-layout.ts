/**
 * The editor layout as Content Types arranges it: where each field can go, the slots a dragged
 * row can land in, the moves themselves, and the update a change sends. Pure functions over the
 * resolved layout the server returns.
 */

import type {
	CollectionEditorLayout,
	EditorLayoutGroup,
	EditorLayoutItem,
	FieldType,
	ResolvedEditorLayout,
} from "./api/schema.js";
import { isHeaderPart } from "./editor-layout.js";
import { slugifyIdentifier } from "./utils.js";

export type LayoutPlace = "header" | "page" | "panel";

export const LAYOUT_PLACES: readonly LayoutPlace[] = ["header", "page", "panel"];

/** What Content Types arranges: the title and body it keeps fixed, and the three areas. */
export interface LayoutArrangement {
	readonly title: string | null;
	readonly body: string | null;
	/** Field slugs and header parts, including the parts that don't show. */
	readonly header: readonly string[];
	readonly page: readonly EditorLayoutItem[];
	readonly panel: readonly EditorLayoutItem[];
}

export type LayoutDragItem =
	| { readonly kind: "field"; readonly slug: string }
	| { readonly kind: "part"; readonly part: string }
	| { readonly kind: "group"; readonly id: string };

/** Where a dragged row lands: an index in an area's top level, or in one of its groups. */
export interface LayoutSlot {
	readonly place: LayoutPlace;
	/** The group's ID, or null for the area's top level. */
	readonly group: string | null;
	/** The position among the area's or group's items, counted without the dragged row. */
	readonly index: number;
}

/** Field types that need the page's width. */
const PAGE_WIDTH_TYPES: ReadonlySet<string> = new Set(["portableText", "blocks", "repeater"]);

export function isLayoutGroup(item: EditorLayoutItem): item is EditorLayoutGroup {
	return typeof item === "object" && item !== null;
}

/**
 * The arrangement of a resolved layout. A header part the server reports as not shown keeps its
 * place in `storedHeader`, so an update to the header doesn't drop it.
 */
export function arrangementFromLayout(
	layout: ResolvedEditorLayout,
	storedHeader: readonly string[] | undefined,
): LayoutArrangement {
	return {
		title: layout.title,
		body: layout.body,
		header: listedHeader(layout, storedHeader),
		page: layout.page,
		panel: layout.panel,
	};
}

function listedHeader(
	{ header, notShown }: ResolvedEditorLayout,
	storedHeader: readonly string[] | undefined,
): readonly string[] {
	if (!notShown || !storedHeader) return header;
	const listed = new Set([...header, ...notShown.map(({ item }) => item)]);
	return [
		...new Set([
			...header.filter((item) => !storedHeader.includes(item)),
			...storedHeader.filter((item) => listed.has(item)),
		]),
	];
}

export function placeItems(
	arrangement: LayoutArrangement,
	place: LayoutPlace,
): readonly EditorLayoutItem[] {
	return arrangement[place];
}

function withPlace(
	arrangement: LayoutArrangement,
	place: LayoutPlace,
	items: readonly EditorLayoutItem[],
): LayoutArrangement {
	if (place === "header") {
		return { ...arrangement, header: items.filter((item) => typeof item === "string") };
	}
	return { ...arrangement, [place]: items };
}

export function findGroup(
	arrangement: LayoutArrangement,
	id: string,
): { place: LayoutPlace; group: EditorLayoutGroup } | null {
	for (const place of LAYOUT_PLACES) {
		const group = placeItems(arrangement, place).find(
			(item): item is EditorLayoutGroup => isLayoutGroup(item) && item.id === id,
		);
		if (group) return { place, group };
	}
	return null;
}

/** Every group ID the arrangement uses, in either area. */
export function groupIds(arrangement: LayoutArrangement): Set<string> {
	const ids = new Set<string>();
	for (const place of LAYOUT_PLACES) {
		for (const item of arrangement[place]) {
			if (isLayoutGroup(item)) ids.add(item.id);
		}
	}
	return ids;
}

/** Whether `place` shows the field, ignoring groups. */
export function placeAcceptsField(
	arrangement: LayoutArrangement,
	fieldTypes: Readonly<Record<string, FieldType>>,
	place: LayoutPlace,
	slug: string,
): boolean {
	if (slug === arrangement.title) return place === "header";
	if (slug === arrangement.body) return place === "page";
	if (place === "page") return true;
	const type = fieldTypes[slug];
	return type !== undefined && !PAGE_WIDTH_TYPES.has(type);
}

/** Whether the dragged row can land in `place`, at its top level or in a group. */
function accepts(
	arrangement: LayoutArrangement,
	fieldTypes: Readonly<Record<string, FieldType>>,
	item: LayoutDragItem,
	place: LayoutPlace,
	inGroup: boolean,
): boolean {
	switch (item.kind) {
		case "part":
			return place === "header" && !inGroup;
		case "group": {
			if (place === "header" || inGroup) return false;
			const group = findGroup(arrangement, item.id)?.group;
			return (
				group !== undefined &&
				group.fields.every((slug) => placeAcceptsField(arrangement, fieldTypes, place, slug))
			);
		}
		case "field":
			if (inGroup && (place === "header" || item.slug === arrangement.body)) return false;
			return placeAcceptsField(arrangement, fieldTypes, place, item.slug);
	}
}

function isItem(entry: EditorLayoutItem, item: LayoutDragItem): boolean {
	switch (item.kind) {
		case "field":
			return entry === item.slug;
		case "part":
			return entry === item.part;
		case "group":
			return isLayoutGroup(entry) && entry.id === item.id;
	}
}

/** Every slot the dragged row can land in, in display order, including the one it's in. */
export function layoutSlots(
	arrangement: LayoutArrangement,
	fieldTypes: Readonly<Record<string, FieldType>>,
	item: LayoutDragItem,
): LayoutSlot[] {
	const slots: LayoutSlot[] = [];
	for (const place of LAYOUT_PLACES) {
		const items = arrangement[place].filter((entry) => !isItem(entry, item));
		const topLevel = accepts(arrangement, fieldTypes, item, place, false);
		const intoGroups = item.kind === "field" && accepts(arrangement, fieldTypes, item, place, true);
		for (let index = 0; index <= items.length; index++) {
			if (topLevel) slots.push({ place, group: null, index });
			const entry = items[index];
			if (intoGroups && entry !== undefined && isLayoutGroup(entry)) {
				const count = entry.fields.filter((slug) => slug !== item.slug).length;
				for (let position = 0; position <= count; position++) {
					slots.push({ place, group: entry.id, index: position });
				}
			}
		}
	}
	return slots;
}

/** The slot the row is in now. */
export function currentSlot(
	arrangement: LayoutArrangement,
	item: LayoutDragItem,
): LayoutSlot | null {
	for (const place of LAYOUT_PLACES) {
		const items = arrangement[place];
		for (const [index, entry] of items.entries()) {
			if (isItem(entry, item)) return { place, group: null, index };
			if (item.kind === "field" && isLayoutGroup(entry)) {
				const position = entry.fields.indexOf(item.slug);
				if (position !== -1) return { place, group: entry.id, index: position };
			}
		}
	}
	return null;
}

export function sameSlot(a: LayoutSlot | null, b: LayoutSlot | null): boolean {
	return a?.place === b?.place && a?.group === b?.group && a?.index === b?.index;
}

function removeItem(
	arrangement: LayoutArrangement,
	item: LayoutDragItem,
): {
	arrangement: LayoutArrangement;
	removed: EditorLayoutItem | null;
	/** The group the field was in. */
	fromGroup: string | null;
} {
	for (const place of LAYOUT_PLACES) {
		const items = placeItems(arrangement, place);
		const index = items.findIndex((entry) => isItem(entry, item));
		if (index !== -1) {
			return {
				arrangement: withPlace(arrangement, place, items.toSpliced(index, 1)),
				removed: items[index]!,
				fromGroup: null,
			};
		}
		if (item.kind !== "field") continue;
		const groupIndex = items.findIndex(
			(entry) => isLayoutGroup(entry) && entry.fields.includes(item.slug),
		);
		const group = items[groupIndex];
		if (group !== undefined && isLayoutGroup(group)) {
			const next = { ...group, fields: group.fields.filter((slug) => slug !== item.slug) };
			return {
				arrangement: withPlace(arrangement, place, items.with(groupIndex, next)),
				removed: item.slug,
				fromGroup: group.id,
			};
		}
	}
	return { arrangement, removed: null, fromGroup: null };
}

/** The arrangement without the group if a move left it empty. */
function dropIfEmpty(arrangement: LayoutArrangement, id: string | null): LayoutArrangement {
	const target = id === null ? null : findGroup(arrangement, id);
	if (!target || target.group.fields.length > 0) return arrangement;
	return withPlace(
		arrangement,
		target.place,
		arrangement[target.place].filter((item) => item !== target.group),
	);
}

function insertAt(
	arrangement: LayoutArrangement,
	slot: LayoutSlot,
	value: EditorLayoutItem,
): LayoutArrangement {
	const items = placeItems(arrangement, slot.place);
	if (slot.group === null) {
		return withPlace(arrangement, slot.place, items.toSpliced(slot.index, 0, value));
	}
	const groupIndex = items.findIndex((entry) => isLayoutGroup(entry) && entry.id === slot.group);
	const group = items[groupIndex];
	if (group === undefined || !isLayoutGroup(group) || typeof value !== "string") return arrangement;
	const next = { ...group, fields: group.fields.toSpliced(slot.index, 0, value) };
	return withPlace(arrangement, slot.place, items.with(groupIndex, next));
}

/**
 * The arrangement with the row moved into `slot`. A group the move leaves empty goes, as it does
 * on the server.
 */
export function moveToSlot(
	arrangement: LayoutArrangement,
	item: LayoutDragItem,
	slot: LayoutSlot,
): LayoutArrangement {
	const { arrangement: without, removed, fromGroup } = removeItem(arrangement, item);
	if (removed === null) return arrangement;
	const inserted = insertAt(without, slot, removed);
	if (inserted === without) return arrangement;
	return dropIfEmpty(inserted, fromGroup);
}

/** The field moved to the end of `place`'s top level. */
export function moveFieldToPlace(
	arrangement: LayoutArrangement,
	slug: string,
	place: LayoutPlace,
): LayoutArrangement {
	const item = { kind: "field", slug } as const;
	const { arrangement: without } = removeItem(arrangement, item);
	return moveToSlot(arrangement, item, { place, group: null, index: without[place].length });
}

/** The field moved to the end of a group. */
export function moveFieldToGroup(
	arrangement: LayoutArrangement,
	slug: string,
	id: string,
): LayoutArrangement {
	const target = findGroup(arrangement, id);
	if (!target) return arrangement;
	const count = target.group.fields.filter((field) => field !== slug).length;
	return moveToSlot(
		arrangement,
		{ kind: "field", slug },
		{ place: target.place, group: id, index: count },
	);
}

/** A new group holding the field, where the field was. */
export function groupField(
	arrangement: LayoutArrangement,
	slug: string,
	group: { id: string; label: string },
): LayoutArrangement {
	const slot = currentSlot(arrangement, { kind: "field", slug });
	if (!slot || slot.place === "header") return arrangement;
	const { arrangement: without, fromGroup } = removeItem(arrangement, { kind: "field", slug });
	const index =
		fromGroup === null
			? slot.index
			: without[slot.place].findIndex((entry) => isLayoutGroup(entry) && entry.id === fromGroup) +
				1;
	const grouped = insertAt(
		without,
		{ place: slot.place, group: null, index },
		{ id: group.id, label: group.label, fields: [slug] },
	);
	return dropIfEmpty(grouped, fromGroup);
}

/** An empty group at the end of an area. Groups stay local until they hold a field. */
export function addGroup(
	arrangement: LayoutArrangement,
	place: "page" | "panel",
	group: { id: string; label: string },
): LayoutArrangement {
	return withPlace(arrangement, place, [
		...arrangement[place],
		{ id: group.id, label: group.label, fields: [] },
	]);
}

export function renameGroup(
	arrangement: LayoutArrangement,
	id: string,
	label: string,
): LayoutArrangement {
	const target = findGroup(arrangement, id);
	if (!target) return arrangement;
	return withPlace(
		arrangement,
		target.place,
		arrangement[target.place].map((item) =>
			isLayoutGroup(item) && item.id === id ? { ...item, label } : item,
		),
	);
}

/** The arrangement without the group, its fields left where the group was. */
export function removeGroup(arrangement: LayoutArrangement, id: string): LayoutArrangement {
	const target = findGroup(arrangement, id);
	if (!target) return arrangement;
	return withPlace(
		arrangement,
		target.place,
		arrangement[target.place].flatMap((item) =>
			isLayoutGroup(item) && item.id === id ? item.fields : [item],
		),
	);
}

export function addHeaderPart(arrangement: LayoutArrangement, part: string): LayoutArrangement {
	if (arrangement.header.includes(part)) return arrangement;
	return { ...arrangement, header: [...arrangement.header, part] };
}

export function removeHeaderPart(arrangement: LayoutArrangement, part: string): LayoutArrangement {
	return { ...arrangement, header: arrangement.header.filter((item) => item !== part) };
}

/** The taxonomy names `terms:<taxonomy>` accepts. A seed file can create a taxonomy with another name. */
const TAXONOMY_PART_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * The header parts Add to header offers: each taxonomy while `terms` isn't listed, `terms` while
 * no single taxonomy is, then bylines, the publication date and, with a body, the reading time.
 */
export function addableHeaderParts(
	arrangement: LayoutArrangement,
	taxonomies: readonly string[],
): string[] {
	const header = new Set(arrangement.header);
	const hasAllTerms = header.has("terms");
	const hasOneTaxonomy = arrangement.header.some((item) => item.startsWith("terms:"));
	const ownParts = taxonomies.filter((name) => TAXONOMY_PART_NAME.test(name));
	return [
		...(hasAllTerms ? [] : ownParts.map((name) => `terms:${name}`)),
		...(taxonomies.length > 0 && !hasOneTaxonomy ? ["terms"] : []),
		"bylines",
		"publishedAt",
		...(arrangement.body !== null ? ["readingTime"] : []),
	].filter((part) => !header.has(part));
}

/**
 * The ID for a new group: the label as an identifier, or `group_1`, `group_2` and so on when that
 * leaves nothing, with `_2`, `_3` and so on appended while the ID is taken.
 */
export function groupIdForLabel(label: string, taken: ReadonlySet<string>): string {
	const base = slugifyIdentifier(label);
	if (!base) {
		let number = 1;
		while (taken.has(`group_${number}`)) number++;
		return `group_${number}`;
	}
	if (!taken.has(base)) return base;
	let suffix = 2;
	while (taken.has(`${base}_${suffix}`)) suffix++;
	return `${base}_${suffix}`;
}

function withoutEmptyGroups(items: readonly EditorLayoutItem[]): EditorLayoutItem[] {
	return items.filter((item) => !isLayoutGroup(item) || item.fields.length > 0);
}

function sameItems(a: readonly EditorLayoutItem[], b: readonly EditorLayoutItem[]): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The collection update a change sends: each area that changed, with every item it shows, or
 * null when nothing the server stores changed. Empty groups stay out until they hold a field.
 */
export function editorLayoutUpdate(
	before: LayoutArrangement,
	after: LayoutArrangement,
): CollectionEditorLayout | null {
	const update: CollectionEditorLayout = {};
	if (!sameItems(before.header, after.header)) update.header = [...after.header];
	for (const place of ["page", "panel"] as const) {
		const next = withoutEmptyGroups(after[place]);
		if (!sameItems(withoutEmptyGroups(before[place]), next)) update[place] = next;
	}
	return Object.keys(update).length > 0 ? update : null;
}

/**
 * `next`, with the empty groups `previous` had put back at their positions, since the server
 * never stores an empty group.
 */
export function keepEmptyGroups(
	previous: LayoutArrangement,
	next: LayoutArrangement,
): LayoutArrangement {
	let result = next;
	const taken = groupIds(next);
	for (const place of ["page", "panel"] as const) {
		for (const [index, item] of previous[place].entries()) {
			if (!isLayoutGroup(item) || item.fields.length > 0 || taken.has(item.id)) continue;
			const items = result[place];
			result = withPlace(result, place, items.toSpliced(Math.min(index, items.length), 0, item));
		}
	}
	return result;
}

/** The IDs Content Types gives the rows it renders, which drop slots anchor to. */
export const layoutRowId = {
	field: (slug: string) => `field:${slug}`,
	part: (part: string) => `part:${part}`,
	/** A group's box, holding its heading and fields. */
	group: (id: string) => `group:${id}`,
	groupHeading: (id: string) => `group-heading:${id}`,
	/** The row an empty group shows in place of fields. */
	groupHint: (id: string) => `group-hint:${id}`,
	area: (place: LayoutPlace) => `area:${place}`,
	/** The row an empty area shows in place of items. */
	areaHint: (place: LayoutPlace) => `area-hint:${place}`,
};

export function itemRowId(item: EditorLayoutItem): string {
	if (isLayoutGroup(item)) return layoutRowId.group(item.id);
	return isHeaderPart(item) ? layoutRowId.part(item) : layoutRowId.field(item);
}

/** Where the drop line for a slot shows: an edge of a rendered row, or a row it fills. */
export interface SlotAnchor {
	readonly id: string;
	readonly edge: "top" | "bottom" | "fill";
}

export function slotAnchor(
	arrangement: LayoutArrangement,
	item: LayoutDragItem,
	slot: LayoutSlot,
): SlotAnchor | null {
	const items = arrangement[slot.place].filter((entry) => !isItem(entry, item));
	if (slot.group === null) {
		const entry = items[slot.index];
		if (entry !== undefined) return { id: itemRowId(entry), edge: "top" };
		const last = items.at(-1);
		return last === undefined
			? { id: layoutRowId.areaHint(slot.place), edge: "fill" }
			: { id: itemRowId(last), edge: "bottom" };
	}
	const group = items.find(
		(entry): entry is EditorLayoutGroup => isLayoutGroup(entry) && entry.id === slot.group,
	);
	if (!group) return null;
	const fields = group.fields.filter((slug) => !isItem(slug, item));
	const member = fields[slot.index];
	if (member !== undefined) return { id: layoutRowId.field(member), edge: "top" };
	const last = fields.at(-1);
	return last === undefined
		? { id: layoutRowId.groupHint(group.id), edge: "fill" }
		: { id: layoutRowId.field(last), edge: "bottom" };
}

/** The row's position, counting from 1, among the items its area or group holds after a drop. */
export function slotPosition(
	arrangement: LayoutArrangement,
	item: LayoutDragItem,
	slot: LayoutSlot,
): { position: number; count: number } {
	const items = placeItems(moveToSlot(arrangement, item, slot), slot.place);
	const siblings: readonly EditorLayoutItem[] =
		slot.group === null
			? items
			: (items.find(
					(entry): entry is EditorLayoutGroup => isLayoutGroup(entry) && entry.id === slot.group,
				)?.fields ?? []);
	const index = siblings.findIndex((entry) => isItem(entry, item));
	return index === -1
		? { position: slot.index + 1, count: siblings.length + 1 }
		: { position: index + 1, count: siblings.length };
}

export interface RowBounds {
	readonly top: number;
	readonly bottom: number;
}

function placeAt(y: number, boundsOf: (id: string) => RowBounds | undefined): LayoutPlace | null {
	let nearest: LayoutPlace | null = null;
	let distance = Number.POSITIVE_INFINITY;
	for (const place of LAYOUT_PLACES) {
		const bounds = boundsOf(layoutRowId.area(place));
		if (!bounds) continue;
		if (y >= bounds.top && y <= bounds.bottom) return place;
		const away = y < bounds.top ? bounds.top - y : y - bounds.bottom;
		if (away < distance) {
			distance = away;
			nearest = place;
		}
	}
	return nearest;
}

function middle(bounds: RowBounds): number {
	return (bounds.top + bounds.bottom) / 2;
}

function slotInGroup(
	group: EditorLayoutGroup,
	item: LayoutDragItem,
	place: LayoutPlace,
	index: number,
	y: number,
	boundsOf: (id: string) => RowBounds | undefined,
): LayoutSlot {
	const heading = boundsOf(layoutRowId.groupHeading(group.id));
	if (heading && y < middle(heading)) return { place, group: null, index };
	let position = 0;
	for (const slug of group.fields) {
		const bounds = boundsOf(layoutRowId.field(slug));
		if (bounds && y < middle(bounds)) return { place, group: group.id, index: position };
		if (!isItem(slug, item)) position++;
	}
	return { place, group: group.id, index: position };
}

/**
 * The slot a row dragged to height `y` lands in, from the rows' measured bounds, or null where it
 * can't land. Inside a group's box, a field the group can hold joins it, except over the top half
 * of the group's heading; elsewhere a row lands before the first item whose middle is below `y`.
 */
export function slotAtPoint(
	arrangement: LayoutArrangement,
	fieldTypes: Readonly<Record<string, FieldType>>,
	item: LayoutDragItem,
	y: number,
	boundsOf: (id: string) => RowBounds | undefined,
): LayoutSlot | null {
	const place = placeAt(y, boundsOf);
	if (!place) return null;
	const intoGroups = item.kind === "field" && accepts(arrangement, fieldTypes, item, place, true);
	let slot: LayoutSlot | null = null;
	let index = 0;
	for (const entry of arrangement[place]) {
		const bounds = boundsOf(itemRowId(entry));
		const isActive = isItem(entry, item);
		if (bounds) {
			if (intoGroups && isLayoutGroup(entry) && y >= bounds.top && y <= bounds.bottom) {
				slot = slotInGroup(entry, item, place, index, y, boundsOf);
				break;
			}
			if (y < middle(bounds)) {
				slot = { place, group: null, index };
				break;
			}
		}
		if (!isActive) index++;
	}
	slot ??= { place, group: null, index };
	return layoutSlots(arrangement, fieldTypes, item).some((candidate) => sameSlot(candidate, slot))
		? slot
		: null;
}
