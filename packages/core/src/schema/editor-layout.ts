/**
 * Collection editor layout: where each field shows in the content editor.
 *
 * Every editor layout rule lives here. The module is pure, so the registry,
 * the schema API, MCP, the CLI, seeds and transfer all call it instead of
 * repeating a rule.
 */

import type { FieldType } from "./types.js";

/** Header parts. `terms:<taxonomy>` is the per-taxonomy form of `terms`. */
export type EditorLayoutHeaderPart =
	| "terms"
	| `terms:${string}`
	| "bylines"
	| "publishedAt"
	| "readingTime";

/** A named section of fields on the page or in the settings panel. */
export interface EditorLayoutGroup {
	/** Unique within the layout. Uses the field slug format. */
	id: string;
	/** The section heading, 1 to 100 characters. */
	label: string;
	/** The fields in the group, in order. At least one. */
	fields: string[];
}

export type EditorLayoutItem = string | EditorLayoutGroup;

/** The `editorLayout` setting. A missing key uses its default. */
export interface CollectionEditorLayout {
	/** The header, in reading order: field slugs and header parts. */
	header?: string[];
	/** The page, in order: field slugs and groups. */
	page?: EditorLayoutItem[];
	/** The settings panel, in order: field slugs and groups. */
	panel?: EditorLayoutItem[];
	/** The body field, or `false` for no body. */
	body?: string | false;
}

/**
 * The setting as stored. It keeps keys and item shapes written by a later
 * version, so it is read as an untyped record and checked item by item.
 */
export type StoredEditorLayout = Record<string, unknown>;

export type EditorLayoutSource = "explicit" | "default";

/** Where every field shows, after defaults and checks. Always complete. */
export interface ResolvedEditorLayout {
	/** The title field, or `null` when the collection has no title. */
	title: string | null;
	/** The body field, or `null` when the collection has no body. */
	body: string | null;
	/** Field slugs and header parts in order, with the title first unless placed. */
	header: string[];
	/** Field slugs and groups in order, including the body. */
	page: EditorLayoutItem[];
	panel: EditorLayoutItem[];
	source: {
		header: EditorLayoutSource;
		page: EditorLayoutSource;
		panel: EditorLayoutSource;
		body: EditorLayoutSource;
	};
	/** Header parts the setting lists that don't show, and why. Absent when they all show. */
	notShown?: { item: string; reason: string }[];
}

/** A field as the layout sees it. Pass fields in field order. */
export interface EditorLayoutField {
	slug: string;
	type: FieldType;
	widget?: string;
}

/** A schema change that can leave a stored layout pointing at the wrong place. */
export type EditorLayoutChange =
	| { kind: "fieldDeleted"; slug: string }
	| { kind: "fieldTypeChanged"; slug: string; type: FieldType }
	| { kind: "titleFieldSet"; slug: string; type: FieldType };

export type EditorLayoutUpdateResult =
	| { ok: true; value: StoredEditorLayout | null }
	| { ok: false; message: string };

export const EDITOR_LAYOUT_KEYS = ["header", "page", "panel", "body"] as const;

export const MAX_EDITOR_LAYOUT_GROUP_LABEL_LENGTH = 100;

type LayoutKey = (typeof EDITOR_LAYOUT_KEYS)[number];
type PlaceKey = "header" | "page" | "panel";
type ItemPlaceKey = "page" | "panel";

const PLACE_KEYS: readonly PlaceKey[] = ["header", "page", "panel"];
const SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;
const TERMS_PREFIX = "terms:";
const NAMED_PARTS: ReadonlySet<string> = new Set([
	"terms",
	"bylines",
	"publishedAt",
	"readingTime",
]);
const PART_LIST = "terms, terms:<taxonomy>, bylines, publishedAt, readingTime";
/** Rich text, blocks and repeater fields need the page's width. */
const PAGE_WIDTH_TYPES: ReadonlySet<string> = new Set(["portableText", "blocks", "repeater"]);
const TITLE_TYPES: ReadonlySet<string> = new Set(["string", "slug"]);
const GROUP_KEYS: ReadonlySet<string> = new Set(["id", "label", "fields"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLayoutKey(key: string): key is LayoutKey {
	return (EDITOR_LAYOUT_KEYS as readonly string[]).includes(key);
}

function isHeaderPart(name: string): name is EditorLayoutHeaderPart {
	if (NAMED_PARTS.has(name)) return true;
	return name.startsWith(TERMS_PREFIX) && SLUG_PATTERN.test(name.slice(TERMS_PREFIX.length));
}

function needsPageWidth(type: string): boolean {
	return PAGE_WIDTH_TYPES.has(type);
}

/** Whether a label is 1 to 100 characters, counting code points rather than UTF-16 units. */
function isGroupLabel(label: string): boolean {
	if (label.trim().length === 0) return false;
	let length = 0;
	for (const _character of label) length++;
	return length <= MAX_EDITOR_LAYOUT_GROUP_LABEL_LENGTH;
}

/**
 * A group the resolver can use. A group with extra keys still counts, so a
 * later version's additions to a group don't hide its fields.
 */
function readGroup(item: unknown): EditorLayoutGroup | undefined {
	if (!isRecord(item)) return undefined;
	const { id, label, fields } = item;
	if (typeof id !== "string" || !SLUG_PATTERN.test(id)) return undefined;
	if (typeof label !== "string" || !isGroupLabel(label) || !Array.isArray(fields)) return undefined;
	return { id, label, fields: fields.filter((name): name is string => typeof name === "string") };
}

/** Field names a stored list places, ignoring item shapes this version can't read. */
function listedNames(list: unknown): Set<string> {
	const names = new Set<string>();
	if (!Array.isArray(list)) return names;
	for (const item of list) {
		if (typeof item === "string") names.add(item);
		else for (const name of readGroup(item)?.fields ?? []) names.add(name);
	}
	return names;
}

/** Boundary parse of the `editor_layout` column. Anything but a JSON object is no setting. */
export function parseStoredEditorLayout(
	raw: string | null | undefined,
): StoredEditorLayout | undefined {
	if (!raw) return undefined;
	try {
		const parsed: unknown = JSON.parse(raw);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

class LayoutFields {
	readonly bySlug: ReadonlyMap<string, EditorLayoutField>;
	readonly title: string | null;

	constructor(
		readonly ordered: readonly EditorLayoutField[],
		titleField: string | undefined,
	) {
		this.bySlug = new Map(ordered.map((field) => [field.slug, field]));
		const titleCandidate = this.bySlug.get(titleField ?? "title");
		this.title =
			titleCandidate && TITLE_TYPES.has(titleCandidate.type) ? titleCandidate.slug : null;
	}

	isBodyCandidate(slug: string): boolean {
		const field = this.bySlug.get(slug);
		return (
			field !== undefined && field.type === "portableText" && !field.widget && slug !== this.title
		);
	}

	body(setting: unknown): string | null {
		if (setting === false) return null;
		if (typeof setting === "string" && this.isBodyCandidate(setting)) return setting;
		if (this.isBodyCandidate("content")) return "content";
		if (this.isBodyCandidate("body")) return "body";
		return null;
	}

	reasonForNoBody(setting: unknown): string {
		if (setting === false) {
			return "This collection has no body, because editorLayout.body is false.";
		}
		const candidates = this.ordered
			.map((field) => field.slug)
			.filter((slug) => this.isBodyCandidate(slug));
		const next =
			candidates.length > 0
				? `Set editorLayout.body to its Portable Text field: ${candidates.join(" or ")}.`
				: this.bySlug.has("content")
					? "Add a Portable Text field and set editorLayout.body to it."
					: 'Add a Portable Text field named "content".';
		return `This collection has no body to measure. ${next}`;
	}

	headerAccepts(slug: string): boolean {
		const field = this.bySlug.get(slug);
		if (!field) return false;
		return slug === this.title || !needsPageWidth(field.type);
	}

	placeAccepts(place: ItemPlaceKey, slug: string): boolean {
		const field = this.bySlug.get(slug);
		if (!field || slug === this.title) return false;
		return place === "page" || !needsPageWidth(field.type);
	}

	slugList(): string {
		return this.ordered.length > 0 ? this.ordered.map((field) => field.slug).join(", ") : "none";
	}
}

/**
 * Resolve where every field shows. Never throws: names that fail a check,
 * unknown keys, repeated group IDs and unknown item shapes are ignored, so the
 * editor keeps working over a stale or newer stored layout.
 */
export function resolveEditorLayout(input: {
	titleField: string | undefined;
	editorLayout: StoredEditorLayout | undefined;
	fields: readonly EditorLayoutField[];
	/** Taxonomy names that apply to this collection. */
	taxonomies: readonly string[];
	/** The site's other taxonomy names, which only make a reason in `notShown` more exact. */
	otherTaxonomies?: readonly string[];
}): ResolvedEditorLayout {
	const layout = input.editorLayout ?? {};
	const fields = new LayoutFields(input.fields, input.titleField);
	const { title } = fields;
	const body = fields.body(layout.body);
	const taxonomies = new Set(input.taxonomies);
	const placed = new Set<string>();

	const headerSource: readonly unknown[] = Array.isArray(layout.header)
		? layout.header
		: defaultHeader(fields, listedNames(layout.page), listedNames(layout.panel));

	/** Why a header part can't show, or `null` when it can. */
	const reasonHidden = (part: EditorLayoutHeaderPart): string | null => {
		if (part === "terms") {
			return taxonomies.size > 0
				? null
				: "This collection has no taxonomies. Add it to a taxonomy's collections to show its terms.";
		}
		if (part.startsWith(TERMS_PREFIX)) {
			const name = part.slice(TERMS_PREFIX.length);
			if (taxonomies.has(name)) {
				return headerSource.includes("terms") ? '"terms" already shows every taxonomy.' : null;
			}
			if (input.otherTaxonomies?.includes(name)) {
				return `The taxonomy "${name}" isn't assigned to this collection. Add the collection to that taxonomy's collections to show its terms.`;
			}
			return taxonomies.size > 0
				? `There is no taxonomy named "${name}". This collection has: ${[...taxonomies].join(", ")}.`
				: `There is no taxonomy named "${name}", and this collection has none.`;
		}
		if (part === "readingTime" && body === null) return fields.reasonForNoBody(layout.body);
		return null;
	};

	const header: string[] = [];
	const hidden = new Map<string, string>();
	for (const item of headerSource) {
		if (typeof item !== "string" || header.includes(item)) continue;
		if (fields.headerAccepts(item)) {
			header.push(item);
			placed.add(item);
		} else if (isHeaderPart(item)) {
			const reason = reasonHidden(item);
			if (reason === null) header.push(item);
			else hidden.set(item, reason);
		}
	}
	if (title !== null && !placed.has(title)) {
		header.unshift(title);
		placed.add(title);
	}
	const notShown = Array.isArray(layout.header)
		? Array.from(hidden, ([item, reason]) => ({ item, reason }))
		: [];

	const claimedGroupIds = new Set<string>();
	const placeItems = (place: ItemPlaceKey, list: readonly unknown[]): EditorLayoutItem[] => {
		const items: EditorLayoutItem[] = [];
		const accepts = (slug: string) => fields.placeAccepts(place, slug) && !placed.has(slug);
		for (const item of list) {
			if (typeof item === "string") {
				if (!accepts(item)) continue;
				placed.add(item);
				items.push(item);
				continue;
			}
			const group = readGroup(item);
			if (!group || claimedGroupIds.has(group.id)) continue;
			const groupFields: string[] = [];
			for (const slug of group.fields) {
				if (slug === body || !accepts(slug)) continue;
				placed.add(slug);
				groupFields.push(slug);
			}
			if (groupFields.length === 0) continue;
			claimedGroupIds.add(group.id);
			items.push({ ...group, fields: groupFields });
		}
		return items;
	};

	const panel = Array.isArray(layout.panel) ? placeItems("panel", layout.panel) : [];

	let page: EditorLayoutItem[];
	if (Array.isArray(layout.page)) {
		const listed = placeItems("page", layout.page);
		page = [];
		if (body !== null && !placed.has(body)) {
			page.push(body);
			placed.add(body);
		}
		page.push(...listed);
		for (const field of input.fields) {
			if (!placed.has(field.slug)) page.push(field.slug);
		}
	} else {
		page = input.fields.map((field) => field.slug).filter((slug) => !placed.has(slug));
	}

	return {
		title,
		body,
		header,
		page,
		panel,
		source: {
			header: sourceOf(Array.isArray(layout.header)),
			page: sourceOf(Array.isArray(layout.page)),
			panel: sourceOf(Array.isArray(layout.panel)),
			body: sourceOf(typeof layout.body === "string" || layout.body === false),
		},
		...(notShown.length > 0 ? { notShown } : {}),
	};
}

function sourceOf(provided: boolean): EditorLayoutSource {
	return provided ? "explicit" : "default";
}

/**
 * The blog template's header, without fields the setting places elsewhere. An
 * excerpt or a featured image marks a post, whose page credits and dates it.
 */
function defaultHeader(
	fields: LayoutFields,
	onPage: ReadonlySet<string>,
	inPanel: ReadonlySet<string>,
): string[] {
	const has = (slug: string, type: FieldType) => fields.bySlug.get(slug)?.type === type;
	const hasExcerpt = has("excerpt", "text");
	const hasFeaturedImage = has("featured_image", "image");
	const unlessPlaced = (slug: string) => (onPage.has(slug) || inPanel.has(slug) ? [] : [slug]);
	return [
		"terms",
		...(fields.title === null ? [] : [fields.title]),
		...(hasExcerpt ? unlessPlaced("excerpt") : []),
		...(hasExcerpt || hasFeaturedImage ? ["bylines", "publishedAt", "readingTime"] : []),
		...(hasFeaturedImage ? unlessPlaced("featured_image") : []),
	];
}

/**
 * Apply a write to the stored setting. Validates only the keys sent, against
 * the collection's fields and the stored values of the other keys. A key set
 * to `null` is removed; `update === null` removes the whole setting.
 */
export function applyEditorLayoutUpdate(input: {
	/** Collection slug, for messages. */
	collection: string;
	stored: StoredEditorLayout | undefined;
	/** The request's `editorLayout` value. */
	update: unknown;
	titleField: string | undefined;
	fields: readonly EditorLayoutField[];
}): EditorLayoutUpdateResult {
	const { update } = input;
	if (update === null) return { ok: true, value: null };
	if (!isRecord(update)) return { ok: false, message: "editorLayout must be an object or null" };

	for (const key of Object.keys(update)) {
		if (!isLayoutKey(key)) {
			return {
				ok: false,
				message: `editorLayout.${key} is not supported by this version of EmDash (supported: ${EDITOR_LAYOUT_KEYS.join(", ")})`,
			};
		}
	}

	const next: StoredEditorLayout = { ...input.stored };
	const sent = new Set<LayoutKey>();
	for (const key of EDITOR_LAYOUT_KEYS) {
		const value = update[key];
		if (value === undefined) continue;
		if (value === null) {
			delete next[key];
		} else {
			next[key] = value;
			sent.add(key);
		}
	}

	const fields = new LayoutFields(input.fields, input.titleField);
	const message = new LayoutValidator(
		input.collection,
		fields,
		next,
		sent,
		fields.body(next.body) !== fields.body(input.stored?.body),
	).validate();
	if (message) return { ok: false, message };
	return { ok: true, value: Object.keys(next).length > 0 ? next : null };
}

class LayoutValidator {
	private readonly placesOf = new Map<string, PlaceKey[]>();
	private readonly groupIdSent = new Map<string, boolean[]>();
	private body: string | null = null;

	constructor(
		private readonly collection: string,
		private readonly fields: LayoutFields,
		private readonly layout: StoredEditorLayout,
		private readonly sent: ReadonlySet<LayoutKey>,
		/** True when the write gives the collection another body, so stored groups must not hold it. */
		private readonly bodyChanged: boolean,
	) {}

	validate(): string | undefined {
		if (this.sent.has("body")) {
			const message = this.checkBody(this.layout.body);
			if (message) return message;
		}
		this.body = this.fields.body(this.layout.body);

		for (const place of PLACE_KEYS) {
			const list = this.layout[place];
			if (!this.sent.has(place)) {
				const message = this.collectStored(place, list);
				if (message) return message;
				continue;
			}
			if (!Array.isArray(list)) return `editorLayout.${place} must be an array`;
			const message = place === "header" ? this.checkHeader(list) : this.checkItems(place, list);
			if (message) return message;
		}

		for (const place of PLACE_KEYS) {
			if (!this.sent.has(place)) continue;
			for (const [slug, places] of this.placesOf) {
				if (places.length > 1 && places.includes(place)) {
					const [first, second] = PLACE_KEYS.filter((key) => places.includes(key));
					return `"${slug}" is in both editorLayout.${first} and editorLayout.${second}; a field can have only one place`;
				}
			}
		}

		for (const [id, sentFlags] of this.groupIdSent) {
			if (sentFlags.length > 1 && sentFlags.includes(true)) {
				return `editorLayout has two groups with the id "${id}"`;
			}
		}
		return undefined;
	}

	private notAField(place: LayoutKey, name: string): string {
		return `editorLayout.${place} "${name}" is not a field on "${this.collection}" (fields: ${this.fields.slugList()})`;
	}

	private needsPageWidth(place: PlaceKey, field: EditorLayoutField): string {
		return `editorLayout.${place} cannot include "${field.slug}": rich text, blocks and repeater fields need the page's width (got "${field.type}")`;
	}

	private bodyInGroup(place: ItemPlaceKey, groupId: string, slug: string): string {
		return `editorLayout.${place} group "${groupId}" cannot include "${slug}": the body can't be in a group`;
	}

	private place(slug: string, place: PlaceKey): void {
		const places = this.placesOf.get(slug) ?? [];
		if (!places.includes(place)) places.push(place);
		this.placesOf.set(slug, places);
	}

	private claimGroupId(id: string, sent: boolean): void {
		const flags = this.groupIdSent.get(id) ?? [];
		flags.push(sent);
		this.groupIdSent.set(id, flags);
	}

	private checkBody(body: unknown): string | undefined {
		if (body === false) return undefined;
		if (typeof body !== "string") return "editorLayout.body must be a field slug or false";
		const field = this.fields.bySlug.get(body);
		if (!field) return this.notAField("body", body);
		if (field.type !== "portableText") {
			return `editorLayout.body "${body}" must be a Portable Text field (got "${field.type}")`;
		}
		if (field.widget) {
			return `editorLayout.body "${body}" must be a Portable Text field without a custom widget (got widget "${field.widget}")`;
		}
		return undefined;
	}

	private checkHeader(list: readonly unknown[]): string | undefined {
		const seen = new Set<string>();
		for (const [index, item] of list.entries()) {
			if (typeof item !== "string") {
				return `editorLayout.header item ${index} is not a field slug or a header part`;
			}
			const field = this.fields.bySlug.get(item);
			if (field) {
				if (item !== this.fields.title && needsPageWidth(field.type)) {
					return this.needsPageWidth("header", field);
				}
				this.place(item, "header");
			} else if (!isHeaderPart(item)) {
				return `editorLayout.header "${item}" is not a field on "${this.collection}" or a header part (fields: ${this.fields.slugList()}; parts: ${PART_LIST})`;
			}
			if (seen.has(item)) return `editorLayout.header lists "${item}" twice`;
			seen.add(item);
		}
		const taxonomyPart = list.find(
			(item): item is string => typeof item === "string" && item.startsWith(TERMS_PREFIX),
		);
		if (seen.has("terms") && taxonomyPart) {
			return `editorLayout.header lists "terms" and "${taxonomyPart}"; "terms" already includes every taxonomy`;
		}
		return undefined;
	}

	private checkItems(place: ItemPlaceKey, list: readonly unknown[]): string | undefined {
		const seen = new Set<string>();
		const checkField = (slug: string, groupId: string | null): string | undefined => {
			const field = this.fields.bySlug.get(slug);
			if (!field) {
				return isHeaderPart(slug)
					? `editorLayout.${place} cannot include "${slug}": header parts show only in the header, and the settings panel already has the entry's terms, bylines and date`
					: this.notAField(place, slug);
			}
			if (slug === this.fields.title) {
				return `editorLayout.${place} cannot include "${slug}": it is the title field and always shows in the header`;
			}
			if (place === "panel" && needsPageWidth(field.type)) return this.needsPageWidth(place, field);
			if (groupId !== null && slug === this.body) return this.bodyInGroup(place, groupId, slug);
			if (seen.has(slug)) return `editorLayout.${place} lists "${slug}" twice`;
			seen.add(slug);
			this.place(slug, place);
			return undefined;
		};

		for (const [index, item] of list.entries()) {
			if (typeof item === "string") {
				const message = checkField(item, null);
				if (message) return message;
				continue;
			}
			if (!isGroupShape(item)) {
				return `editorLayout.${place} item ${index} is not a field slug or a group like {"id":"inventory","label":"Inventory","fields":["sku","stock"]}`;
			}
			const { id, label, fields } = item;
			if (!SLUG_PATTERN.test(id)) {
				return `editorLayout.${place} group id "${id}" must use lowercase letters, digits and underscores, starting with a letter`;
			}
			if (!isGroupLabel(label)) {
				return `editorLayout.${place} group "${id}" label must be 1 to ${MAX_EDITOR_LAYOUT_GROUP_LABEL_LENGTH} characters`;
			}
			if (fields.length === 0) return `editorLayout.${place} group "${id}" has no fields`;
			for (const [fieldIndex, slug] of fields.entries()) {
				if (typeof slug !== "string") {
					return `editorLayout.${place} group "${id}" item ${fieldIndex} is not a field slug`;
				}
				const message = checkField(slug, id);
				if (message) return message;
			}
			this.claimGroupId(id, true);
		}
		return undefined;
	}

	/**
	 * Record what an unsent stored list places, skipping what the resolver
	 * would ignore. Returns a message when a changed body sits in a stored group.
	 */
	private collectStored(place: PlaceKey, list: unknown): string | undefined {
		if (!Array.isArray(list)) return undefined;
		const accepts = (slug: string) =>
			place === "header" ? this.fields.headerAccepts(slug) : this.fields.placeAccepts(place, slug);
		for (const item of list) {
			if (typeof item === "string") {
				if (accepts(item)) this.place(item, place);
				continue;
			}
			if (place === "header") continue;
			const group = readGroup(item);
			if (!group) continue;
			const { body } = this;
			if (this.bodyChanged && body !== null && accepts(body) && group.fields.includes(body)) {
				return this.bodyInGroup(place, group.id, body);
			}
			const groupFields = group.fields.filter((slug) => slug !== body && accepts(slug));
			if (groupFields.length === 0) continue;
			this.claimGroupId(group.id, false);
			for (const slug of groupFields) this.place(slug, place);
		}
		return undefined;
	}
}

function isGroupShape(
	item: unknown,
): item is { id: string; label: string; fields: readonly unknown[] } {
	if (!isRecord(item)) return false;
	if (!Object.keys(item).every((key) => GROUP_KEYS.has(key))) return false;
	return (
		typeof item.id === "string" && typeof item.label === "string" && Array.isArray(item.fields)
	);
}

/**
 * Keep a stored setting valid after a schema change. Returns the new stored
 * value, or `null` when nothing is left.
 */
export function pruneEditorLayout(
	stored: StoredEditorLayout | undefined,
	change: EditorLayoutChange,
): StoredEditorLayout | null {
	if (!stored) return null;
	const next: StoredEditorLayout = { ...stored };
	const removeFrom = (places: readonly PlaceKey[]) => {
		for (const place of places) {
			const list = next[place];
			if (Array.isArray(list)) next[place] = withoutField(list, change.slug);
		}
	};

	switch (change.kind) {
		case "fieldDeleted":
			removeFrom(PLACE_KEYS);
			if (next.body === change.slug) delete next.body;
			break;
		case "fieldTypeChanged":
			if (needsPageWidth(change.type)) removeFrom(["header", "panel"]);
			if (next.body === change.slug && change.type !== "portableText") delete next.body;
			break;
		case "titleFieldSet":
			if (TITLE_TYPES.has(change.type)) removeFrom(["page", "panel"]);
			break;
	}
	return Object.keys(next).length > 0 ? next : null;
}

/** Remove a field from a list and its groups, dropping any group it leaves empty. */
function withoutField(list: readonly unknown[], slug: string): unknown[] {
	const result: unknown[] = [];
	for (const item of list) {
		if (item === slug) continue;
		if (isRecord(item) && Array.isArray(item.fields) && item.fields.includes(slug)) {
			const fields = item.fields.filter((name) => name !== slug);
			if (fields.length > 0) result.push({ ...item, fields });
			continue;
		}
		result.push(item);
	}
	return result;
}

/**
 * The stored setting without anything the resolver would ignore, so an
 * exported seed passes validation. `undefined` when nothing usable is left.
 */
export function exportableEditorLayout(
	stored: StoredEditorLayout | undefined,
	fieldList: readonly EditorLayoutField[],
	titleField: string | undefined,
): CollectionEditorLayout | undefined {
	if (!stored) return undefined;
	const fields = new LayoutFields(fieldList, titleField);
	const result: CollectionEditorLayout = {};
	const placed = new Set<string>();
	const groupIds = new Set<string>();

	if (stored.body === false) result.body = false;
	else if (typeof stored.body === "string" && fields.isBodyCandidate(stored.body)) {
		result.body = stored.body;
	}
	const body = fields.body(result.body);

	if (Array.isArray(stored.header)) {
		const header: string[] = [];
		for (const item of stored.header) {
			if (typeof item !== "string" || header.includes(item) || placed.has(item)) continue;
			if (fields.headerAccepts(item)) {
				header.push(item);
				placed.add(item);
			} else if (isHeaderPart(item)) {
				header.push(item);
			}
		}
		result.header = header.includes("terms")
			? header.filter((item) => !item.startsWith(TERMS_PREFIX))
			: header;
	}

	const exportItems = (place: ItemPlaceKey, list: readonly unknown[]): EditorLayoutItem[] => {
		const items: EditorLayoutItem[] = [];
		const accepts = (slug: string) => fields.placeAccepts(place, slug) && !placed.has(slug);
		for (const item of list) {
			if (typeof item === "string") {
				if (!accepts(item)) continue;
				placed.add(item);
				items.push(item);
				continue;
			}
			const group = readGroup(item);
			if (!group || groupIds.has(group.id)) continue;
			const groupFields: string[] = [];
			for (const slug of group.fields) {
				if (slug === body || !accepts(slug)) continue;
				placed.add(slug);
				groupFields.push(slug);
			}
			if (groupFields.length === 0) continue;
			groupIds.add(group.id);
			items.push({ id: group.id, label: group.label, fields: groupFields });
		}
		return items;
	};

	if (Array.isArray(stored.panel)) result.panel = exportItems("panel", stored.panel);
	if (Array.isArray(stored.page)) result.page = exportItems("page", stored.page);

	if (Object.keys(result).length === 0) return undefined;
	return {
		...(result.header ? { header: result.header } : {}),
		...(result.page ? { page: result.page } : {}),
		...(result.panel ? { panel: result.panel } : {}),
		...(result.body !== undefined ? { body: result.body } : {}),
	};
}
