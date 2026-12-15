/**
 * The visual builder canvas: edit the header, the footer or a builder page,
 * switch between desktop, tablet and mobile, and save a draft, preview or
 * publish.
 *
 * Text is edited on the canvas itself. A section or block is styled with
 * structured controls, never a CSS field. Both the canvas and the preview take
 * their style from the mappers the public renderer uses.
 */

import { Button, Input, Select, Switch } from "@cloudflare/kumo";
import {
	parseLayout,
	type Block,
	type LayoutDocument,
	type MediaRef,
	type Section,
	type Style,
	type StylePartial,
} from "@emdash-cms/visual-builder/document";
import { renderLayout, type Chrome } from "@emdash-cms/visual-builder/render";
import { GENERIC_FONT_IDS, resolveDevice } from "@emdash-cms/visual-builder/style";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { DialogError, getMutationError } from "../components/DialogError.js";
import { MediaPickerModal } from "../components/MediaPickerModal.js";
import type { MediaItem } from "../lib/api/media.js";
import {
	FONT_LIST_KEY,
	fetchFontList,
	fetchLayoutDraft,
	fetchLayoutHistory,
	publishLayout,
	restoreLayoutRevision,
	saveLayoutDraft,
	type LayoutDraft,
	type LayoutTarget,
} from "../lib/api/visual-builder.js";
import { localMediaFileUrl } from "../lib/media-utils.js";
import { cn } from "../lib/utils.js";
import {
	addBlock,
	blockClass,
	canvasCss,
	COLUMN_SPLITS,
	currentSplit,
	DEVICE_WIDTH,
	DEVICES,
	MAX_COLUMNS,
	mediaResolver,
	moveBlock,
	moveSection,
	newBlock,
	newImageBlock,
	newSection,
	previewDocument,
	removeBlock,
	removeSection,
	sectionClass,
	setColumnCount,
	setSplit,
	toColorInputValue,
	updateBlock,
	updateDeviceStyle,
	updateSection,
	withBackground,
	withBorder,
	withSide,
	withValue,
	type Device,
	type SelectionPath,
	type TextBlockType,
} from "./model.js";

/** Offered while the site's font list loads, and when it cannot be read. */
const FALLBACK_FONTS: readonly string[] = GENERIC_FONT_IDS;

const EMPTY_DOCUMENT: LayoutDocument = { sections: [] };

const ALIGNMENTS = ["start", "center", "end"] as const;

const DEVICE_LABELS: Readonly<Record<Device, MessageDescriptor>> = {
	desktop: msg`Desktop`,
	tablet: msg`Tablet`,
	mobile: msg`Mobile`,
};

const CHROME_BY_TARGET: Readonly<Record<LayoutTarget["kind"], Chrome>> = {
	header: "header",
	footer: "footer",
	page: "main",
};

const TARGET_TITLES: Readonly<Record<LayoutTarget["kind"], MessageDescriptor>> = {
	header: msg`Header`,
	footer: msg`Footer`,
	page: msg`Page`,
};

const SIDES = [
	{ side: "top", margin: msg`Margin top`, padding: msg`Padding top` },
	{ side: "right", margin: msg`Margin right`, padding: msg`Padding right` },
	{ side: "bottom", margin: msg`Margin bottom`, padding: msg`Padding bottom` },
	{ side: "left", margin: msg`Margin left`, padding: msg`Padding left` },
] as const;

const BLOCK_BUTTONS: ReadonlyArray<{ type: TextBlockType; label: MessageDescriptor }> = [
	{ type: "heading", label: msg`Add heading` },
	{ type: "text", label: msg`Add text` },
	{ type: "button", label: msg`Add button` },
	{ type: "spacer", label: msg`Add spacer` },
];

const BLOCK_NAMES: Readonly<Record<Block["type"], MessageDescriptor>> = {
	heading: msg`Heading`,
	text: msg`Text`,
	image: msg`Image`,
	button: msg`Button`,
	spacer: msg`Spacer`,
};

/**
 * What the browser gives a heading or a paragraph on a public page, for the
 * canvas elements that stand in for them. It comes first, so a style set on the
 * block overrides it the way it overrides the browser's.
 */
const HEADING_CSS =
	".vbc-heading-1{font-size:2em;font-weight:700;margin:.67em 0}" +
	".vbc-heading-2{font-size:1.5em;font-weight:700;margin:.83em 0}" +
	".vbc-heading-3{font-size:1.17em;font-weight:700;margin:1em 0}" +
	".vbc-heading-4{font-size:1em;font-weight:700;margin:1.33em 0}" +
	".vbc-text{margin:1em 0}";

/** What the image picker is choosing an image for. */
type PickerPurpose =
	| { kind: "new-image"; section: number; column: number }
	| { kind: "block-image"; section: number; column: number; block: number }
	| { kind: "background"; path: SelectionPath };

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function parseNumber(raw: string, min: number, max: number): number | undefined {
	if (raw.trim() === "") return undefined;
	const n = Number(raw);
	if (!Number.isFinite(n)) return undefined;
	return Math.min(max, Math.max(min, n));
}

/** `value` when it is one of `allowed`, so a select's string becomes the document's literal type. */
function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
	return allowed.find((candidate) => candidate === value);
}

function NumberField({
	label,
	value,
	placeholder,
	min,
	max,
	step = 1,
	onChange,
}: {
	label: string;
	value: number | undefined;
	placeholder?: number;
	min: number;
	max: number;
	step?: number;
	onChange: (value: number | undefined) => void;
}) {
	const external = value === undefined ? "" : String(value);
	const [draft, setDraft] = React.useState(external);
	React.useEffect(() => {
		setDraft((previous) => (parseNumber(previous, min, max) === value ? previous : external));
	}, [value, external, min, max]);
	return (
		<Input
			type="number"
			label={label}
			value={draft}
			placeholder={placeholder === undefined ? undefined : String(placeholder)}
			min={min}
			max={max}
			step={step}
			onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
				setDraft(e.target.value);
				onChange(parseNumber(e.target.value, min, max));
			}}
			onBlur={() => setDraft(external)}
		/>
	);
}

const UNSET = "";

function ChoiceField({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: string | undefined;
	options: Readonly<Record<string, string>>;
	onChange: (value: string | undefined) => void;
}) {
	const { t } = useLingui();
	return (
		<Select
			label={label}
			className="w-full"
			value={value ?? UNSET}
			onValueChange={(next) => onChange(next === null || next === UNSET ? undefined : next)}
			items={{ [UNSET]: t`Default`, ...options }}
		/>
	);
}

function ColorField({
	label,
	value,
	fallback,
	onChange,
}: {
	label: string;
	value: string | undefined;
	fallback: string;
	onChange: (value: string | undefined) => void;
}) {
	const { t } = useLingui();
	return (
		<div className="grid gap-1">
			<span className="text-sm font-medium">{label}</span>
			{value === undefined ? (
				<Button variant="secondary" size="sm" aria-label={t`Set ${label}`} onClick={() => onChange(fallback)}>
					{t`Set`}
				</Button>
			) : (
				<div className="flex items-center gap-2">
					<input
						type="color"
						aria-label={label}
						className="h-8 w-12 cursor-pointer rounded border border-kumo-line bg-transparent"
						value={toColorInputValue(value)}
						onChange={(e) => onChange(e.target.value)}
					/>
					<Button variant="ghost" size="sm" aria-label={t`Clear ${label}`} onClick={() => onChange(undefined)}>
						{t`Clear`}
					</Button>
				</div>
			)}
		</div>
	);
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<fieldset className="grid min-w-0 gap-3 border-0 p-0">
			<legend className="mb-1 text-sm font-semibold">{title}</legend>
			{children}
		</fieldset>
	);
}

// ---------------------------------------------------------------------------
// Style panel
// ---------------------------------------------------------------------------

function StylePanel({
	style,
	device,
	fonts,
	section,
	onStyle,
	onSection,
	onPickBackground,
}: {
	style: Style;
	device: Device;
	fonts: readonly string[];
	/** Set when a section is selected: its columns are part of its layout. */
	section?: Section;
	onStyle: (style: Style) => void;
	onSection: (section: Section) => void;
	onPickBackground: () => void;
}) {
	const { t, i18n } = useLingui();
	const own = (device === "desktop" ? style.base : style[device]) ?? {};
	const inherited = resolveDevice(style, device);
	const edit = (update: (values: StylePartial) => StylePartial) =>
		onStyle(updateDeviceStyle(style, device, update));

	// A font an earlier edit chose stays selectable after an Admin removes it from the list.
	const listed = own.fontFamily && !fonts.includes(own.fontFamily) ? [...fonts, own.fontFamily] : fonts;
	const fontOptions = Object.fromEntries(listed.map((id) => [id, id]));
	const weightOptions = Object.fromEntries(
		[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => [String(w), String(w)]),
	);
	const splitOptions = (count: number) =>
		Object.fromEntries(COLUMN_SPLITS[count]?.map((s) => [s.join("-"), s.join(" / ")]) ?? []);

	return (
		<div className="grid gap-5">
			<Group title={t`Layout`}>
				{section && (
					<>
						{device === "desktop" && (
							<ChoiceField
								label={t`Columns`}
								value={String(section.columns.length)}
								options={Object.fromEntries(
									Array.from({ length: MAX_COLUMNS }, (_, i) => [String(i + 1), String(i + 1)]),
								)}
								onChange={(count) => count && onSection(setColumnCount(section, Number(count)))}
							/>
						)}
						<ChoiceField
							label={t`Column widths`}
							value={currentSplit(section, device)}
							options={splitOptions(section.columns.length)}
							onChange={(key) => onSection(setSplit(section, device, key))}
						/>
					</>
				)}
				<ChoiceField
					label={t`Content width`}
					value={own.contentWidth}
					options={{ full: t`Full`, boxed: t`Boxed` }}
					onChange={(v) => edit((p) => withValue(p, "contentWidth", oneOf(v, ["full", "boxed"])))}
				/>
				<NumberField
					label={t`Gap`}
					value={own.gap}
					placeholder={inherited.gap}
					min={0}
					max={400}
					onChange={(v) => edit((p) => withValue(p, "gap", v))}
				/>
				<ChoiceField
					label={t`Horizontal alignment`}
					value={own.alignX}
					options={{ start: t`Start`, center: t`Center`, end: t`End` }}
					onChange={(v) => edit((p) => withValue(p, "alignX", oneOf(v, ALIGNMENTS)))}
				/>
				<ChoiceField
					label={t`Vertical alignment`}
					value={own.alignY}
					options={{ start: t`Start`, center: t`Center`, end: t`End` }}
					onChange={(v) => edit((p) => withValue(p, "alignY", oneOf(v, ALIGNMENTS)))}
				/>
				<NumberField
					label={t`Minimum height`}
					value={own.minHeight}
					placeholder={inherited.minHeight}
					min={0}
					max={2000}
					onChange={(v) => edit((p) => withValue(p, "minHeight", v))}
				/>
				<Switch
					label={t`Hide on this device`}
					checked={(inherited.visibility ?? "visible") === "hidden"}
					onCheckedChange={(hidden) => edit((p) => withValue(p, "visibility", hidden ? "hidden" : "visible"))}
				/>
			</Group>

			<Group title={t`Spacing`}>
				<div className="grid grid-cols-2 gap-3">
					{SIDES.map(({ side, margin }) => (
						<NumberField
							key={`margin-${side}`}
							label={i18n._(margin)}
							value={own.margin?.[side]}
							placeholder={inherited.margin?.[side]}
							min={-400}
							max={400}
							onChange={(v) => edit((p) => withSide(p, "margin", side, v))}
						/>
					))}
					{SIDES.map(({ side, padding }) => (
						<NumberField
							key={`padding-${side}`}
							label={i18n._(padding)}
							value={own.padding?.[side]}
							placeholder={inherited.padding?.[side]}
							min={0}
							max={400}
							onChange={(v) => edit((p) => withSide(p, "padding", side, v))}
						/>
					))}
				</div>
			</Group>

			<Group title={t`Typography`}>
				<ChoiceField
					label={t`Font`}
					value={own.fontFamily}
					options={fontOptions}
					onChange={(v) => edit((p) => withValue(p, "fontFamily", v))}
				/>
				<NumberField
					label={t`Font size`}
					value={own.fontSize}
					placeholder={inherited.fontSize}
					min={8}
					max={200}
					onChange={(v) => edit((p) => withValue(p, "fontSize", v))}
				/>
				<ChoiceField
					label={t`Font weight`}
					value={own.fontWeight === undefined ? undefined : String(own.fontWeight)}
					options={weightOptions}
					onChange={(v) => edit((p) => withValue(p, "fontWeight", v === undefined ? v : Number(v)))}
				/>
				<NumberField
					label={t`Line height`}
					value={own.lineHeight}
					placeholder={inherited.lineHeight}
					min={0.5}
					max={4}
					step={0.1}
					onChange={(v) => edit((p) => withValue(p, "lineHeight", v))}
				/>
				<ColorField
					label={t`Text color`}
					value={own.color}
					fallback="#000000"
					onChange={(v) => edit((p) => withValue(p, "color", v))}
				/>
			</Group>

			<Group title={t`Background`}>
				<ColorField
					label={t`Background color`}
					value={own.background?.color}
					fallback="#ffffff"
					onChange={(v) => edit((p) => withBackground(p, "color", v))}
				/>
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="secondary" size="sm" onClick={onPickBackground}>
						{own.background?.image ? t`Change background image` : t`Choose background image`}
					</Button>
					{own.background?.image && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => edit((p) => withBackground(p, "image", undefined))}
						>
							{t`Remove background image`}
						</Button>
					)}
				</div>
			</Group>

			<Group title={t`Border`}>
				<NumberField
					label={t`Border width`}
					value={own.border?.width}
					placeholder={inherited.border?.width}
					min={0}
					max={50}
					onChange={(v) => edit((p) => withBorder(p, "width", v))}
				/>
				<NumberField
					label={t`Border radius`}
					value={own.border?.radius}
					placeholder={inherited.border?.radius}
					min={0}
					max={500}
					onChange={(v) => edit((p) => withBorder(p, "radius", v))}
				/>
				<ColorField
					label={t`Border color`}
					value={own.border?.color}
					fallback="#000000"
					onChange={(v) => edit((p) => withBorder(p, "color", v))}
				/>
			</Group>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Block content controls (not style)
// ---------------------------------------------------------------------------

function BlockContentPanel({
	block,
	onBlock,
	onPickImage,
}: {
	block: Block;
	onBlock: (block: Block) => void;
	onPickImage: () => void;
}) {
	const { t } = useLingui();
	switch (block.type) {
		case "heading":
			return (
				<ChoiceField
					label={t`Heading level`}
					value={String(block.level)}
					options={{ "1": t`Heading 1`, "2": t`Heading 2`, "3": t`Heading 3`, "4": t`Heading 4` }}
					onChange={(v) => {
						const level = Number(v);
						if (level === 1 || level === 2 || level === 3 || level === 4) {
							onBlock({ ...block, level });
						}
					}}
				/>
			);
		case "button":
			return (
				<div className="grid gap-3">
					<Input
						label={t`Button link`}
						dir="ltr"
						value={block.url}
						onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
							onBlock({ ...block, url: e.target.value })
						}
					/>
					<Switch
						label={t`Open in a new tab`}
						checked={block.newTab}
						onCheckedChange={(newTab) => onBlock({ ...block, newTab })}
					/>
				</div>
			);
		case "image":
			return (
				<div className="grid gap-3">
					<Button variant="secondary" size="sm" onClick={onPickImage}>
						{t`Replace image`}
					</Button>
					<Input
						label={t`Image description`}
						value={block.image.alt}
						onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
							onBlock({ ...block, image: { ...block.image, alt: e.target.value } })
						}
					/>
				</div>
			);
		default:
			return null;
	}
}

// ---------------------------------------------------------------------------
// Canvas blocks
// ---------------------------------------------------------------------------

const INLINE_INPUT =
	"block w-full min-w-0 resize-none border-0 bg-transparent p-0 text-[length:inherit] font-[inherit] leading-[inherit] text-[color:inherit] outline-none placeholder:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-brand";

function CanvasBlock({
	block,
	className,
	selected,
	onSelect,
	onBlock,
}: {
	block: Block;
	className: string;
	selected: boolean;
	onSelect: () => void;
	onBlock: (block: Block) => void;
}) {
	const { t, i18n } = useLingui();
	const frame = cn(
		className,
		"relative cursor-pointer rounded-sm outline-offset-2",
		selected ? "outline-2 outline-kumo-brand" : "outline-1 outline-dashed outline-transparent hover:outline-kumo-line",
	);
	const heading =
		block.type === "heading" ? `vbc-heading-${block.level}` : block.type === "text" ? "vbc-text" : "";

	let content: React.ReactNode;
	switch (block.type) {
		case "heading":
			content = (
				<input
					type="text"
					aria-label={t`Heading text`}
					placeholder={t`Heading`}
					className={INLINE_INPUT}
					value={block.text}
					onChange={(e) => onBlock({ ...block, text: e.target.value })}
				/>
			);
			break;
		case "text":
			content = (
				<textarea
					aria-label={t`Text`}
					placeholder={t`Write something`}
					rows={Math.max(2, block.text.split("\n").length)}
					className={INLINE_INPUT}
					value={block.text}
					onChange={(e) => onBlock({ ...block, text: e.target.value })}
				/>
			);
			break;
		case "button":
			content = (
				<input
					type="text"
					aria-label={t`Button label`}
					placeholder={t`Button`}
					className={cn(INLINE_INPUT, "text-center")}
					value={block.label}
					onChange={(e) => onBlock({ ...block, label: e.target.value })}
				/>
			);
			break;
		case "image":
			content = <img src={block.image.src} alt={block.image.alt} className="block h-auto max-w-full" />;
			break;
		case "spacer":
			content = <span className="sr-only">{i18n._(BLOCK_NAMES.spacer)}</span>;
			break;
	}

	return (
		<div
			role="group"
			aria-label={i18n._(BLOCK_NAMES[block.type])}
			className={cn(frame, heading)}
			onClick={(event) => {
				event.stopPropagation();
				onSelect();
			}}
			onFocus={(event) => {
				event.stopPropagation();
				onSelect();
			}}
		>
			{content}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Canvas
// ---------------------------------------------------------------------------

function mediaToRef(item: MediaItem): MediaRef | null {
	// A library item without an id cannot be found again, and one without a URL
	// has nothing to show, so neither becomes an image.
	if (!item.id) return null;
	const src = item.url || (item.storageKey ? localMediaFileUrl(item.storageKey) : "");
	if (!src) return null;
	return { id: item.id, src, alt: item.alt ?? "" };
}

export interface CanvasProps {
	target: LayoutTarget;
	locale: string;
	/** The site's locales, when it has more than one. Shows the language switcher. */
	locales?: readonly string[];
	onLocaleChange?: (locale: string) => void;
}

export function Canvas({ target, locale, locales, onLocaleChange }: CanvasProps) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	// The site's font list, set by an Admin in settings. Typography offers only these.
	const fontList = useQuery({ queryKey: FONT_LIST_KEY, queryFn: fetchFontList, staleTime: 60_000 });
	const fonts = fontList.data?.fonts ?? FALLBACK_FONTS;
	const targetKey = target.kind === "page" ? `page:${target.collection}:${target.id}` : target.kind;

	const draftKey = ["visual-builder", targetKey, locale] as const;
	const historyKey = ["visual-builder-history", targetKey, locale] as const;

	const query = useQuery({
		queryKey: draftKey,
		queryFn: async (): Promise<LayoutDraft> => {
			const draft = await fetchLayoutDraft(target, locale);
			return {
				...draft,
				// Server data goes through the same validation as a save.
				document: draft.document === null ? null : parseLayout(draft.document),
			};
		},
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnWindowFocus: false,
	});

	const [edited, setEdited] = React.useState<LayoutDocument | null>(null);
	const [device, setDevice] = React.useState<Device>("desktop");
	const [historyOpen, setHistoryOpen] = React.useState(false);
	const [previewing, setPreviewing] = React.useState(false);
	const [selection, setSelection] = React.useState<SelectionPath | null>(null);
	const [picker, setPicker] = React.useState<PickerPurpose | null>(null);
	const [pickerError, setPickerError] = React.useState<string | null>(null);
	const [status, setStatus] = React.useState<string | null>(null);

	const loadFailed = query.isError && query.data === undefined;
	const doc = edited ?? query.data?.document ?? EMPTY_DOCUMENT;
	const currentRev = query.data?.rev;
	const dirty = edited !== null;

	const change = (next: LayoutDocument) => {
		setEdited(next);
		setStatus(null);
	};

	/**
	 * Record a write the server accepted: the cache holds what was sent and the
	 * revision it returned, so the screen never falls back to the document the
	 * page loaded with and the next write carries the new revision. The edits are
	 * cleared only when they are still what was sent; anything typed while the
	 * request was in flight stays.
	 */
	const commit = (sent: LayoutDocument | null, nextRev: string | undefined) => {
		queryClient.setQueryData<LayoutDraft>(draftKey, (previous) => {
			const nextRevision = nextRev ?? previous?.rev;
			return {
				document: sent ?? previous?.document ?? null,
				...(nextRevision === undefined ? {} : { rev: nextRevision }),
			};
		});
		if (sent) setEdited((current) => (current === sent ? null : current));
		void queryClient.invalidateQueries({ queryKey: historyKey });
	};

	const save = useMutation({
		mutationFn: (sent: LayoutDocument) => saveLayoutDraft(target, locale, sent, currentRev),
		onSuccess: (result, sent) => {
			commit(sent, result.rev);
			setStatus(t`Draft saved`);
		},
	});

	const publish = useMutation({
		mutationFn: async (sent: LayoutDocument) => {
			// Publishing sends what is on the canvas, so unsaved edits become the draft first.
			let nextRev = currentRev;
			if (dirty) {
				const saved = await saveLayoutDraft(target, locale, sent, currentRev);
				nextRev = saved.rev ?? nextRev;
				// The draft is saved even if the publish below fails, and a page's next
				// write has to carry the revision this save returned.
				commit(sent, saved.rev);
			}
			const published = await publishLayout(target, locale, nextRev);
			return published.rev ?? nextRev;
		},
		onSuccess: (nextRev) => {
			commit(null, nextRev);
			setStatus(t`Published`);
		},
	});

	const restore = useMutation({
		mutationFn: (revisionId: string) => restoreLayoutRevision(target, locale, revisionId),
		onSuccess: () => {
			setEdited(null);
			setSelection(null);
			setStatus(t`Revision restored as the draft`);
			void queryClient.invalidateQueries({ queryKey: draftKey, exact: true });
			void queryClient.invalidateQueries({ queryKey: historyKey });
		},
	});

	const history = useQuery({
		queryKey: historyKey,
		queryFn: () => fetchLayoutHistory(target, locale),
		enabled: historyOpen && !loadFailed,
	});

	const busy = save.isPending || publish.isPending || restore.isPending;
	const error =
		getMutationError(save.error ?? publish.error ?? restore.error) ?? getMutationError(query.error);

	const movable = !selection
		? null
		: selection.column !== undefined && selection.block !== undefined
			? {
					index: selection.block,
					count: doc.sections[selection.section]?.columns[selection.column]?.blocks.length ?? 0,
				}
			: { index: selection.section, count: doc.sections.length };

	/** Move the selection's section or block, and keep the selection on it. */
	const move = (delta: -1 | 1) => {
		if (!selection || !movable) return;
		const to = movable.index + delta;
		if (to < 0 || to >= movable.count) return;
		if (selection.column !== undefined && selection.block !== undefined) {
			change(moveBlock(doc, { ...selection, column: selection.column, block: selection.block }, delta));
			setSelection({ ...selection, block: to });
		} else {
			change(moveSection(doc, selection.section, delta));
			setSelection({ section: to });
		}
	};

	const selectedSection = selection ? doc.sections[selection.section] : undefined;
	const selectedBlock =
		selection?.column !== undefined && selection.block !== undefined
			? selectedSection?.columns[selection.column]?.blocks[selection.block]
			: undefined;
	const selectedStyle = selectedBlock?.style ?? selectedSection?.style;

	const setSelectedStyle = (style: Style) => {
		if (!selection) return;
		if (selection.column !== undefined && selection.block !== undefined) {
			change(
				updateBlock(doc, { ...selection, column: selection.column, block: selection.block }, (b) => ({
					...b,
					style,
				})),
			);
		} else {
			change(updateSection(doc, selection.section, (s) => ({ ...s, style })));
		}
	};

	const handlePick = (item: MediaItem) => {
		const purpose = picker;
		setPicker(null);
		if (!purpose) return;
		const ref = mediaToRef(item);
		if (!ref) {
			setPickerError(t`This file has no media ID or address, so it cannot be used as an image.`);
			return;
		}
		setPickerError(null);
		switch (purpose.kind) {
			case "new-image":
				change(addBlock(doc, purpose, newImageBlock(ref)));
				break;
			case "block-image":
				change(
					updateBlock(doc, purpose, (b) => (b.type === "image" ? { ...b, image: ref } : b)),
				);
				break;
			case "background": {
				const { path } = purpose;
				const apply = (style: Style) =>
					updateDeviceStyle(style, device, (p) => withBackground(p, "image", ref));
				if (path.column !== undefined && path.block !== undefined) {
					change(
						updateBlock(doc, { ...path, column: path.column, block: path.block }, (b) => ({
							...b,
							style: apply(b.style),
						})),
					);
				} else {
					change(updateSection(doc, path.section, (s) => ({ ...s, style: apply(s.style) })));
				}
				break;
			}
		}
	};

	const width = DEVICE_WIDTH[device];
	const chrome = CHROME_BY_TARGET[target.kind];
	const title = i18n._(TARGET_TITLES[target.kind]);

	if (query.isLoading) {
		return <p role="status">{t`Loading`}</p>;
	}

	// Without the stored document the canvas would show an empty one that a save
	// then writes over it, so nothing is editable until the load succeeds.
	if (loadFailed) {
		return (
			<div className="grid gap-4">
				<header className="flex flex-wrap items-center justify-between gap-3 border-b border-kumo-line pb-4">
					<h1 className="text-2xl font-semibold leading-tight">{title}</h1>
					<div className="flex flex-wrap items-center gap-3">
						<Button variant="secondary" disabled>
							{t`Save draft`}
						</Button>
						<Button variant="primary" disabled>
							{t`Publish`}
						</Button>
					</div>
				</header>
				<DialogError message={error} />
				<div>
					<Button variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>
						{t`Retry`}
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="grid gap-4">
			<header className="flex flex-wrap items-center justify-between gap-3 border-b border-kumo-line pb-4">
				<h1 className="text-2xl font-semibold leading-tight">{title}</h1>
				<div className="flex flex-wrap items-center gap-3">
					{locales && locales.length > 1 && (
						<Select
							label={t`Language`}
							className="min-w-28"
							value={locale}
							// A switch reloads the canvas, so edits not saved yet would be lost.
							disabled={dirty || busy}
							onValueChange={(next) => {
								if (next && next !== locale) onLocaleChange?.(next);
							}}
							items={Object.fromEntries(locales.map((code) => [code, code]))}
						/>
					)}
					<div role="group" aria-label={t`Device`} className="flex gap-1">
						{DEVICES.map((d) => (
							<Button
								key={d}
								size="sm"
								variant={device === d ? "primary" : "secondary"}
								aria-pressed={device === d}
								onClick={() => setDevice(d)}
							>
								{i18n._(DEVICE_LABELS[d])}
							</Button>
						))}
					</div>
					<Button
						variant={previewing ? "primary" : "secondary"}
						aria-pressed={previewing}
						onClick={() => setPreviewing((p) => !p)}
					>
						{t`Preview`}
					</Button>
					<Button
						variant={historyOpen ? "primary" : "secondary"}
						aria-pressed={historyOpen}
						onClick={() => setHistoryOpen((open) => !open)}
					>
						{t`History`}
					</Button>
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => {
							publish.reset();
							restore.reset();
							save.mutate(doc);
						}}
					>
						{save.isPending ? t`Saving...` : t`Save draft`}
					</Button>
					<Button
						variant="primary"
						disabled={busy}
						onClick={() => {
							save.reset();
							restore.reset();
							publish.mutate(doc);
						}}
					>
						{publish.isPending ? t`Publishing...` : t`Publish`}
					</Button>
				</div>
			</header>

			<DialogError message={error ?? pickerError} />
			{status && (
				<p role="status" className="text-sm text-kumo-subtle">
					{status}
				</p>
			)}

			{historyOpen && (
				<section aria-label={t`History`} className="grid gap-2 rounded-md border border-kumo-line p-4">
					<h2 className="text-base font-semibold">{t`History`}</h2>
					{dirty && (
						<p className="text-sm text-kumo-subtle">{t`Save your changes before restoring a revision.`}</p>
					)}
					{history.isPending && <p role="status">{t`Loading`}</p>}
					{history.isError && <DialogError message={getMutationError(history.error)} />}
					{history.data?.length === 0 && (
						<p className="text-sm text-kumo-subtle">{t`No revisions yet.`}</p>
					)}
					<ul className="grid gap-1">
						{history.data?.map((revision) => (
							<li key={revision.id} className="flex items-center justify-between gap-3">
								<span className="text-sm">
									{new Date(revision.createdAt).toLocaleString(i18n.locale)}
									{" - "}
									{revision.author ?? t`Unknown author`}
								</span>
								<Button
									size="sm"
									variant="secondary"
									disabled={busy || dirty}
									onClick={() => {
										save.reset();
										publish.reset();
										restore.mutate(revision.id);
									}}
								>
									{t`Restore`}
								</Button>
							</li>
						))}
					</ul>
				</section>
			)}

			<div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
				<div className="min-w-0 overflow-x-auto rounded-md border border-kumo-line bg-kumo-recessed p-4">
					<div className="mx-auto" style={{ width: `${width}px` }}>
						{previewing ? (
							<iframe
								title={t`Preview`}
								sandbox=""
								className="block h-[32rem] w-full border-0 bg-white"
								srcDoc={previewDocument(renderLayout(doc, chrome, mediaResolver(doc)))}
							/>
						) : (
							<div className="bg-white text-black" data-device={device}>
								<style>{HEADING_CSS + canvasCss(doc, device)}</style>
								{doc.sections.length === 0 && (
									<p className="p-6 text-center text-sm text-kumo-subtle">
										{t`This ${title} is empty. Add a section to start.`}
									</p>
								)}
								{doc.sections.map((section, s) => (
									<div
										key={s}
										role="group"
										aria-label={t`Section ${s + 1}`}
										className={cn(
											"relative outline-offset-[-1px]",
											selection?.section === s && selection.column === undefined
												? "outline-2 outline-kumo-brand"
												: "outline-1 outline-dashed outline-transparent hover:outline-kumo-line",
										)}
									>
										<div className="absolute -top-px left-0 z-10">
											<Button
												size="sm"
												variant={
													selection?.section === s && selection.column === undefined
														? "primary"
														: "secondary"
												}
												onClick={() => setSelection({ section: s })}
											>
												{t`Select section ${s + 1}`}
											</Button>
										</div>
										<div className={sectionClass(s)} onClick={() => setSelection({ section: s })}>
											{section.columns.map((column, c) => (
												<div key={c} className="vb-col min-w-0">
													{column.blocks.map((block, b) => (
														<CanvasBlock
															key={b}
															block={block}
															className={blockClass(s, c, b)}
															selected={
																selection?.section === s &&
																selection.column === c &&
																selection.block === b
															}
															onSelect={() => setSelection({ section: s, column: c, block: b })}
															onBlock={(next) =>
																change(updateBlock(doc, { section: s, column: c, block: b }, () => next))
															}
														/>
													))}
													<div className="flex flex-wrap gap-1 pt-2">
														{BLOCK_BUTTONS.map(({ type, label }) => (
															<Button
																key={type}
																size="sm"
																variant="ghost"
																onClick={() => {
																	change(addBlock(doc, { section: s, column: c }, newBlock(type)));
																	setSelection({ section: s, column: c, block: column.blocks.length });
																}}
															>
																{i18n._(label)}
															</Button>
														))}
														<Button
															size="sm"
															variant="ghost"
															onClick={() => setPicker({ kind: "new-image", section: s, column: c })}
														>
															{t`Add image`}
														</Button>
													</div>
												</div>
											))}
										</div>
									</div>
								))}
								<div className="p-2">
									<Button
										variant="secondary"
										onClick={() => {
											change({ sections: [...doc.sections, newSection()] });
											setSelection({ section: doc.sections.length });
										}}
									>
										{t`Add section`}
									</Button>
								</div>
							</div>
						)}
					</div>
				</div>

				<aside aria-label={t`Style`} className="grid min-w-0 content-start gap-5 rounded-md border border-kumo-line p-4">
					{selection && selectedStyle ? (
						<>
							<div className="flex flex-wrap items-center gap-2">
								<h2 className="mr-auto text-base font-semibold">
									{selectedBlock
										? i18n._(BLOCK_NAMES[selectedBlock.type])
										: t`Section ${selection.section + 1}`}
								</h2>
								<Button
									size="sm"
									variant="secondary"
									disabled={!movable || movable.index === 0}
									onClick={() => move(-1)}
								>
									{t`Move up`}
								</Button>
								<Button
									size="sm"
									variant="secondary"
									disabled={!movable || movable.index >= movable.count - 1}
									onClick={() => move(1)}
								>
									{t`Move down`}
								</Button>
								<Button
									size="sm"
									variant="destructive"
									onClick={() => {
										if (selection.column !== undefined && selection.block !== undefined) {
											change(
												removeBlock(doc, { ...selection, column: selection.column, block: selection.block }),
											);
										} else {
											change(removeSection(doc, selection.section));
										}
										setSelection(null);
									}}
								>
									{t`Remove`}
								</Button>
							</div>
							{selectedBlock && selection.column !== undefined && selection.block !== undefined && (
								<BlockContentPanel
									block={selectedBlock}
									onBlock={(next) =>
										change(
											updateBlock(
												doc,
												{ section: selection.section, column: selection.column!, block: selection.block! },
												() => next,
											),
										)
									}
									onPickImage={() =>
										setPicker({
											kind: "block-image",
											section: selection.section,
											column: selection.column!,
											block: selection.block!,
										})
									}
								/>
							)}
							<StylePanel
								style={selectedStyle}
								device={device}
								fonts={fonts}
								section={selectedBlock ? undefined : selectedSection}
								onStyle={setSelectedStyle}
								onSection={(next) => change(updateSection(doc, selection.section, () => next))}
								onPickBackground={() => setPicker({ kind: "background", path: selection })}
							/>
						</>
					) : (
						<p className="text-sm text-kumo-subtle">
							{t`Select a section or a block to change its layout, spacing, typography, background and border.`}
						</p>
					)}
				</aside>
			</div>

			<MediaPickerModal
				open={picker !== null}
				onOpenChange={(open) => {
					if (!open) setPicker(null);
				}}
				onSelect={handlePick}
				hideUrlInput
				title={t`Choose an image`}
			/>
		</div>
	);
}
