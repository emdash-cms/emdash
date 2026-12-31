/**
 * The content editor's render model: pure functions from a collection's resolved editor layout
 * to what the header, the page and the settings panel draw. The server resolves the layout;
 * nothing here re-decides where a field goes.
 */

import type { EditorLayoutItem, ResolvedEditorLayout } from "./api/schema.js";

export type HeaderMetaPart = "bylines" | "publishedAt" | "readingTime";

export type PropertyRow =
	| { readonly kind: "field"; readonly field: string }
	| { readonly kind: "terms"; readonly taxonomy: string };

export type HeaderBlock =
	| { readonly kind: "title"; readonly field: string }
	| { readonly kind: "lead"; readonly field: string }
	| { readonly kind: "image"; readonly field: string }
	| { readonly kind: "properties"; readonly rows: readonly PropertyRow[] }
	/** A line of chips. A null taxonomy shows every taxonomy the collection has. */
	| { readonly kind: "terms"; readonly taxonomy: string | null }
	| { readonly kind: "meta"; readonly parts: readonly HeaderMetaPart[] };

export type PlaceItem =
	| { readonly kind: "field"; readonly field: string }
	| {
			readonly kind: "group";
			readonly id: string;
			readonly label: string;
			readonly fields: readonly string[];
	  };

export type LayoutSectionId = "details" | `group:${string}`;

export interface PanelSection {
	readonly id: LayoutSectionId;
	/** The group's stored label, or null for Details, whose heading the editor translates. */
	readonly label: string | null;
	readonly fields: readonly string[];
}

export interface LayoutFieldInfo {
	readonly kind: string;
}

const META_PARTS: readonly HeaderMetaPart[] = ["bylines", "publishedAt", "readingTime"];

function metaPart(item: string): HeaderMetaPart | undefined {
	return META_PARTS.find((part) => part === item);
}

const TERMS_PREFIX = "terms:";

export function isLayoutSectionId(id: string): id is LayoutSectionId {
	return id === "details" || id.startsWith("group:");
}

function termsTaxonomy(item: string): string | null | undefined {
	if (item === "terms") return null;
	if (item.startsWith(TERMS_PREFIX)) return item.slice(TERMS_PREFIX.length);
	return undefined;
}

/** Which of a collection's `taxonomies` the header shows terms from. */
export function headerTaxonomies(
	layout: ResolvedEditorLayout,
	taxonomies: readonly string[],
): string[] {
	const parts = new Set(layout.header.map(termsTaxonomy));
	return taxonomies.filter((name) => parts.has(null) || parts.has(name));
}

export function isHeaderPart(item: string): boolean {
	return metaPart(item) !== undefined || termsTaxonomy(item) !== undefined;
}

function isGroup(item: EditorLayoutItem): item is Exclude<EditorLayoutItem, string> {
	return typeof item === "object" && item !== null;
}

/** The layout for a collection whose manifest carries none: every field on the page, as a form. */
export function formEditorLayout(fieldSlugs: readonly string[]): ResolvedEditorLayout {
	return {
		title: null,
		body: null,
		header: [],
		page: [...fieldSlugs],
		panel: [],
		source: { header: "default", page: "default", panel: "default", body: "default" },
	};
}

/**
 * `layout` with every field it doesn't place appended to the page, in field order, so a field the
 * layout doesn't know yet, such as one added since the layout was read, still shows.
 */
export function completeEditorLayout(
	layout: ResolvedEditorLayout,
	fieldSlugs: readonly string[],
): ResolvedEditorLayout {
	const placed = new Set([
		...headerFields(layout),
		...flatten(layout.page),
		...flatten(layout.panel),
	]);
	const missing = fieldSlugs.filter((slug) => !placed.has(slug));
	return missing.length > 0 ? { ...layout, page: [...layout.page, ...missing] } : layout;
}

type HeaderEntry =
	| { kind: "title" | "lead" | "image" | "property"; field: string }
	| { kind: "terms"; taxonomy: string | null }
	| { kind: "meta"; part: HeaderMetaPart };

/**
 * The header's items in order, with neighbours combined: a run of property rows and terms parts
 * that holds a property row becomes one block, where `terms` gives each taxonomy its own row, and
 * consecutive bylines, date and reading time share one line.
 */
export function buildHeaderBlocks(
	layout: ResolvedEditorLayout,
	fields: Readonly<Record<string, LayoutFieldInfo>>,
	taxonomies: readonly string[],
	rendersWidget: (field: string) => boolean = () => false,
): HeaderBlock[] {
	const entries: HeaderEntry[] = [];
	for (const item of layout.header) {
		const taxonomy = termsTaxonomy(item);
		if (taxonomy !== undefined) {
			entries.push({ kind: "terms", taxonomy });
			continue;
		}
		const part = metaPart(item);
		if (part) {
			entries.push({ kind: "meta", part });
			continue;
		}
		const field = fields[item];
		if (!field) continue;
		if (rendersWidget(item)) entries.push({ kind: "property", field: item });
		else if (item === layout.title) entries.push({ kind: "title", field: item });
		else if (field.kind === "richText") entries.push({ kind: "lead", field: item });
		else if (field.kind === "image") entries.push({ kind: "image", field: item });
		else entries.push({ kind: "property", field: item });
	}

	const blocks: HeaderBlock[] = [];
	let index = 0;
	while (index < entries.length) {
		const entry = entries[index]!;
		if (entry.kind === "property" || entry.kind === "terms") {
			let end = index;
			while (end < entries.length && ["property", "terms"].includes(entries[end]!.kind)) end++;
			const run = entries.slice(index, end);
			if (run.some((member) => member.kind === "property")) {
				const rows: PropertyRow[] = run.flatMap((member): PropertyRow[] => {
					if (member.kind === "property") return [{ kind: "field", field: member.field }];
					if (member.kind !== "terms") return [];
					return member.taxonomy === null
						? taxonomies.map((name) => ({ kind: "terms", taxonomy: name }))
						: [{ kind: "terms", taxonomy: member.taxonomy }];
				});
				blocks.push({ kind: "properties", rows });
			} else {
				for (const member of run) {
					if (member.kind === "terms") blocks.push({ kind: "terms", taxonomy: member.taxonomy });
				}
			}
			index = end;
			continue;
		}
		if (entry.kind === "meta") {
			const parts: HeaderMetaPart[] = [];
			for (let next = entries[index]; next?.kind === "meta"; next = entries[++index]) {
				parts.push(next.part);
			}
			blocks.push({ kind: "meta", parts });
			continue;
		}
		blocks.push({ kind: entry.kind, field: entry.field });
		index++;
	}
	return blocks;
}

/** The space between neighbouring header blocks, in px. */
export type HeaderGap = 8 | 12 | 16 | 24;

/**
 * The space between two neighbouring header blocks. Property rows and images are blocks of their
 * own, so they stand clear of whatever is beside them; lines of text sit closer the more they
 * belong together.
 */
export function headerGap(above: HeaderBlock["kind"], below: HeaderBlock["kind"]): HeaderGap {
	const either = (kind: HeaderBlock["kind"]) => above === kind || below === kind;
	if (either("properties") || either("image")) return 24;
	if (above === "title" && below === "lead") return 8;
	if (either("title")) return 12;
	return either("lead") ? 16 : 12;
}

/**
 * The index of the block the header's hairline goes before, or the number of blocks for one at
 * its end: after its text, and before the images that close it. Null for a header that is only a
 * title and lead text, which needs nothing between it and the page.
 */
export function headerRuleIndex(kinds: readonly HeaderBlock["kind"][]): number | null {
	if (kinds.every((kind) => kind === "title" || kind === "lead")) return null;
	const lastText = kinds.findLastIndex((kind) => kind !== "image");
	return lastText === -1 ? null : lastText + 1;
}

export function buildPlaceItems(items: readonly EditorLayoutItem[]): PlaceItem[] {
	return items.map((item) =>
		isGroup(item)
			? { kind: "group", id: item.id, label: item.label, fields: item.fields }
			: { kind: "field", field: item },
	);
}

/**
 * The settings panel's layout sections: ungrouped fields together under Details, in their order
 * in `panel`, then a section per group.
 */
export function panelSections(layout: ResolvedEditorLayout): PanelSection[] {
	const details: string[] = [];
	const groups: PanelSection[] = [];
	for (const item of layout.panel) {
		if (isGroup(item)) {
			if (item.fields.length > 0) {
				groups.push({ id: `group:${item.id}`, label: item.label, fields: item.fields });
			}
		} else {
			details.push(item);
		}
	}
	return details.length > 0 ? [{ id: "details", label: null, fields: details }, ...groups] : groups;
}

/** The header's fields, without its parts. */
export function headerFields(layout: ResolvedEditorLayout): string[] {
	return layout.header.filter((item) => !isHeaderPart(item));
}

function flatten(items: readonly EditorLayoutItem[]): string[] {
	return items.flatMap((item) => (isGroup(item) ? item.fields : [item]));
}

/**
 * Every field in the order the editor shows it: the header, the page, then the settings panel's
 * layout sections in `sectionOrder`, the user's order of them.
 */
export function editorFieldOrder(
	layout: ResolvedEditorLayout,
	sectionOrder: readonly string[],
): string[] {
	const sections = panelSections(layout);
	const ordered = [
		...sectionOrder.flatMap((id) => sections.filter((section) => section.id === id)),
		...sections.filter((section) => !sectionOrder.includes(section.id)),
	];
	return [
		...headerFields(layout),
		...flatten(layout.page),
		...ordered.flatMap((section) => section.fields),
	];
}

export type FieldPlace =
	| { readonly place: "header" }
	| { readonly place: "page" }
	| { readonly place: "panel"; readonly section: LayoutSectionId };

export function findFieldPlace(layout: ResolvedEditorLayout, field: string): FieldPlace | null {
	if (headerFields(layout).includes(field)) return { place: "header" };
	if (flatten(layout.page).includes(field)) return { place: "page" };
	const section = panelSections(layout).find((candidate) => candidate.fields.includes(field));
	return section ? { place: "panel", section: section.id } : null;
}

/** The settings panel controls a `?field=` link or a header link can name, by their section. */
const SETTINGS_ALIAS_SECTIONS = {
	publishedAt: "publish",
	bylines: "bylines",
	slug: "url-language",
	seo: "seo",
	taxonomies: "taxonomies",
} as const;

export type SettingsAlias = keyof typeof SETTINGS_ALIAS_SECTIONS;

export function isSettingsAlias(target: string): target is SettingsAlias {
	return Object.hasOwn(SETTINGS_ALIAS_SECTIONS, target);
}

export type RevealTarget =
	| {
			readonly kind: "field";
			/** The field slug, or a path into it such as `items.0.label`. */
			readonly path: string;
			readonly field: string;
			readonly place: FieldPlace;
	  }
	| {
			readonly kind: "setting";
			readonly alias: SettingsAlias;
			readonly section: (typeof SETTINGS_ALIAS_SECTIONS)[SettingsAlias];
	  };

/**
 * What a field slug, a path into a field, or a settings alias names. A field whose slug matches
 * an alias takes precedence over it.
 */
export function resolveRevealTarget(
	target: string,
	layout: ResolvedEditorLayout,
	fields: Readonly<Record<string, unknown>>,
): RevealTarget | null {
	const field = target.split(".")[0] ?? target;
	if (Object.hasOwn(fields, field)) {
		return {
			kind: "field",
			path: target,
			field,
			place: findFieldPlace(layout, field) ?? { place: "page" },
		};
	}
	if (isSettingsAlias(target)) {
		return { kind: "setting", alias: target, section: SETTINGS_ALIAS_SECTIONS[target] };
	}
	return null;
}

/** The settings panel section a reveal shows, if any. */
export function revealSection(target: RevealTarget): string | null {
	if (target.kind === "setting") return target.section;
	return target.place.place === "panel" ? target.place.section : null;
}

/** `fields` in `order`, then any field `order` leaves out, keeping their order. */
export function orderedFields<T>(
	fields: Readonly<Record<string, T>>,
	order: readonly string[],
): Record<string, T> {
	const result: Record<string, T> = {};
	for (const slug of order) {
		if (Object.hasOwn(fields, slug)) result[slug] = fields[slug]!;
	}
	for (const [slug, field] of Object.entries(fields)) {
		if (!Object.hasOwn(result, slug)) result[slug] = field;
	}
	return result;
}

/** The image fields the header shows at the column's width. */
export function headerImageFields(
	layout: ResolvedEditorLayout,
	fields: Readonly<Record<string, LayoutFieldInfo>>,
): string[] {
	return headerFields(layout).filter(
		(slug) => slug !== layout.title && fields[slug]?.kind === "image",
	);
}
