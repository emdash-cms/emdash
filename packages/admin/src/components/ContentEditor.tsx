import {
	Badge,
	Banner,
	Button,
	Checkbox,
	Field,
	Input,
	InputArea,
	Label,
	Loader,
	Select,
	Sidebar,
	Switch,
	useKumoToastManager,
	useSidebar,
} from "@cloudflare/kumo";
import { ScrollArea } from "@cloudflare/kumo/primitives/scroll-area";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	ArrowSquareOut,
	FloppyDisk,
	Paperclip,
	X,
	ChatCircleText,
	CaretUp,
	CaretDown,
	Plus,
	Trash,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import type { Editor } from "@tiptap/react";
import * as React from "react";
import { createPortal, flushSync } from "react-dom";

import {
	arrangeEditor,
	EMPTY_LIST_LAYOUT,
	type EditorTabId,
	type ListLayout,
} from "../lib/admin-layout.js";
import type {
	BylineCreditInput,
	BylineSummary,
	ContentItem,
	EntryRef,
	MediaItem,
	UserListItem,
	TranslationSummary,
} from "../lib/api";
import {
	fetchReferenceChildren,
	fetchReferenceParents,
	getPreviewUrl,
	getDraftStatus,
} from "../lib/api";
import {
	blockIssueElementId,
	type BlockValueIssue,
	validateBlocks,
} from "../lib/block-validation.js";
import { BylineDirectoryContext, useBylineDirectory } from "../lib/byline-directory.js";
import { copyEditsText } from "../lib/co-editing/copy-edits.js";
import {
	useRemountKey,
	useRoomFieldSelection,
	useRoomFieldValue,
	useRoomSaveState,
	useRoomSelf,
} from "../lib/co-editing/hooks.js";
import { type ListOptions, ListSaver, rebaseList } from "../lib/co-editing/outside-lists.js";
import type { DraftCapture, RichTextBinding, RoomEditing } from "../lib/co-editing/types.js";
import { contentDirection } from "../lib/content-direction.js";
import {
	boundReference,
	checkSandboxedPatch,
	createContentEditorDraft,
	type DraftChanges,
	type EditorDraftHost,
	type EditorDraftState,
} from "../lib/content-editor-draft.js";
import { hasContentPermission } from "../lib/content-permissions.js";
import { getContentPublishingState } from "../lib/content-publishing-state.js";
import { fromDatetimeLocalInputValue, toDatetimeLocalInputValue } from "../lib/datetime-local.js";
import {
	buildHeaderBlocks,
	buildPlaceItems,
	completeEditorLayout,
	editorFieldOrder,
	formEditorLayout,
	headerImageFields,
	orderedFields,
	panelSections,
	resolveRevealTarget,
	revealSection,
	type RevealTarget,
} from "../lib/editor-layout.js";
import { EntryTermsProvider, type NewEntryTerms } from "../lib/entry-terms.js";
import { getEntryTitle } from "../lib/entryTitle.js";
import { getFieldLabel } from "../lib/field-label.js";
import {
	type Bounds,
	type FieldValueIssue,
	fieldValueIssue,
	hasBounds,
	isOutOfBounds,
	isValidUrl,
	lengthConstraints,
	rangeConstraints,
} from "../lib/field-values.js";
import { useDebouncedValue, useStableCallback } from "../lib/hooks.js";
import { formatFileSize, getFileIcon, localMediaFileUrl } from "../lib/media-utils";
import { usePluginAdmins, type PluginAdmins } from "../lib/plugin-context.js";
import {
	resolveSandboxedEditorActions,
	selectEditorDraftFields,
	type EditorDraftAccessDeclaration,
} from "../lib/sandboxed-editor-extensions.js";
import { collectionTaxonomyNames } from "../lib/taxonomy-queries.js";
import { contentUrl, isSafeUrl } from "../lib/url.js";
import { cn, slugify } from "../lib/utils";
import { getLocaleDir } from "../locales/config.js";
import { useLocale } from "../locales/useLocale.js";
import { useAdminPageTitle } from "./AdminDocumentTitle.js";
import { ArrowPrev } from "./ArrowIcons.js";
import { focusableIn, TOAST_REGION } from "./block-field-keyboard.js";
import {
	QUIET_DATE,
	QUIET_HEADING,
	QUIET_INPUT,
	QUIET_OPTION,
	QUIET_SELECT,
	QUIET_SELECT_ALIGN_OFFSET,
	QUIET_TEXTAREA,
	ROW_BUTTON,
} from "./block-field-styles.js";
import { BlockKitFieldWidget } from "./BlockKitFieldWidget.js";
import {
	blockKeyOf,
	type BlockReveal,
	BlocksField,
	type FieldChrome,
	issuesInViewOrder,
} from "./BlocksField.js";
import type { BylineFormValues } from "./BylineFormDialog.js";
import type { SyncProblem } from "./co-editing/SyncStatus.js";
import { ContentPickerModal, type PickedContentEntry } from "./ContentPickerModal.js";
import {
	ContentSettingsPanel,
	type ContentSettingsPanelProps,
	EditorActions,
} from "./ContentSettingsPanel.js";
import { useSettingsTab } from "./ContentSettingsSections.js";
import { EditorFieldRenderContext } from "./editor-layout/EditorFieldRenderContext.js";
import { EditorLayoutHeader, type HeaderFieldRole } from "./editor-layout/EditorLayoutHeader.js";
import {
	describedByProps,
	FieldFrame,
	fieldFrameErrorId,
	fieldFrameLabelId,
	useFieldScope,
	type FieldFrameComments,
} from "./editor-layout/FieldFrame.js";
import { focusHeaderEnd, focusNextInHeader } from "./editor-layout/header-keyboard.js";
import { HeaderLead, HeaderTitle } from "./editor-layout/HeaderControls.js";
import { focusDocumentStart } from "./editor/BlockCommands.js";
import { EditorDraftPatchPreview } from "./EditorDraftPatchPreview.js";
import { ImageFieldRenderer, type ImageFieldValue } from "./ImageFieldRenderer.js";
import { NonListFieldValue, isNonListValue } from "./NonListFieldValue.js";
import { PluginFieldErrorBoundary } from "./PluginFieldErrorBoundary.js";
import { scrollToField } from "./presence/presence-format.js";
import { PresenceAvatars } from "./presence/PresenceAvatars.js";
import { PublishingScheduleDialog } from "./PublishingDateTimeEditor.js";
import { RepeaterField } from "./RepeaterField.js";
import {
	RequiredFieldMessage,
	SaveAttemptedContext,
	useShowRequiredError,
} from "./RequiredFieldError.js";
import { bringIntoView, tintRevealed } from "./reveal.js";
import { RevisionViewProvider } from "./revisions/revision-view-context.js";
import { RevisionViewBar } from "./revisions/RevisionViewBar.js";
import { RevisionViewCanvas } from "./revisions/RevisionViewCanvas.js";
import {
	RevisionViewError,
	RevisionViewErrorBoundary,
} from "./revisions/RevisionViewErrorBoundary.js";
import { useRevisionView, type RevisionViewSheet } from "./revisions/useRevisionView.js";
import { RouterLinkButton } from "./RouterLinkButton.js";
import { SandboxedContentEditorActions } from "./SandboxedContentEditorActions.js";
import type {
	BrowserEditorDraftRequest,
	EditorDraftResponse,
} from "./SandboxedContentEditorPanel.js";
import { adoptSavedSeoText, createSeoTextBridge, seoTextInput } from "./SeoPanel.js";
import {
	type ConstraintControl,
	firstInvalidControl,
	SettingsPanelToggle,
	useSettingsPanel,
} from "./SettingsPanelToggle.js";
import { UnsavedChangesGuard } from "./UnsavedChangesGuard.js";

/** Autosave debounce delay in milliseconds */
const AUTOSAVE_DELAY = 2000;
/** How long a link waits for the room to save this tab's edits before asking to leave. */
const ROOM_LEAVE_WAIT_MS = 3000;
/** How long an operation on the draft waits for a reference change to save before it's refused. */
const ROOM_REFERENCE_WAIT_MS = 30_000;
/** Editor-draft captures a plugin's response can still name in a room. */
const ROOM_DRAFT_CAPTURES_KEPT = 16;
// Mirrors Header.tsx's h-[58px]; the fixed mobile sheet offsets its body by it.
const ADMIN_HEADER_HEIGHT_PX = 58;
const EDITOR_SETTINGS_MIN_WIDTH_PX = 320;
const EDITOR_SETTINGS_DEFAULT_WIDTH_PX = 368;
const EDITOR_SETTINGS_MAX_WIDTH_PX = 480;
const EDITOR_SETTINGS_KEYBOARD_STEP_PX = 10;
const LIST_FIELD_KINDS = new Set(["repeater", "portableText", "multiSelect", "blocks"]);
/** The most entries a save can name for one reference field, in its selection or the list it's based on. */
const MAX_SAVED_REFERENCES = 1000;

/** The control a field's frame holds, which a reveal focuses. */
function fieldControl(name: string, frame: Element | null): HTMLElement | null {
	return (
		focusableIn(document.getElementById(`field-${name}`)) ??
		focusableIn(frame?.querySelector("fieldset"))
	);
}

/** A field's value in the room, re-rendering only when it changes. A null name reads nothing. */
function RoomFieldValue({
	room,
	name,
	children,
}: {
	room: RoomEditing;
	name: string | null;
	children: (value: unknown) => React.ReactNode;
}) {
	return children(useRoomFieldValue(room, name));
}

/** A control whose value the browser stopped a save for, which reports the problem once shown. */
interface InvalidControlTarget {
	readonly kind: "invalid";
	readonly control: ConstraintControl;
}

interface RevealRequest {
	target: RevealTarget | InvalidControlTarget;
	/** The settings panel section that holds the target, if any. */
	section: string | null;
	/** Advances with each reveal, so revealing the same field again focuses it again. */
	token: number;
	/** False to bring the field into view without focusing it. */
	focus: boolean;
	/** Called once the field is in place, or once a settings control has focus. */
	onFocused?: () => void;
}

/** A problem in the blocks field named `name`. */
interface FieldBlockIssue {
	name: string;
	issue: BlockValueIssue;
}

/** Names a problem by its block field rather than its list item, which moves as items are deleted. */
function blockIssueKey({ name, issue }: FieldBlockIssue): string {
	return `${name}:${issue.blockKey}:${issue.field}:${issue.code}`;
}

const POPUP = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
/** A trigger whose popup is open, or a block row whose menu or picker is. */
const OPEN_POPUP =
	'[aria-expanded="true"]:is([aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"]), [data-popup-open], [data-menu-open], [data-picker-open]';
/** A dialog a control opens, rather than a toast. */
const OPENED_DIALOG = ':is([role="dialog"], [role="alertdialog"]):not([aria-modal="false"])';
/** A header menu is a dialog to assistive technology, but takes nothing over from the page. */
const DIALOG_OVER_EDITOR = `${OPENED_DIALOG}:not([data-emdash-token-menu])`;

/** Says once, in a toast, why a plugin's draft patch wasn't applied. */
function EditorDraftErrorToast({
	error,
	onShown,
}: {
	error: { message: string };
	onShown: () => void;
}) {
	const { t } = useLingui();
	const { add } = useKumoToastManager();
	const shownRef = React.useRef<{ message: string } | null>(null);
	React.useEffect(() => {
		if (shownRef.current === error) return;
		shownRef.current = error;
		add({
			title: t`Plugin changes were not applied`,
			description: error.message,
			variant: "error",
		});
		onShown();
	}, [add, error, onShown, t]);
	return null;
}

/**
 * Says autosave is paused while `heldBy` holds it, once per problem, with a way to reach the field.
 * While focus is still in the block with the problem, or in a popup the block opened, the writer is
 * at work there, so it waits until focus leaves for somewhere else.
 */
function AutosavePausedNotice({
	heldBy,
	onShow,
}: {
	heldBy: FieldBlockIssue | null;
	onShow: () => void;
}) {
	const { t } = useLingui();
	const { add, close } = useKumoToastManager();
	const shownRef = React.useRef<{ key: string; toastId: string } | null>(null);
	const heldKey = heldBy ? blockIssueKey(heldBy) : null;
	const heldBlock = heldBy?.issue.blockKey;
	/** The problem whose block focus has left since it held autosave. */
	const [released, setReleased] = React.useState<string | null>(null);
	const key = heldKey !== null && released === heldKey ? heldKey : null;

	React.useEffect(() => {
		if (!heldKey || !heldBlock) {
			setReleased(null);
			return;
		}
		/** The block focus was in before it went into a popup. */
		let cameFrom = blockKeyOf(document.activeElement);
		const heldRows = () =>
			[...document.querySelectorAll<HTMLElement>("[data-block-key]")].filter(
				(row) => row.dataset.blockKey === heldBlock,
			);
		// A select's options take focus on an element outside their listbox, so the block's open
		// trigger says whose they are. A dialog, such as the media library, marks no trigger.
		const inOwnPopup = (active: Element | null) =>
			heldRows().some((row) => row.matches(OPEN_POPUP) || row.querySelector(OPEN_POPUP)) ||
			Boolean(active?.closest(OPENED_DIALOG) && cameFrom === heldBlock);
		const check = () => {
			const active = document.activeElement;
			if (blockKeyOf(active) !== heldBlock && !inOwnPopup(active)) setReleased(heldKey);
		};
		const onFocusIn = (event: FocusEvent) => {
			if (
				event.target instanceof Element &&
				(!event.target.closest(POPUP) || event.target.closest(TOAST_REGION))
			) {
				cameFrom = blockKeyOf(event.target);
			}
			check();
		};
		// Focus leaving for nothing lands on the page only once the focusout has run.
		const checkSoon = () => setTimeout(check, 0);
		check();
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("focusout", checkSoon);
		return () => {
			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("focusout", checkSoon);
		};
	}, [heldKey, heldBlock]);

	React.useEffect(() => {
		const shown = shownRef.current;
		if (shown?.key === key) return;
		if (shown) close(shown.toastId);
		shownRef.current = null;
		if (!heldBy || !key) return;
		const block = heldBy.issue.blockLabel;
		const field = heldBy.issue.label;
		const toastId: string = add({
			title: t`Autosave paused`,
			description:
				field === block
					? t`Fix the ${block} block to resume saving.`
					: t`Fix ${field} in the ${block} block to resume saving.`,
			variant: "warning",
			timeout: 0,
			actions: [
				{
					children: t`Show`,
					variant: "secondary",
					size: "sm",
					onClick: () => {
						close(toastId);
						onShow();
					},
				},
			],
		});
		shownRef.current = { key, toastId };
	}, [add, close, heldBy, key, onShow, t]);

	React.useEffect(
		() => () => {
			if (shownRef.current) close(shownRef.current.toastId);
		},
		[close],
	);

	return null;
}

function serializeEditorState(input: {
	data: Record<string, unknown>;
	slug: string;
	bylines: BylineCreditInput[];
}) {
	return JSON.stringify({
		data: input.data,
		slug: input.slug,
		bylines: input.bylines,
	});
}

/** Field kinds whose editors read their value once, as rich text does, also inside blocks. */
const READ_ONCE_FIELD_KINDS = new Set(["portableText", "blocks"]);

/** A stored list value as its field's editor loads it, where anything but a list is empty. */
function listValue(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

/** The fields where `next` holds a different value than `current`, comparing list values as their editors load them. */
function changedFields(
	fields: Record<string, FieldDescriptor>,
	current: Record<string, unknown>,
	next: Record<string, unknown>,
): string[] {
	return Object.entries(fields)
		.filter(([name, field]) =>
			READ_ONCE_FIELD_KINDS.has(field.kind)
				? JSON.stringify(listValue(current[name])) !== JSON.stringify(listValue(next[name]))
				: JSON.stringify(current[name]) !== JSON.stringify(next[name]),
		)
		.map(([name]) => name);
}

/** The fields with editors that read their value once, where `next` holds a different value than `current`. */
function changedReadOnceFields(
	fields: Record<string, FieldDescriptor>,
	current: Record<string, unknown>,
	next: Record<string, unknown>,
): string[] {
	return changedFields(fields, current, next).filter((name) =>
		READ_ONCE_FIELD_KINDS.has(fields[name]!.kind),
	);
}

function defaultFieldValues(fields: Record<string, FieldDescriptor>): Record<string, unknown> {
	const data: Record<string, unknown> = {};
	for (const [name, field] of Object.entries(fields)) {
		if (field.defaultValue !== undefined) data[name] = structuredClone(field.defaultValue);
	}
	return data;
}

const SERVER_FIELD_TYPE_TO_EDITOR_KIND: Record<string, string> = {
	string: "string",
	slug: "string",
	url: "url",
	text: "richText",
	number: "number",
	integer: "number",
	boolean: "boolean",
	datetime: "datetime",
	select: "select",
	multiSelect: "multiSelect",
	portableText: "portableText",
	image: "image",
	file: "file",
	reference: "reference",
	json: "json",
	repeater: "repeater",
	blocks: "blocks",
};

function editorFieldMatchesReceipt(
	field: FieldDescriptor | undefined,
	definition: import("@emdash-cms/blocks").EditorDraftFieldDefinition | undefined,
): boolean {
	return Boolean(
		field &&
		definition &&
		!field.unsupportedType &&
		field.kind === SERVER_FIELD_TYPE_TO_EDITOR_KIND[definition.type] &&
		Boolean(field.required) === definition.required &&
		Boolean(field.translatable) === definition.translatable &&
		JSON.stringify(field.validation ?? {}) === JSON.stringify(definition.validation ?? {}),
	);
}

type PluginFieldComponent = React.ComponentType<{
	value: unknown;
	onChange: (value: unknown) => void;
	label: string;
	id: string;
	required?: boolean;
	options?: Array<{ value: string; label: string }> | Record<string, unknown>;
	validation?: Record<string, unknown>;
	minimal?: boolean;
}>;

type ResolvedFieldWidget =
	| { type: "trusted"; component: PluginFieldComponent }
	| { type: "sandboxed"; elements: import("@emdash-cms/blocks").Element[] };

/**
 * The plugin widget that renders a `pluginId:widgetName` field widget: a trusted plugin's
 * component, or a sandboxed plugin's Block Kit elements. Null when neither is available,
 * and the field falls back to its built-in editor.
 */
function resolvePluginFieldWidget(
	widget: string | undefined,
	pluginAdmins: PluginAdmins,
	manifest: import("../lib/api/client.js").AdminManifest | null | undefined,
): ResolvedFieldWidget | null {
	const sepIdx = widget?.indexOf(":") ?? -1;
	if (!widget || sepIdx <= 0) return null;
	const pluginId = widget.slice(0, sepIdx);
	const widgetName = widget.slice(sepIdx + 1);
	const component = pluginAdmins[pluginId]?.fields?.[widgetName] as
		| PluginFieldComponent
		| undefined;
	if (typeof component === "function") return { type: "trusted", component };
	const widgetDef = manifest?.plugins[pluginId]?.fieldWidgets?.find((w) => w.name === widgetName);
	if (widgetDef?.elements && widgetDef.elements.length > 0) {
		return { type: "sandboxed", elements: widgetDef.elements };
	}
	return null;
}

function resolveEditorBylines(item?: ContentItem | null): {
	explicitCredits: BylineCreditInput[];
	inferredByline: BylineSummary | null;
} {
	const entries = item?.bylines ?? [];
	const explicitEntries = entries.filter((entry) => entry.source !== "inferred");
	return {
		explicitCredits: explicitEntries.map((entry) => ({
			bylineId: entry.byline.id,
			roleLabel: entry.roleLabel,
		})),
		inferredByline:
			explicitEntries.length === 0
				? (entries.find((entry) => entry.source === "inferred")?.byline ?? null)
				: null,
	};
}

/**
 * The byline from the entry's owner, shown while nobody is credited. An entry with credits comes
 * without it, so the last one is remembered for when they're all taken back, until the owner changes.
 */
function useAutomaticByline(
	item: ContentItem | null | undefined,
	{ explicitCredits, inferredByline }: ReturnType<typeof resolveEditorBylines>,
): BylineSummary | null {
	const lastRef = React.useRef<{ owner: string; byline: BylineSummary | null } | null>(null);
	const owner = JSON.stringify([item?.id, item?.locale, item?.authorId]);
	if (explicitCredits.length === 0 || lastRef.current?.owner !== owner) {
		lastRef.current = { owner, byline: inferredByline };
	}
	return lastRef.current.byline;
}

import type { ContentSeoInput } from "../lib/api";
import { findUnsupportedPortableTextMarks } from "../lib/portable-text-marks.js";
import { openBlankPreviewWindow, openPreviewWindow } from "../lib/preview-window.js";
import { FieldCommentsButton, fieldThreadsByName } from "./editorial/FieldCommentsButton.js";
import { MarginComments } from "./editorial/MarginComments.js";
import { useEditorialComments } from "./editorial/useEditorialComments.js";
import { MediaPickerModal } from "./MediaPickerModal";
import {
	PortableTextEditor,
	type PluginBlockDef,
	type BlockSidebarPanel,
	type PortableTextEditorProps,
} from "./PortableTextEditor";

export interface FieldDescriptor {
	id?: string;
	kind: string;
	/** Schema type from the manifest; `slug` and `string` share the `string` kind. */
	type?: string;
	label?: string;
	required?: boolean;
	translatable?: boolean;
	/**
	 * For `select` / `multiSelect`: the list of enum choices.
	 * For `json` fields driven by a plugin `widget`: arbitrary widget config.
	 */
	options?: Array<{ value: string; label: string }> | Record<string, unknown>;
	widget?: string;
	validation?: Record<string, unknown>;
	blockType?: string;
	blockVersion?: number;
	unsupportedType?: { type: string; path: string };
	blockTypes?: import("../lib/api/schema.js").BlockType[];
	blockTypeFingerprint?: string;
	/** Value a new entry starts with. */
	defaultValue?: unknown;
	/** Set on `integer` fields, which share the `number` kind. */
	integer?: boolean;
}

/**
 * A single staged reference row in the editor. `title` comes from the picker
 * for freshly added rows and from the server's resolved refs for hydrated rows;
 * it falls back to slug/id for display when the entry has no title/name.
 */
export type ReferenceEntryRow = {
	id: string;
	slug: string | null;
	title?: string;
	locale?: string | null;
	/**
	 * The referenced entry's translation group. `id` is whichever locale variant
	 * the server resolved for this editor's locale, so the group is what the
	 * picker matches against to recognize an entry that is already linked.
	 */
	translationGroup?: string | null;
};

type ReferenceGroupState = {
	/** The last-saved id order — the diff baseline for dirty tracking. */
	baseline: ReferenceEntryRow[];
	/** The user's current staged selection. */
	current: ReferenceEntryRow[];
	/** Set while more pages of the hydrated set remain to be loaded. */
	nextCursor?: string;
	loading: boolean;
	/** Set when a page load failed. Stops auto-paging so a failing request never
	 * retries in a tight loop; cleared when the state is reseeded for a new entry. */
	error?: boolean;
};

interface OutsideListChanges {
	bylines?: BylineCreditInput[];
	references?: Record<string, string[]>;
	/** The lists the change was rebased on, which the server checks before it writes. */
	expected?: { bylines?: BylineCreditInput[]; references?: Record<string, string[]> };
}

const BYLINE_LIST: ListOptions<BylineCreditInput> = {
	key: (credit) => credit.bylineId,
	same: (a, b) => a.roleLabel === b.roleLabel,
};

interface OutsideListSavers {
	/** The `editorIdentity` the savers belong to. */
	identity: string;
	bylines: ListSaver<BylineCreditInput>;
	references: ReadonlyMap<string, ListSaver<ReferenceEntryRow>>;
	reference(fieldSlug: string): ListSaver<ReferenceEntryRow>;
}

/**
 * Every row of a reference field, from the first page an entry read holds on, and whether that's
 * all of them. Rejects if a page fails to load.
 */
async function readReferenceRows(
	collection: string,
	entryId: string | undefined,
	field: FieldDescriptor | undefined,
	firstPage: { children: EntryRef[]; nextCursor?: string } | undefined,
): Promise<{ rows: ReferenceEntryRow[]; complete: boolean }> {
	if (!firstPage) return { rows: [], complete: false };
	const rows = toReferenceRows(firstPage.children);
	const relation =
		typeof field?.validation?.relation === "string" ? field.validation.relation : undefined;
	if (!firstPage.nextCursor) return { rows, complete: true };
	if (!relation || !entryId) return { rows, complete: false };
	const onChildSide = field?.validation?.relationSide === "child";
	for (let cursor: string | undefined = firstPage.nextCursor; cursor;) {
		// oxlint-disable-next-line no-await-in-loop -- each page's cursor comes from the one before
		const page: { children: EntryRef[]; nextCursor?: string } = onChildSide
			? await fetchReferenceParents(collection, entryId, relation, { cursor }).then((parents) => ({
					children: parents.parents,
					nextCursor: parents.nextCursor,
				}))
			: await fetchReferenceChildren(collection, entryId, relation, { cursor });
		rows.push(...toReferenceRows(page.children));
		cursor = page.nextCursor;
	}
	return { rows, complete: true };
}

function toReferenceRows(children: EntryRef[]): ReferenceEntryRow[] {
	return children.map((c) => ({
		id: c.id,
		slug: c.slug,
		title: c.title ?? undefined,
		locale: c.locale,
		translationGroup: c.translationGroup,
	}));
}

/** Seed reference state from a hydrated item (first page per reference field). */
function seedReferenceState(item?: ContentItem | null): Record<string, ReferenceGroupState> {
	const out: Record<string, ReferenceGroupState> = {};
	const refs = item?.references;
	if (!refs) return out;
	for (const [group, page] of Object.entries(refs)) {
		const rows = toReferenceRows(page.children);
		out[group] = { baseline: rows, current: rows, nextCursor: page.nextCursor, loading: false };
	}
	return out;
}

/** Order-sensitive id comparison of two reference-row lists. */
function sameReferenceIds(a: ReferenceEntryRow[], b: ReferenceEntryRow[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i]?.id !== b[i]?.id) return false;
	}
	return true;
}

/**
 * Build the `references` save payload from staged state, keyed by field slug.
 * Only fields whose id list has changed are included: the server replaces the
 * links of every field it receives, so sending an untouched (and possibly
 * not-yet-fully-loaded) field would risk overwriting it with a partial list.
 * Untouched fields are omitted and left as-is on the server.
 */
/**
 * What one autosave would send, as a value that can be compared with what the
 * server refused. References are part of it: a selection is the whole change a
 * picker-only save carries, so leaving it out would make the next save look like
 * the rejected one and suppress it for good.
 */
function autosavePayloadKey(
	state: string,
	references: Record<string, string[]> | undefined,
): string {
	return references ? `${state}|refs=${JSON.stringify(references)}` : state;
}

function buildReferencesPayload(
	state: Record<string, ReferenceGroupState>,
): Record<string, string[]> | undefined {
	const out: Record<string, string[]> = {};
	let any = false;
	for (const [group, s] of Object.entries(state)) {
		if (!sameReferenceIds(s.baseline, s.current)) {
			out[group] = s.current.map((r) => r.id);
			any = true;
		}
	}
	return any ? out : undefined;
}

/**
 * The lowest role with `editorial:comment` and `content:read_drafts`, which is all
 * commenting needs: someone who can't edit the entry may still comment on it.
 */
const EDITORIAL_COMMENT_MIN_ROLE = 20;
const NO_BYLINES: BylineSummary[] = [];
/** A save of terms that takes longer than this shows that it is under way. */
const SHOW_SAVING_AFTER_MS = 400;
/** A screen where giving a text field focus opens no keyboard over the page. */
const FOCUS_WITHOUT_KEYBOARD_QUERY = "(min-width: 1024px) and (hover: hover) and (pointer: fine)";
/** Narrower than this, the comments margin and the settings panel leave too little room to write. */
const MARGIN_AND_SETTINGS_QUERY = "(min-width: 1680px)";

function useMediaQuery(query: string): boolean {
	const [matches, setMatches] = React.useState(
		() => typeof window !== "undefined" && window.matchMedia(query).matches,
	);
	React.useEffect(() => {
		const mq = window.matchMedia(query);
		const onChange = () => setMatches(mq.matches);
		onChange();
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, [query]);
	return matches;
}

/** Simplified user info for current user context */
export interface CurrentUserInfo {
	id: string;
	role: number;
	name?: string | null;
	avatarUrl?: string | null;
}

export interface ContentEditorProps {
	focusField?: string;
	onFieldFocused?: () => void;
	collection: string;
	collectionLabel: string;
	item?: ContentItem | null;
	fields: Record<string, FieldDescriptor>;
	isNew?: boolean;
	/**
	 * Locale this entry is bound to. For existing entries this matches
	 * `item.locale`; for new entries it's the URL `?locale=` (or default).
	 * Threaded into the byline picker so the empty-state CTA links to the
	 * right locale on the Bylines manager.
	 */
	entryLocale?: string | null;
	/** Whether any content update is pending. Preserves main's operation gating. */
	isSaving?: boolean;
	/** Whether the current entry's editor save should drive visual feedback. */
	isSaveFeedbackActive?: boolean;
	/** A returned promise that resolves marks the payload it was given as saved. */
	onSave?: (payload: {
		data: Record<string, unknown>;
		slug?: string;
		bylines?: BylineCreditInput[];
		references?: Record<string, string[]>;
		/** The terms chosen for a new entry. An entry that exists saves its terms by itself. */
		terms?: NewEntryTerms;
	}) => void | Promise<unknown>;
	/** Callback for autosave (debounced, skips revision creation) */
	onAutosave?: (payload: {
		data: Record<string, unknown>;
		slug?: string;
		bylines?: BylineCreditInput[];
		references?: Record<string, string[]>;
		/** The entries behind `references`, for callers that cache the saved selection. */
		referenceRows?: Record<string, ReferenceEntryRow[]>;
		/** Keep the draft revision this autosave replaces, as a manual save does. */
		keepReplacedRevision?: true;
	}) => void | Promise<unknown>;
	/** Whether autosave is in progress */
	isAutosaving?: boolean;
	/** Whether the current entry's autosave should drive visual feedback. */
	isAutosaveFeedbackActive?: boolean;
	/** Entry-scoped token advanced after a successful autosave. */
	autosaveCompletionToken?: number;
	/**
	 * Entry-scoped token advanced after the server rejected an autosave payload in
	 * a way that resending cannot fix. A conflict does not count: it recovers
	 * through `hasSaveConflict`.
	 */
	autosaveRejectionToken?: number;
	/** Whether the entry's last autosave failed. */
	hasAutosaveError?: boolean;
	/** The latest save failure; a new token makes a dismissed error visible again. */
	saveError?: { message: string; token: number; title?: string };
	/** Whether the server refused the last save because it was based on a stale read. */
	hasSaveConflict?: boolean;
	/** Called when the dirty state of the editor form changes. */
	onDirtyChange?: (isDirty: boolean) => void;
	/** Called when an item read is applied to the form, not when a dirty form skips it. */
	onItemApplied?: (item: ContentItem) => void;
	/** Advanced after an explicit save, discard, or restore has refreshed the item. */
	itemResetToken?: number;
	/** Whether the latest item reset follows a discard, which replaces unsaved edits too. */
	itemResetDiscards?: boolean;
	/** Called without a payload in a room, where the room saves the edits first. */
	onPublish?: (payload?: {
		data: Record<string, unknown>;
		slug?: string;
		bylines?: BylineCreditInput[];
		references?: Record<string, string[]>;
	}) => void | Promise<void>;
	onUnpublish?: (payload?: {
		data: Record<string, unknown>;
		slug?: string;
		bylines?: BylineCreditInput[];
	}) => void | Promise<void>;
	/** Callback to discard draft changes (revert to published version). A returned promise keeps
	 * the confirmation open until it settles, and its rejection is shown there. */
	onDiscardDraft?: () => Promise<unknown> | void;
	/**
	 * Callback when a revision is restored. A returned promise keeps the restore pending until it
	 * settles; the editor then loads the restored draft once `item` carries it.
	 */
	onRevisionRestored?: (item: ContentItem) => void | Promise<void>;
	/** Callback to schedule for future publishing */
	onSchedule?: (
		scheduledAt: string,
		payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		},
	) => void | Promise<void>;
	/**
	 * Callback to cancel scheduling (revert to draft). The page says why it failed, unless the
	 * caller shows that itself.
	 */
	onUnschedule?: (
		payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
		},
		options?: { showsFailure?: boolean },
	) => void | Promise<void>;
	/** Whether scheduling is in progress */
	isScheduling?: boolean;
	/** Whether schedule removal is in progress */
	isUnscheduling?: boolean;
	/** Callback to change the timestamp of published content */
	onPublishedAtChange?: (
		publishedAt: string,
		payload?: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
		},
	) => void | Promise<void>;
	/** Whether the publish timestamp is being updated */
	isUpdatingPublishedAt?: boolean;
	/** Whether this collection supports drafts */
	supportsDrafts?: boolean;
	/** Whether this collection supports scheduling */
	supportsScheduling?: boolean;
	/** Whether this collection supports revisions */
	supportsRevisions?: boolean;
	/** Whether this collection supports preview */
	supportsPreview?: boolean;
	/** Current user (for permission checks) */
	currentUser?: CurrentUserInfo;
	/** The user's editor sidebar layout; must keep its identity across renders. */
	adminLayout?: ListLayout;
	/** Available users for author selection (only shown to editors+) */
	users?: UserListItem[];
	/** Callback when author is changed */
	onAuthorChange?: (authorId: string | null) => void;
	/** Available byline profiles */
	availableBylines?: BylineSummary[];
	/** Whether the parent's byline picker query has resolved. Suppresses the empty-state flash before first fetch. */
	availableBylinesLoaded?: boolean;
	/** Reads `availableBylines` again. Set only after reading them failed. */
	onRetryBylines?: () => void;
	/** Selected byline credits (controlled for new entries) */
	selectedBylines?: BylineCreditInput[];
	/** Callback when byline credits are changed */
	onBylinesChange?: (bylines: BylineCreditInput[]) => void;
	/** Callback for creating a byline inline from the editor */
	onQuickCreateByline?: (input: BylineFormValues) => Promise<BylineSummary>;
	/** Callback for updating a byline inline from the editor */
	onQuickEditByline?: (bylineId: string, input: BylineFormValues) => Promise<BylineSummary>;
	/** Callback when item is deleted (moved to trash). A returned promise keeps the confirmation
	 * open until it settles, and its rejection is shown there. */
	onDelete?: () => Promise<unknown> | void;
	/** Whether delete is in progress */
	isDeleting?: boolean;
	/** i18n config — present when multiple locales are configured */
	i18n?: { defaultLocale: string; locales: string[]; prefixDefaultLocale?: boolean };
	/** Existing translations for this content item */
	translations?: TranslationSummary[];
	/** Callback to create a translation for a locale */
	onTranslate?: (locale: string) => void;
	/** Plugin block types available for insertion in Portable Text fields */
	pluginBlocks?: PluginBlockDef[];
	/** Whether this collection has SEO fields enabled */
	hasSeo?: boolean;
	/** Callback when SEO fields change */
	onSeoChange?: (seo: ContentSeoInput) => void | Promise<boolean>;
	/** Admin manifest for resolving plugin field widgets */
	manifest?: import("../lib/api/client.js").AdminManifest | null;
	/** Re-fetch host state after a plugin action requests an entry refresh. */
	onEntryRefresh?: () => void | Promise<void>;
	/** Show the entry without accepting edits. */
	readOnly?: boolean;
	/** Rendered above the fields; carries the edit-lock dialog and banner. */
	notice?: React.ReactNode;
	/** IANA timezone used to interpret datetime-local fields. */
	timezone?: string;
	/**
	 * The entry's co-editing room, once this tab holds a synced replica. Its document then owns the
	 * field values and the slug, and the room saves them: nothing here autosaves or calls `onSave`.
	 */
	room?: RoomEditing | null;
	/** A reset is replacing the room's replica: values outside the document save as in the room. */
	roomResetting?: boolean;
	/**
	 * With `readOnly`: the room takes no edits for a moment, from someone who can still edit the
	 * entry. The header's terms and bylines stay editable, since neither saves through the room.
	 */
	roomPaused?: boolean;
	/** Shows a loading state in place of the fields, at the height they last had. */
	fieldsLoading?: boolean;
	/**
	 * Co-editing only: null while there's nothing to explain, or the problem the save button shows
	 * and explains, such as joining the room or being offline.
	 */
	roomSync?: SyncProblem | null;
	/** Edits from before joining that no recovery revision holds yet, which leaving would lose. */
	unkeptEdits?: boolean;
	/** In a room: saving is refused, offline, without edit access, or for good. */
	roomBlocked?: boolean;
	/**
	 * In a room: saves bylines or references at once, outside the room's document. Given a
	 * function, builds them from the entry as the server has it just before the save. Rejects, with
	 * the failure already shown, if the save fails.
	 */
	onSaveOutsideValues?: (
		changes: OutsideListChanges | ((latest: ContentItem) => Promise<OutsideListChanges>),
	) => Promise<unknown>;
	/** Preview didn't open because no save of this tab's edits arrived. */
	onPreviewNotSaved?: () => void;
	/** Set to read the form's data and slug, which the page keeps before it joins a room. */
	readFormRef?: React.RefObject<
		(() => { data: Record<string, unknown>; slug: string | null }) | null
	>;
	/**
	 * In a room: set to send the reference changes this tab hasn't saved yet, resolving whether the
	 * server has all of them.
	 */
	sendReferencesRef?: React.RefObject<(() => Promise<boolean>) | null>;
	/** Editorial thread to open on load, from a `?thread=` link. */
	initialThreadId?: string;
}

/**
 * Content editor with dynamic field rendering
 */
export function ContentEditor({
	collection,
	collectionLabel,
	item,
	fields,
	isNew,
	entryLocale,
	isSaving,
	isSaveFeedbackActive,
	onSave,
	onAutosave,
	isAutosaving,
	isAutosaveFeedbackActive,
	autosaveCompletionToken,
	autosaveRejectionToken,
	hasAutosaveError,
	saveError,
	hasSaveConflict,
	onDirtyChange,
	onItemApplied,
	itemResetToken = 0,
	itemResetDiscards = false,
	onPublish,
	onUnpublish,
	onDiscardDraft,
	onRevisionRestored,
	onSchedule,
	onUnschedule,
	isScheduling,
	isUnscheduling,
	onPublishedAtChange,
	isUpdatingPublishedAt,
	supportsDrafts = false,
	supportsScheduling = true,
	supportsRevisions = false,
	supportsPreview = false,
	currentUser,
	adminLayout,
	initialThreadId,
	users,
	onAuthorChange,
	availableBylines,
	availableBylinesLoaded,
	onRetryBylines,
	selectedBylines,
	onBylinesChange,
	onQuickCreateByline,
	onQuickEditByline,
	onDelete,
	isDeleting,
	i18n,
	translations,
	onTranslate,
	pluginBlocks,
	hasSeo = false,
	onSeoChange,
	manifest,
	onEntryRefresh,
	readOnly: readOnlyProp = false,
	notice,
	timezone = "UTC",
	room = null,
	roomResetting = false,
	roomPaused = false,
	fieldsLoading = false,
	roomSync,
	unkeptEdits = false,
	roomBlocked = false,
	onSaveOutsideValues,
	onPreviewNotSaved,
	readFormRef,
	sendReferencesRef,
	focusField,
	onFieldFocused,
}: ContentEditorProps) {
	const { t } = useLingui();
	const { locale: uiLocale } = useLocale();
	const [blockReveal, setBlockReveal] = React.useState<BlockReveal>({ token: 0 });
	/** The block field problem that last held back an autosave, until every problem is fixed. */
	const [autosaveHeldBy, setAutosaveHeldBy] = React.useState<FieldBlockIssue | null>(null);
	const hasBlocksField = Object.values(fields).some((field) => field.kind === "blocks");
	const unsupportedFields = Object.entries(fields).filter(([, field]) => field.unsupportedType);
	const readOnly = readOnlyProp || unsupportedFields.length > 0;
	const canEditEntry = !readOnly || (roomPaused && unsupportedFields.length === 0);
	const itemLabel = collectionLabel;
	const settingsPanelId = React.useId();
	// Kumo Sidebar's `side` is physical, not logical.
	const panelSide = getLocaleDir(uiLocale) === "rtl" ? "left" : "right";
	// Mirrors the Sidebar's mobileBreakpoint; `contained` flips with it.
	const [isBelowLg, setIsBelowLg] = React.useState(
		() => typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches,
	);
	React.useEffect(() => {
		const mq = window.matchMedia("(max-width: 1023px)");
		const onChange = () => setIsBelowLg(mq.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	const [formData, setFormData] = React.useState<Record<string, unknown>>(
		() => item?.data ?? (isNew ? defaultFieldValues(fields) : {}),
	);
	const editorGenerationRef = React.useRef(0);
	const editorIdentity = `${collection}:${item?.id ?? "new"}:${item?.locale ?? entryLocale ?? ""}`;
	/** Why the last plugin draft patch wasn't applied, until a toast shows it. A new object per refusal. */
	const [editorDraftError, setEditorDraftError] = React.useState<{ message: string } | null>(null);
	const showEditorDraftError = React.useCallback((message: string) => {
		setEditorDraftError({ message });
	}, []);
	const [pendingEditorDraftPatch, setPendingEditorDraftPatch] = React.useState<{
		access: EditorDraftAccessDeclaration;
		response: EditorDraftResponse;
	} | null>(null);
	React.useEffect(() => {
		editorGenerationRef.current++;
		setPendingEditorDraftPatch(null);
	}, [editorIdentity]);
	// Every write to these two counts sits beside a state update or runs during render, so a
	// render follows it and the dirty state derived from them below is current.
	/** Applied editor draft patches that wrote the form. */
	const patchCountRef = React.useRef(0);
	/** The patch count the last successful save had sent: its patches no longer need saving. */
	const keptPatchCountRef = React.useRef(0);
	const [slug, setSlug] = React.useState(item?.slug || "");
	const [slugTouched, setSlugTouched] = React.useState(!!item?.slug);
	const [status, setStatus] = React.useState(item?.status || "draft");
	const resolvedItemBylines = resolveEditorBylines(item);
	const rememberedByline = useAutomaticByline(item, resolvedItemBylines);
	const [internalBylines, setInternalBylines] = React.useState<BylineCreditInput[]>(
		resolvedItemBylines.explicitCredits,
	);
	// Gates whether `bylines` is included in the save payload. Untouched
	// edits must not ship `[]` — strict per-locale hydration can return
	// empty for entries with credits at other locales, and sending `[]`
	// would wipe them.
	const [bylinesTouched, setBylinesTouched] = React.useState(false);

	const newEntryTermsRef = React.useRef<NewEntryTerms>(null);
	const [termsUnsent, setTermsUnsent] = React.useState(false);
	const [newEntryTaxonomies, setNewEntryTaxonomies] = React.useState<{
		entry: string;
		withTerms: readonly string[];
	}>({ entry: editorIdentity, withTerms: [] });
	const handleTermsChange = React.useCallback(
		(taxonomy: string, terms: readonly unknown[]) =>
			setNewEntryTaxonomies((current) => {
				const others =
					current.entry === editorIdentity
						? current.withTerms.filter((name) => name !== taxonomy)
						: [];
				return {
					entry: editorIdentity,
					withTerms: terms.length > 0 ? [...others, taxonomy] : others,
				};
			}),
		[editorIdentity],
	);

	// Staged reference-field selections, keyed by field slug.
	// Seeded from the hydrated first page; the picker fills titles for
	// newly added rows. Edges save inside the content payload — never via edge
	// POSTs.
	const [referenceState, setReferenceState] = React.useState<Record<string, ReferenceGroupState>>(
		() => seedReferenceState(item),
	);
	// Mirror in a ref so save/autosave/load-more callbacks read fresh state
	// without re-subscribing.
	const referenceStateRef = React.useRef(referenceState);
	referenceStateRef.current = referenceState;
	// Snapshot of the reference groups sent in the in-flight autosave, applied
	// as the new baseline when the autosave resolves (mirrors the data path's
	// pendingAutosaveStateRef, since autosave patches the cache without a refetch).
	const pendingAutosaveReferencesRef = React.useRef<Record<string, ReferenceEntryRow[]> | null>(
		null,
	);
	// In a room, bylines and each reference field save at once, one save at a time per list.
	const internalBylinesRef = React.useRef(internalBylines);
	internalBylinesRef.current = internalBylines;
	const bylinesTouchedRef = React.useRef(bylinesTouched);
	bylinesTouchedRef.current = bylinesTouched;
	const onSaveOutsideValuesRef = React.useRef(onSaveOutsideValues);
	onSaveOutsideValuesRef.current = onSaveOutsideValues;
	const editorIdentityRef = React.useRef(editorIdentity);
	editorIdentityRef.current = editorIdentity;
	const entryRef = React.useRef({ collection, entryId: item?.id, fields });
	entryRef.current = { collection, entryId: item?.id, fields };
	// The savers belong to one entry: after a switch, the earlier entry's saves send nothing more.
	const saversRef = React.useRef<OutsideListSavers | null>(null);
	// The latest read of each reference field's pages, which alone may show what it read.
	const referenceReadsRef = React.useRef(new Map<string, number>());
	// Renders again once a list's unsent state may have changed, which the leave guard reads.
	const [, listsChanged] = React.useReducer((count: number) => count + 1, 0);
	const currentListSavers = React.useCallback((): ListSaver<unknown>[] => {
		const savers = saversRef.current;
		if (!savers || savers.identity !== editorIdentityRef.current) return [];
		return [savers.bylines, ...savers.references.values()] as ListSaver<unknown>[];
	}, []);
	React.useImperativeHandle(
		sendReferencesRef,
		() => async () => {
			const savers = saversRef.current;
			if (!savers || savers.identity !== editorIdentityRef.current) return true;
			const references = [...savers.references.values()];
			for (const saver of references) saver.retry();
			const sent = await Promise.all(
				references.map((saver) => settledWithin(saver, ROOM_REFERENCE_WAIT_MS)),
			);
			return sent.every(Boolean);
		},
		[],
	);
	const outsideListSavers = React.useCallback((): OutsideListSavers => {
		const identity = editorIdentityRef.current;
		if (saversRef.current?.identity === identity) return saversRef.current;
		const current = () => editorIdentityRef.current === identity;
		const save = (build: (latest: ContentItem) => Promise<OutsideListChanges>) =>
			current()
				? (onSaveOutsideValuesRef.current?.(build) ?? Promise.resolve())
				: Promise.reject(new Error("The editor shows another entry"));
		const references = new Map<string, ListSaver<ReferenceEntryRow>>();
		const savers: OutsideListSavers = {
			identity,
			bylines: new ListSaver<BylineCreditInput>({
				...BYLINE_LIST,
				changed: listsChanged,
				shown: () => internalBylinesRef.current,
				save: (build) =>
					save(async (latest) => {
						const credits = resolveEditorBylines(latest).explicitCredits;
						return { bylines: build(credits, true), expected: { bylines: credits } };
					}),
				settled: (saved, sent) => {
					if (!saved || !current()) return;
					// The room can have ended meanwhile. The form then saves what changed in it since, and
					// compares its bylines with the ones saved here.
					const shown = internalBylinesRef.current;
					const edited =
						bylinesTouchedRef.current && JSON.stringify(shown) !== JSON.stringify(sent);
					const next = edited ? rebaseList(sent, shown, saved, BYLINE_LIST) : saved;
					internalBylinesRef.current = next;
					setInternalBylines(next);
					setBylinesTouched(edited);
					setLastSavedData((state) => JSON.stringify({ ...JSON.parse(state), bylines: saved }));
				},
			}),
			references,
			reference(fieldSlug) {
				const existing = references.get(fieldSlug);
				if (existing) return existing;
				let readEveryPage = false;
				const saver = new ListSaver<ReferenceEntryRow>({
					changed: listsChanged,
					key: (row) => row.id,
					shown: () => referenceStateRef.current[fieldSlug]?.current ?? [],
					save: (build) =>
						save(async (latest) => {
							const {
								collection: entryCollection,
								entryId,
								fields: entryFields,
							} = entryRef.current;
							const { rows, complete } = await readReferenceRows(
								entryCollection,
								entryId,
								entryFields[fieldSlug],
								latest.references?.[fieldSlug],
							);
							readEveryPage = complete;
							const ids = build(rows, complete).map((row) => row.id);
							// Only every page of the field says what the server holds. The entries pointing
							// at this one have no limit, so they can be more than a save can name.
							return complete && rows.length <= MAX_SAVED_REFERENCES
								? {
										references: { [fieldSlug]: ids },
										expected: { references: { [fieldSlug]: rows.map((row) => row.id) } },
									}
								: { references: { [fieldSlug]: ids } };
						}),
					settled: (saved) => {
						if (!saved || !current()) return;
						setReferenceState((prev) => {
							const shown = prev[fieldSlug];
							return shown
								? {
										...prev,
										[fieldSlug]: {
											...shown,
											baseline: saved,
											current: saved,
											nextCursor: readEveryPage ? undefined : shown.nextCursor,
										},
									}
								: prev;
						});
					},
				});
				references.set(fieldSlug, saver);
				return saver;
			},
		};
		saversRef.current = savers;
		return savers;
	}, []);
	const readReferencePages = React.useCallback(
		(
			fieldSlug: string,
			firstPage: { children: EntryRef[]; nextCursor?: string } | undefined,
			seeded: ReferenceGroupState,
			kept: ReferenceGroupState,
		) => {
			const read = (referenceReadsRef.current.get(fieldSlug) ?? 0) + 1;
			referenceReadsRef.current.set(fieldSlug, read);
			const identity = editorIdentityRef.current;
			const { collection: entryCollection, entryId, fields: entryFields } = entryRef.current;
			const show = (state: ReferenceGroupState) => {
				if (referenceReadsRef.current.get(fieldSlug) !== read) return;
				if (editorIdentityRef.current !== identity) return;
				// A change made meanwhile shows its own save's result.
				if (saversRef.current?.references.get(fieldSlug)?.unsent) return;
				// Whatever wrote the field since, such as a refetch, an edit or a save's result, is newer.
				setReferenceState((prev) =>
					prev[fieldSlug] === kept ? { ...prev, [fieldSlug]: state } : prev,
				);
			};
			void readReferenceRows(entryCollection, entryId, entryFields[fieldSlug], firstPage).then(
				({ rows, complete }) =>
					show(complete ? { baseline: rows, current: rows, loading: false } : seeded),
				// The first page, from which the field pages as it does on load.
				() => show(seeded),
			);
		},
		[],
	);

	/** The body field's editor, which the outline, word count and reading time read. */
	const [portableTextEditor, setPortableTextEditor] = React.useState<Editor | null>(null);
	const [bodyUneditable, setBodyUneditable] = React.useState(false);
	/** Every Portable Text field's editor, by field slug, for editorial comments. */
	const [editorialEditors, setEditorialEditors] = React.useState<ReadonlyMap<string, Editor>>(
		() => new Map(),
	);
	const editorReadyCallbacks = React.useRef(new Map<string, (editor: Editor | null) => void>());
	const editorReadyFor = React.useCallback((name: string, isDocumentBody: boolean) => {
		const key = `${name}:${isDocumentBody}`;
		let callback = editorReadyCallbacks.current.get(key);
		if (!callback) {
			callback = (editor) => {
				if (isDocumentBody) setPortableTextEditor(editor);
				setEditorialEditors((current) => {
					if ((current.get(name) ?? null) === editor) return current;
					const next = new Map(current);
					if (editor) next.set(name, editor);
					else next.delete(name);
					return next;
				});
			};
			editorReadyCallbacks.current.set(key, callback);
		}
		return callback;
	}, []);

	// Block sidebar state – when a block (e.g. image) requests sidebar space, this holds
	// the panel data. When non-null the sidebar shows the block panel instead of the
	// default content settings sections.
	const [blockSidebarPanel, setBlockSidebarPanel] = React.useState<BlockSidebarPanel | null>(null);
	const canComment = !isNew && !!item && (currentUser?.role ?? 0) >= EDITORIAL_COMMENT_MIN_ROLE;
	const [commentsOpen, setCommentsOpen] = React.useState(Boolean(initialThreadId));
	const threadLink = initialThreadId ? `${editorIdentity}:${initialThreadId}` : null;
	const [shownThreadLink, setShownThreadLink] = React.useState(threadLink);
	if (shownThreadLink !== threadLink) {
		setShownThreadLink(threadLink);
		if (threadLink) setCommentsOpen(true);
	}
	const roomForMarginAndSettings = useMediaQuery(MARGIN_AND_SETTINGS_QUERY);
	const closeComments = React.useCallback(() => setCommentsOpen(false), []);

	const handleBlockSidebarOpen = useStableCallback((panel: BlockSidebarPanel) => {
		setBlockSidebarPanel((previous) => {
			if (previous && previous !== panel) previous.onClose();
			return panel;
		});
		if (!roomForMarginAndSettings) setCommentsOpen(false);
	});

	const handleBlockSidebarClose = React.useCallback(() => {
		setBlockSidebarPanel((previous) => {
			previous?.onClose();
			return null;
		});
	}, []);
	// Several rich text editors share the sidebar, so an editor may only close its own panel.
	const closeBlockSidebarPanel = React.useCallback((panel: BlockSidebarPanel) => {
		setBlockSidebarPanel((previous) => {
			if (previous !== panel) return previous;
			previous.onClose();
			return null;
		});
	}, []);
	const settingsPanel = useSettingsPanel({
		panelId: settingsPanelId,
		side: panelSide,
		isBelowLg,
		blockPanel: blockSidebarPanel,
		closeBlockPanel: handleBlockSidebarClose,
		yieldTo: canComment && commentsOpen && !roomForMarginAndSettings ? closeComments : null,
	});

	const [settingsOpenToken, setSettingsOpenToken] = React.useState(0);
	const handleSettingsOpenComplete = useStableCallback((open: boolean) => {
		settingsPanel.onOpenChangeComplete(open);
		if (open) setSettingsOpenToken((token) => token + 1);
	});
	const revealSettings = useStableCallback(() => {
		handleBlockSidebarClose();
		if (!isBelowLg) settingsPanel.reveal();
	});

	const manifestLayout = manifest?.collections[collection]?.resolvedEditorLayout;
	const layout = React.useMemo(
		() =>
			manifestLayout
				? completeEditorLayout(manifestLayout, Object.keys(fields))
				: formEditorLayout(Object.keys(fields)),
		[manifestLayout, fields],
	);
	const bodyField =
		layout.body && fields[layout.body]?.kind === "portableText" ? layout.body : null;
	const layoutSections = React.useMemo(() => panelSections(layout), [layout]);
	const layoutSectionOrder = React.useMemo(
		() => arrangeEditor(layoutSections, adminLayout ?? EMPTY_LIST_LAYOUT).map((row) => row.id),
		[layoutSections, adminLayout],
	);
	const fieldOrder = React.useMemo(
		() => editorFieldOrder(layout, layoutSectionOrder),
		[layout, layoutSectionOrder],
	);
	/** Settings panel sections a reveal showed, which stay on screen until the entry closes. */
	const [revealedSections, setRevealedSections] = React.useState<{
		entry: string;
		ids: ReadonlySet<string>;
	}>({ entry: editorIdentity, ids: new Set() });
	const shownSections = React.useMemo(() => {
		const shown = new Set(revealedSections.entry === editorIdentity ? revealedSections.ids : []);
		for (const section of layoutSections) {
			if (section.fields.some((name) => fields[name]?.required)) shown.add(section.id);
		}
		return shown;
	}, [revealedSections, editorIdentity, layoutSections, fields]);
	const [revealRequest, setRevealRequest] = React.useState<RevealRequest | null>(null);
	const panelReveal = React.useMemo(
		() =>
			revealRequest?.section
				? { section: revealRequest.section, token: revealRequest.token }
				: null,
		[revealRequest],
	);
	const requestReveal = useStableCallback(
		(
			target: RevealRequest["target"],
			section: string | null,
			options: { focus?: boolean; onFocused?: () => void } = {},
		) => {
			if (section) {
				setRevealedSections((current) => {
					const ids = current.entry === editorIdentity ? current.ids : new Set<string>();
					return ids.has(section)
						? current
						: { entry: editorIdentity, ids: new Set([...ids, section]) };
				});
			}
			setRevealRequest((current) => ({
				target,
				section,
				token: (current?.token ?? 0) + 1,
				focus: options.focus ?? true,
				onFocused: options.onFocused,
			}));
		},
	);
	/**
	 * Shows a field wherever the layout puts it, or a settings panel control by its alias, and
	 * focuses it. A field in the settings panel opens the panel, or the sheet below lg, and its
	 * section even if the user hid it. False when nothing has that name.
	 */
	const revealField = useStableCallback(
		(name: string, options: { focus?: boolean; onFocused?: () => void } = {}): boolean => {
			const target = resolveRevealTarget(name, layout, fields);
			if (!target) return false;
			requestReveal(target, revealSection(target), options);
			return true;
		},
	);
	/** The `?field=` link this entry has revealed, which it reveals once. */
	const revealedLinkRef = React.useRef<string | null>(null);
	React.useEffect(() => {
		if (!focusField) {
			revealedLinkRef.current = null;
			return;
		}
		if (fieldsLoading) return;
		const link = `${editorIdentity}:${focusField}`;
		if (revealedLinkRef.current === link) return;
		// A blocks field reveals and focuses its own nested controls after mounting them.
		const root = focusField.split(".")[0] ?? focusField;
		if (focusField.includes(".") && fields[root]?.kind === "blocks") return;
		revealedLinkRef.current = link;
		revealField(focusField, { onFocused: onFieldFocused });
	}, [focusField, fieldsLoading, editorIdentity, fields, revealField, onFieldFocused]);

	// Autosave with debounce
	// Track pending autosave to cancel on manual save
	const autosaveTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Sends the scheduled autosave; set while one is pending. */
	const runAutosaveRef = React.useRef<(() => void) | null>(null);
	/** The last save sent, autosave or manual, until it settles. */
	const saveInFlightRef = React.useRef<Promise<unknown> | null>(null);
	const trackSaveInFlight = React.useCallback((saved: Promise<unknown>) => {
		saveInFlightRef.current = saved;
		const settle = () => {
			if (saveInFlightRef.current === saved) saveInFlightRef.current = null;
		};
		void saved.then(settle, settle);
	}, []);
	const flushPendingAutosave = React.useCallback(() => {
		const runAutosave = runAutosaveRef.current;
		if (!autosaveTimeoutRef.current || !runAutosave) return;
		clearTimeout(autosaveTimeoutRef.current);
		runAutosave();
	}, []);

	const titleField = manifest?.collections[collection]?.titleField;
	const documentTitleField = titleField ?? (fields.title?.kind === "string" ? "title" : undefined);
	const canvasRef = React.useRef<HTMLDivElement>(null);
	// The fields' height in the room, which their loading state keeps through a reset, so the
	// canvas keeps its scroll position. A layout effect, so the observer stops before it can
	// see the loading state's height.
	const fieldsRef = React.useRef<HTMLDivElement>(null);
	const roomFieldsHeightRef = React.useRef<number | null>(null);
	React.useLayoutEffect(() => {
		const element = fieldsRef.current;
		if (!room || !element) return;
		const observer = new ResizeObserver(() => {
			roomFieldsHeightRef.current = element.offsetHeight;
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [room]);
	const settingsButtonRef = React.useRef<HTMLButtonElement>(null);
	// Kept here because the panel mounts again when the screen gets narrow enough for the sheet.
	const [settingsTab, setSettingsTab] = useSettingsTab(editorIdentity, panelReveal);
	const [shownSettingsTab, setShownSettingsTab] = React.useState<EditorTabId>("details");
	const listVisible =
		settingsPanel.listVisible && shownSettingsTab === "revisions" && blockSidebarPanel === null;
	const focusAfterRevisionView = React.useCallback(() => {
		// Focusing a text field on a phone would open the keyboard. The Settings button may have
		// scrolled away with the editor bar, and the page stays where the writer left it.
		if (isBelowLg) settingsButtonRef.current?.focus({ preventScroll: true });
		else portableTextEditor?.commands.focus(null, { scrollIntoView: false });
	}, [isBelowLg, portableTextEditor]);
	/** The fields in the order the editor shows them, which the revision view lists them in. */
	const fieldsInEditorOrder = React.useMemo(
		() => orderedFields(fields, fieldOrder),
		[fields, fieldOrder],
	);
	const revisionView = useRevisionView({
		collection,
		entryId: item?.id,
		locale: item?.locale,
		enabled: supportsRevisions && !isNew && Boolean(item),
		draftRevisionId: item?.draftRevisionId,
		liveRevisionId: item?.liveRevisionId,
		fields: fieldsInEditorOrder,
		titleField: documentTitleField,
		listVisible,
		canvasRef,
		onEnter: () => {
			flushPendingAutosave();
			handleBlockSidebarClose();
		},
		onFocusFallback: focusAfterRevisionView,
	});
	const isViewing = revisionView.viewingId !== null;
	const isViewingRef = React.useRef(isViewing);
	isViewingRef.current = isViewing;
	/** Advanced to remount the field editors after a restore, since the rich text editor reads its value once. */
	const [fieldsGeneration, setFieldsGeneration] = React.useState(0);
	/** Advanced per field to remount an editor that reads its value once when the form takes a new value for it. */
	const [fieldGenerations, setFieldGenerations] = React.useState<Record<string, number>>({});

	const handleBlockSidebarDelete = React.useCallback(() => {
		blockSidebarPanel?.onDelete();
		setBlockSidebarPanel(null);
	}, [blockSidebarPanel]);

	const handleSeoChange = React.useCallback(
		(seo: ContentSeoInput) => onSeoChange?.(seo),
		[onSeoChange],
	);

	// Track the last saved state to determine if dirty
	const [lastSavedData, setLastSavedData] = React.useState<string>(
		serializeEditorState({
			data: item?.data || {},
			slug: item?.slug || "",
			bylines: resolvedItemBylines.explicitCredits,
		}),
	);
	const pendingAutosaveStateRef = React.useRef<string | null>(null);
	/** The same payload including its selections — what a rejection is keyed by. */
	const pendingAutosaveKeyRef = React.useRef<string | null>(null);
	/** The key of the payload most recently saved. */
	const savedSaveKeyRef = React.useRef<string | null>(null);
	/** The key of the payload most recently sent by any save. */
	const sentSaveKeyRef = React.useRef<string | null>(null);
	/** Counts entry switches, a switch back to the same entry included: each one reloads the form. */
	const entrySwitchesRef = React.useRef(0);
	/** The entry switch count when the last autosave was sent. */
	const autosaveSwitchesRef = React.useRef(0);
	/** The patch count when the pending autosave was sent. */
	const pendingAutosavePatchesRef = React.useRef<number | null>(null);
	const [rejectedAutosaveState, setRejectedAutosaveState] = React.useState<string | null>(null);
	const [isPublishing, setIsPublishing] = React.useState(false);
	// Set once the editor has tried to save or publish, so required file, image
	// and reference fields stay quiet until then.
	const [saveAttempted, setSaveAttempted] = React.useState(false);
	const isPublishingRef = React.useRef(false);

	// Synchronously reset form state when the underlying item changes (e.g. a
	// translation switch where TanStack Router keeps ContentEditor mounted but
	// swaps `item` for a different id). The post-render useEffect below also
	// syncs item -> formData, but it runs *after* the first render with the new
	// item, leaving children (notably PortableTextEditor, which freezes its
	// initial content on mount) one render behind. This is the React-recommended
	// "store info from previous renders" idiom -- see
	// https://react.dev/reference/react/useState#storing-information-from-previous-renders
	//
	// We also reset lastSavedData here (not just in the post-render effect) so
	// that isDirty stays false through the switch -- otherwise SaveButton would
	// briefly flip from "Saved" -> "Save" -> "Saved" within a single tick.
	const [previousEditorIdentity, setPreviousEditorIdentity] = React.useState(editorIdentity);
	if (item && editorIdentity !== previousEditorIdentity) {
		setPreviousEditorIdentity(editorIdentity);
		setFormData(item.data);
		setSlug(item.slug || "");
		setSlugTouched(!!item.slug);
		setStatus(item.status);
		const nextBylines = resolveEditorBylines(item).explicitCredits;
		setInternalBylines(nextBylines);
		setLastSavedData(
			serializeEditorState({
				data: item.data,
				slug: item.slug || "",
				bylines: nextBylines,
			}),
		);
		pendingAutosaveStateRef.current = null;
		pendingAutosaveKeyRef.current = null;
		pendingAutosaveReferencesRef.current = null;
		pendingAutosavePatchesRef.current = null;
		savedSaveKeyRef.current = null;
		sentSaveKeyRef.current = null;
		saveInFlightRef.current = null;
		entrySwitchesRef.current++;
		// A late save from the previous entry can't then count as saving a newer patch.
		keptPatchCountRef.current = patchCountRef.current;
		setReferenceState(seedReferenceState(item));
		setRejectedAutosaveState(null);
		setSaveAttempted(false);
		setBylinesTouched(false);
	}

	const entrySwitches = entrySwitchesRef.current;
	/** The SEO title and description for the shown entry, which outlive SeoPanel. */
	const seoTextBridge = React.useMemo(() => createSeoTextBridge(item?.seo), [entrySwitches]);
	const savedSeoTitle = item?.seo?.title ?? "";
	const savedSeoDescription = item?.seo?.description ?? "";
	React.useEffect(() => {
		adoptSavedSeoText(seoTextBridge, { title: savedSeoTitle, description: savedSeoDescription });
	}, [savedSeoDescription, savedSeoTitle, seoTextBridge]);
	const seoAvailable = hasSeo && !isNew && Boolean(onSeoChange);

	// A room's document replaces the form's fields, but bylines and references stay outside it.
	// Their unsaved changes from the form become this tab's changes in the room, which saves them
	// on top of the entry's lists. Runs before the item effect below, which would adopt those lists.
	const lastSavedDataRef = React.useRef(lastSavedData);
	lastSavedDataRef.current = lastSavedData;
	const formHeldFieldsRef = React.useRef(!room && !fieldsLoading);
	React.useEffect(() => {
		const fromForm = formHeldFieldsRef.current;
		formHeldFieldsRef.current = !room && !fieldsLoading;
		if (!room || !fromForm) return;
		// The room's document replaces the form's values, so the form's patches are no longer its to save.
		keptPatchCountRef.current = patchCountRef.current;
		const savers = outsideListSavers();
		const { bylines: savedBylines } = JSON.parse(lastSavedDataRef.current) as {
			bylines: BylineCreditInput[];
		};
		if (
			bylinesTouchedRef.current &&
			JSON.stringify(savedBylines) !== JSON.stringify(internalBylinesRef.current)
		) {
			savers.bylines.change(savedBylines);
		} else {
			// A form save leaves this set, which in a room means a change that isn't saved yet.
			setBylinesTouched(false);
		}
		for (const [fieldSlug, state] of Object.entries(referenceStateRef.current)) {
			if (!sameReferenceIds(state.baseline, state.current)) {
				savers.reference(fieldSlug).change(state.baseline);
			}
		}
	}, [room, fieldsLoading, outsideListSavers]);

	// Update form and last saved state when item changes (e.g., after save or restore)
	// Stringify the data for comparison since objects are compared by reference
	const itemDataString = React.useMemo(() => (item ? JSON.stringify(item.data) : ""), [item?.data]);
	const itemBylinesString = React.useMemo(
		() => (item ? JSON.stringify(item.bylines ?? []) : ""),
		[item?.bylines],
	);
	const autosaveCompletionTokenRef = React.useRef(autosaveCompletionToken ?? 0);
	const itemResetTokenRef = React.useRef(itemResetToken);
	const onItemAppliedRef = React.useRef(onItemApplied);
	onItemAppliedRef.current = onItemApplied;
	React.useEffect(() => {
		if (item) {
			const nextBylines = resolveEditorBylines(item).explicitCredits;
			const previousAutosaveToken = autosaveCompletionTokenRef.current;
			// An autosave sent before an entry switch lands like any other read: the switch
			// reloaded the form it was sent from.
			const autosaveJustCompleted =
				(autosaveCompletionToken ?? 0) > 0 &&
				(autosaveCompletionToken ?? 0) !== previousAutosaveToken &&
				autosaveSwitchesRef.current === entrySwitchesRef.current;
			autosaveCompletionTokenRef.current = autosaveCompletionToken ?? 0;
			const itemReset = itemResetToken > 0 && itemResetToken !== itemResetTokenRef.current;
			itemResetTokenRef.current = itemResetToken;
			const discarded = itemReset && itemResetDiscards;
			// A restore replaces the form whatever it holds, once the item carries the restored draft.
			const restored = revisionView.isRestoreArrival(item.draftRevisionId, itemReset);
			setStatus(item.status);
			// The room's document owns the field values, and adopting them would remount bound editors.
			if (room) {
				// The entry's lists, with this tab's unsaved change to each on top.
				const savers = outsideListSavers();
				const bylines = [...savers.bylines.adopt(nextBylines, internalBylinesRef.current)];
				internalBylinesRef.current = bylines;
				setInternalBylines(bylines);
				if (item.references) {
					const seeded = seedReferenceState(item);
					for (const [fieldSlug, latest] of Object.entries(seeded)) {
						const shown = referenceStateRef.current[fieldSlug];
						if (!shown) continue;
						const saver = savers.references.get(fieldSlug);
						if (saver?.unsent) {
							const current = saver.adopt(latest.current, shown.current, !latest.nextCursor);
							seeded[fieldSlug] = { ...latest, current: [...current] };
						} else if (latest.nextCursor && !shown.nextCursor && !shown.loading) {
							// Every page is shown, so it stays until every page of the entry's latest is read.
							seeded[fieldSlug] = shown;
							readReferencePages(fieldSlug, item.references[fieldSlug], latest, shown);
						}
					}
					referenceStateRef.current = seeded;
					setReferenceState(seeded);
				}
				if (restored) revisionView.completeRestore();
				return;
			}
			// Background reads cannot replace the copy the writer has edited or its baseline.
			if (isDirtyRef.current && !itemReset && !autosaveJustCompleted && !restored) return;
			editorGenerationRef.current++;

			// When an autosave resolves, the server payload is a snapshot from the
			// moment the request was sent. Writing it back into formData would
			// clobber edits made while the request was in flight, including nested
			// repeater sub-fields. The pending autosave effect handles lastSavedData.
			// While the notice is up the writer still has to choose between their copy
			// and the newer version, so a refetch must not put the newer one into the
			// form under them.
			if (
				restored ||
				(!isPublishingRef.current && !autosaveJustCompleted && !hasSaveConflictRef.current)
			) {
				const saved =
					itemReset && !discarded && !restored
						? (JSON.parse(lastSavedData) as {
								data: Record<string, unknown>;
								slug: string;
								bylines: BylineCreditInput[];
							})
						: undefined;
				// A save's reload can arrive behind edits made after the save went out. They stay in
				// the form, so the next save sends them under the revision they were made on.
				const keepEdits = (current: Record<string, unknown>) => {
					let next = item.data;
					if (!saved) return next;
					for (const name of changedFields(fields, saved.data, current)) {
						next = { ...next, [name]: current[name] };
					}
					return next;
				};
				const keepSlug = saved !== undefined && slugRef.current !== saved.slug;
				const replaced = changedReadOnceFields(
					fields,
					formDataRef.current,
					keepEdits(formDataRef.current),
				);
				if (restored || replaced.length > 0) {
					// An open block panel acts on an editor this replaces.
					handleBlockSidebarClose();
				}
				if (discarded || restored) keptPatchCountRef.current = patchCountRef.current;
				if (restored) {
					setFieldsGeneration((generation) => generation + 1);
				} else if (replaced.length > 0) {
					setFieldGenerations((generations) => {
						const next = { ...generations };
						for (const name of replaced) next[name] = (next[name] ?? 0) + 1;
						return next;
					});
				}
				// An edit can still be waiting to render, so the kept edits come from the latest form.
				setFormData(keepEdits);
				if (!keepSlug) {
					setSlug(item.slug || "");
					setSlugTouched(!!item.slug);
				}
				// Bylines a room saved or took in differ from the form's saved copy too.
				const keepBylines =
					saved !== undefined &&
					bylinesTouchedRef.current &&
					JSON.stringify(internalBylinesRef.current) !== JSON.stringify(saved.bylines);
				if (!keepBylines) {
					setInternalBylines(nextBylines);
					setBylinesTouched(false);
				}
				// Retained edits still belong to the saved version, not this newer read.
				if (!keepSlug && !keepBylines && keepEdits(formDataRef.current) === item.data) {
					onItemAppliedRef.current?.(item);
				}
			}
			setLastSavedData(
				serializeEditorState({
					data: item.data,
					slug: item.slug || "",
					bylines: nextBylines,
				}),
			);
			if (!autosaveJustCompleted || restored) {
				pendingAutosaveStateRef.current = null;
				pendingAutosaveKeyRef.current = null;
				pendingAutosavePatchesRef.current = null;
				savedSaveKeyRef.current = null;
				setRejectedAutosaveState(null);
			}
			// Re-seed only from an item read with its references. An item without them
			// is waiting on a refetch, and an autosave's item holds the selection as it
			// was sent, so re-seeding from either would drop what the editor holds. The
			// autosave baseline reset instead runs off `autosaveCompletionToken` below.
			if (item.references && (!autosaveJustCompleted || restored)) {
				setReferenceState(seedReferenceState(item));
				pendingAutosaveReferencesRef.current = null;
			}
			if (restored) revisionView.completeRestore();
		}
	}, [
		item?.updatedAt,
		itemDataString,
		itemBylinesString,
		item?.slug,
		item?.status,
		item?.references,
		item?.draftRevisionId,
		autosaveCompletionToken,
		itemResetToken,
		editorIdentity,
	]);

	const activeBylines = isNew ? (selectedBylines ?? []) : internalBylines;
	const unsupportedPortableTextMarks = React.useMemo(() => {
		const unsupported = new Set<string>();
		// A room never initializes with marks the editor can't represent.
		if (room) return [];
		for (const [name, field] of Object.entries(fields)) {
			if (field.kind !== "portableText" || field.widget) continue;
			const value = formData[name];
			if (!Array.isArray(value)) continue;
			for (const mark of findUnsupportedPortableTextMarks(value)) {
				unsupported.add(mark);
			}
		}
		return [...unsupported].toSorted();
	}, [fields, formData, room]);
	const hasUnsupportedPortableTextMarks = unsupportedPortableTextMarks.length > 0;

	// Check if form has unsaved changes
	const currentData = React.useMemo(
		() =>
			serializeEditorState({
				data: formData,
				slug,
				bylines: activeBylines,
			}),
		[formData, slug, activeBylines],
	);
	// References live outside `serializeEditorState` — they carry their own
	// baseline/current diff (order-sensitive id lists).
	const referencesDirty = React.useMemo(
		() => Object.values(referenceState).some((s) => !sameReferenceIds(s.baseline, s.current)),
		[referenceState],
	);
	// A patch can write the values the form already holds, and still counts as an edit to save.
	const hasUnsavedPatch = patchCountRef.current > keptPatchCountRef.current;
	const formIsDirty = isNew || hasUnsavedPatch || currentData !== lastSavedData || referencesDirty;
	const roomSaveState = useRoomSaveState(room);
	// In a room, "Saved" means a checkpoint holds this tab's last edit.
	const isDirty = roomSaveState ? !roomSaveState.covered : formIsDirty;
	// Edits from before joining that no recovery revision holds are lost on leaving too.
	const editsNotKept = unkeptEdits;
	const editsNotKeptRef = React.useRef(editsNotKept);
	editsNotKeptRef.current = editsNotKept;
	const outsideListsUnsent = Boolean(room) && currentListSavers().some((saver) => saver.unsent);
	const readRoomUnsaved = React.useCallback(
		() =>
			editsNotKeptRef.current ||
			!room?.getSaveState().covered ||
			currentListSavers().some((saver) => saver.unsent),
		[room, currentListSavers],
	);
	const showsTermsSaving = useDebouncedValue(termsUnsent, SHOW_SAVING_AFTER_MS) && termsUnsent;
	// A new entry is always "dirty" so it can be saved, but one nobody has
	// touched has nothing to lose on leaving.
	const [newEntryInitialState] = React.useState(currentData);

	const editorialEntry = React.useMemo(
		() =>
			canComment && item ? { collection, id: item.id, locale: entryLocale ?? undefined } : null,
		[canComment, collection, item?.id, entryLocale],
	);
	const editorial = useEditorialComments({
		entry: editorialEntry,
		editors: editorialEditors,
		rev: item?._rev,
		isDirty,
		open: commentsOpen,
		canEdit: !readOnly,
		initialThreadId,
	});
	const showComments = canComment && commentsOpen;
	const showMargin = showComments && !isBelowLg && !isViewing;
	const startEditorialComment = editorial.startComment;
	const openEditorialThread = React.useCallback(
		(threadId: string) => {
			setCommentsOpen(true);
			editorial.setActiveThreadId(threadId);
		},
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- setActiveThreadId is a stable state setter
		[],
	);
	const setActiveEditorialThread = editorial.setActiveThreadId;
	const editorialBridges = React.useMemo(() => {
		const bridges = new Map<string, PortableTextEditorProps["editorialComments"]>();
		if (!canComment) return bridges;
		for (const [name, field] of Object.entries(fields)) {
			if (field.kind !== "portableText") continue;
			bridges.set(name, {
				onComment: () => {
					setCommentsOpen(true);
					startEditorialComment(name);
				},
				onActivate: openEditorialThread,
				onDeactivate: () => setActiveEditorialThread(null),
			});
		}
		return bridges;
	}, [canComment, fields, startEditorialComment, openEditorialThread, setActiveEditorialThread]);
	const setEditorialDraft = editorial.setDraft;
	const startFieldComment = React.useCallback(
		(field: string) => {
			setCommentsOpen(true);
			editorial.setActiveThreadId(null);
			setEditorialDraft({ anchor: { type: "field", field }, range: null });
		},
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- setActiveThreadId is a stable state setter
		[setEditorialDraft],
	);
	const fieldThreads = React.useMemo(
		() => fieldThreadsByName(editorial.threads),
		[editorial.threads],
	);
	const fieldLabels = React.useMemo(
		() =>
			Object.fromEntries(
				Object.entries(fields).map(([name, field]) => [name, field.label ?? name]),
			),
		[fields],
	);
	const hasNewTerms =
		newEntryTaxonomies.entry === editorIdentity && newEntryTaxonomies.withTerms.length > 0;
	const hasUnsavedNewEntry =
		Boolean(isNew) && (hasNewTerms || referencesDirty || currentData !== newEntryInitialState);
	const isDirtyRef = React.useRef(isDirty);
	isDirtyRef.current = isDirty;
	const onDirtyChangeRef = React.useRef(onDirtyChange);
	onDirtyChangeRef.current = onDirtyChange;
	const markDirty = React.useCallback(() => {
		isDirtyRef.current = true;
		onDirtyChangeRef.current?.(true);
	}, []);
	// Report both directions so the page never has to guess, but emit the
	// dirty=true signal synchronously from every editing event path. That
	// keeps a background refetch from adopting a newer write token while the
	// editor already has unsaved local changes.
	React.useEffect(() => {
		onDirtyChangeRef.current?.(isDirty);
	}, [isDirty]);

	const handleBylinesChange = React.useCallback(
		(next: BylineCreditInput[]) => {
			if (room) {
				const before = internalBylinesRef.current;
				internalBylinesRef.current = next;
				setInternalBylines(next);
				setBylinesTouched(true);
				outsideListSavers().bylines.change(before);
				return;
			}
			editorGenerationRef.current++;
			markDirty();
			setBylinesTouched(true);
			if (isNew) {
				onBylinesChange?.(next);
				return;
			}
			setInternalBylines(next);
			onBylinesChange?.(next);
		},
		[isNew, onBylinesChange, markDirty, room, outsideListSavers],
	);

	const saveFeedbackActive = isSaveFeedbackActive ?? isSaving;
	const autosaveFeedbackActive = isAutosaveFeedbackActive ?? isAutosaving;
	// Read at call time, not captured: a control that has not re-rendered since the
	// last autosave settled would otherwise flush a payload that is already saved.
	const hasPendingSaveRef = React.useRef(false);
	hasPendingSaveRef.current = Boolean(formIsDirty || saveFeedbackActive || autosaveFeedbackActive);
	const hasSaveConflictRef = React.useRef(false);
	hasSaveConflictRef.current = Boolean(hasSaveConflict);
	const currentSaveKey = React.useMemo(
		() => autosavePayloadKey(currentData, buildReferencesPayload(referenceState)),
		[currentData, referenceState],
	);
	const leaveStateRef = React.useRef({
		saveKey: "",
		dirty: false,
		saveInFlight: false,
		autosaveFailed: false,
	});
	leaveStateRef.current = {
		saveKey: currentSaveKey,
		dirty: isDirty,
		saveInFlight: Boolean(isPublishing || saveFeedbackActive || autosaveFeedbackActive),
		autosaveFailed: Boolean(hasAutosaveError),
	};
	/**
	 * Runs when a link leaves a saved entry: sends a pending autosave now and
	 * reports whether the edits are saved or a save on its way carries all of them.
	 */
	const saveBeforeLeaving = React.useCallback((): boolean | Promise<boolean> => {
		if (editsNotKeptRef.current) return false;
		// The room saves 2 s after the last update, so waiting a little usually saves the edits.
		if (room) {
			// A byline or reference change whose save failed gets one more try on the way out.
			const lists = currentListSavers();
			for (const saver of lists) saver.retry();
			return Promise.all([
				coveredWithin(room, ROOM_LEAVE_WAIT_MS),
				...lists.map((saver) => settledWithin(saver, ROOM_LEAVE_WAIT_MS)),
			]).then((done) => done.every(Boolean));
		}
		const { saveKey, dirty, saveInFlight, autosaveFailed } = leaveStateRef.current;
		// The guard unsubscribes in an effect, and a save can land before the next render.
		if (!dirty || savedSaveKeyRef.current === saveKey) return true;
		if (!autosaveFailed) flushPendingAutosave();
		// No render has shown a just-flushed autosave in flight yet.
		const autosaveSent = !autosaveFailed && pendingAutosaveKeyRef.current === saveKey;
		return autosaveSent || (saveInFlight && sentSaveKeyRef.current === saveKey);
	}, [flushPendingAutosave, room, currentListSavers]);
	const isContentOperationPending = Boolean(isSaving);
	// Fields that wait for the entry's content still hold the values the page loaded with.
	const isContentSaveBlocked =
		isContentOperationPending ||
		hasUnsupportedPortableTextMarks ||
		readOnly ||
		isViewing ||
		roomBlocked ||
		fieldsLoading;

	// Phones have no room for Save draft in the editor bar.
	const savesFromSheet = Boolean(
		isBelowLg && !room && !isNew && supportsDrafts && supportsRevisions && onAutosave && onSave,
	);
	const sheetSaveButton = React.useMemo(
		() =>
			savesFromSheet && (
				<div className="px-4 pb-3 sm:hidden">
					<Button
						type="submit"
						variant="secondary"
						className="w-full"
						icon={<FloppyDisk />}
						loading={Boolean(saveFeedbackActive)}
						disabled={isContentSaveBlocked || autosaveFeedbackActive}
						data-keep-mobile-sidebar-open=""
					>
						{t`Save draft`}
					</Button>
				</div>
			),
		[savesFromSheet, saveFeedbackActive, isContentSaveBlocked, autosaveFeedbackActive, t],
	);

	// Replace a reference field's staged current selection (add/remove/reorder).
	// Upserts the field so one with no hydrated rows can take its first pick.
	// In a room, a selection saves at once.
	const handleReferenceCurrentChange = React.useCallback(
		(fieldSlug: string, rows: ReferenceEntryRow[]) => {
			const update = (prev: Record<string, ReferenceGroupState>) => {
				const existing = prev[fieldSlug];
				return {
					...prev,
					[fieldSlug]: existing
						? { ...existing, current: rows }
						: { baseline: [], current: rows, loading: false },
				};
			};
			if (room) {
				const before = referenceStateRef.current[fieldSlug]?.current ?? [];
				referenceStateRef.current = update(referenceStateRef.current);
				outsideListSavers().reference(fieldSlug).change(before);
			} else {
				markDirty();
			}
			setReferenceState(update);
		},
		[markDirty, room, outsideListSavers],
	);

	// Page the rest of a field's hydrated set. The full set must be loaded before
	// reorder/remove so a save never emits a partial (truncating) list.
	//
	// State is keyed by field slug, the key the entry API takes a selection under,
	// while the paging routes address the relation — so the relation and the side
	// the field views come from the field descriptor.
	const handleLoadMoreReferences = React.useCallback(
		async (group: string) => {
			if (!item?.id) return;
			const st = referenceStateRef.current[group];
			if (!st || !st.nextCursor || st.loading) return;
			const validation = fields[group]?.validation;
			const relation = typeof validation?.relation === "string" ? validation.relation : undefined;
			if (!relation) return;
			const onChildSide = validation?.relationSide === "child";
			const cursor = st.nextCursor;
			setReferenceState((prev) => {
				const cur = prev[group];
				return cur ? { ...prev, [group]: { ...cur, loading: true } } : prev;
			});
			try {
				const res = onChildSide
					? await fetchReferenceParents(collection, item.id, relation, { cursor }).then((page) => ({
							children: page.parents,
							nextCursor: page.nextCursor,
						}))
					: await fetchReferenceChildren(collection, item.id, relation, { cursor });
				const rows: ReferenceEntryRow[] = res.children.map((c) => ({
					id: c.id,
					slug: c.slug,
					title: c.title ?? undefined,
					locale: c.locale,
					translationGroup: c.translationGroup,
				}));
				setReferenceState((prev) => {
					const cur = prev[group];
					if (!cur) return prev;
					// Loading appends to the baseline. If the user hasn't diverged yet
					// (current === baseline), mirror the append into current too so the
					// newly loaded rows appear without registering as an edit.
					const unedited = sameReferenceIds(cur.baseline, cur.current);
					const seen = new Set(cur.baseline.map((r) => r.id));
					const nextBaseline = [...cur.baseline, ...rows.filter((r) => !seen.has(r.id))];
					return {
						...prev,
						[group]: {
							baseline: nextBaseline,
							current: unedited ? nextBaseline : cur.current,
							nextCursor: res.nextCursor,
							loading: false,
						},
					};
				});
			} catch {
				setReferenceState((prev) => {
					const cur = prev[group];
					// Flag the failure so the auto-page effect stops retrying — clearing
					// only `loading` would leave `nextCursor` set and spin the request.
					return cur ? { ...prev, [group]: { ...cur, loading: false, error: true } } : prev;
				});
			}
		},
		[collection, item?.id, fields],
	);

	// Clearing the flag is the whole retry: the auto-page effect gates on it and
	// re-fires against the unchanged `nextCursor`.
	const handleRetryReferences = React.useCallback((group: string) => {
		setReferenceState((prev) => {
			const cur = prev[group];
			return cur ? { ...prev, [group]: { ...cur, error: false } } : prev;
		});
	}, []);

	const formDataRef = React.useRef(formData);
	formDataRef.current = formData;
	const slugRef = React.useRef(slug);
	slugRef.current = slug;
	React.useImperativeHandle(
		readFormRef,
		() => () => ({ data: formDataRef.current, slug: slugRef.current || null }),
		[],
	);
	const editorContextRef = React.useRef({
		collection,
		entryId: item?.id ?? null,
		locale: item?.locale ?? entryLocale ?? null,
		baseRevision: item?._rev ?? null,
	});
	editorContextRef.current = {
		collection,
		entryId: item?.id ?? null,
		locale: item?.locale ?? entryLocale ?? null,
		baseRevision: item?._rev ?? null,
	};

	// A plugin's response names its capture by invocation ID.
	const roomDraftCapturesRef = React.useRef(new Map<string, DraftCapture>());
	const captureEditorDraft = React.useCallback(
		(access: EditorDraftAccessDeclaration): BrowserEditorDraftRequest | null => {
			const context = editorContextRef.current;
			if (room) {
				const capture = room.captureDraft(selectEditorDraftFields(access.read, fields));
				const baseRevision = capture.rev ?? context.baseRevision;
				if (!context.entryId || !baseRevision) return null;
				const invocationId = crypto.randomUUID();
				const captures = roomDraftCapturesRef.current;
				captures.set(invocationId, capture);
				for (const oldest of captures.keys()) {
					if (captures.size <= ROOM_DRAFT_CAPTURES_KEPT) break;
					captures.delete(oldest);
				}
				return {
					collection: context.collection,
					entryId: context.entryId,
					locale: context.locale,
					baseRevision,
					generation: capture.sequence,
					invocationId,
					fields: capture.values,
				};
			}
			if (!context.entryId || !context.baseRevision) return null;
			const selected = selectEditorDraftFields(access.read, fields);
			const values: Record<string, unknown> = {};
			for (const field of selected) values[field] = formDataRef.current[field];
			return {
				collection: context.collection,
				entryId: context.entryId,
				locale: context.locale,
				baseRevision: context.baseRevision,
				generation: editorGenerationRef.current,
				invocationId: crypto.randomUUID(),
				fields: values,
			};
		},
		[fields, room],
	);

	const editorDraftResponseIsCurrent = React.useCallback(
		(access: EditorDraftAccessDeclaration, response: EditorDraftResponse): boolean => {
			const context = editorContextRef.current;
			const receipt = response.editorInvocation;
			if (!receipt || receipt.entryId !== context.entryId || receipt.locale !== context.locale) {
				return false;
			}
			if (room) {
				// Room saves change `_rev` every few seconds, so only a later edit to a field the
				// patch changes makes it stale.
				const capture = roomDraftCapturesRef.current.get(receipt.invocationId);
				const patched = response.patch?.operations.map((operation) => operation.field) ?? [];
				if (!capture || room.changedSince(capture, patched)) return false;
			} else if (
				receipt.baseRevision !== context.baseRevision ||
				receipt.generation !== editorGenerationRef.current
			) {
				return false;
			}
			if (!response.patch) return true;
			const allowed = new Set(selectEditorDraftFields(access.patch, fields));
			const definitions = new Map(receipt.fieldDefinitions.map((field) => [field.slug, field]));
			return response.patch.operations.every(
				(operation) =>
					allowed.has(operation.field) &&
					editorFieldMatchesReceipt(fields[operation.field], definitions.get(operation.field)),
			);
		},
		[fields, room],
	);

	const handleEditorDraftResponse = React.useCallback(
		(access: EditorDraftAccessDeclaration, response: EditorDraftResponse) => {
			if (!response.patch) return;
			if (!editorDraftResponseIsCurrent(access, response)) {
				showEditorDraftError(
					t`The plugin result is stale because the editor changed while it was working.`,
				);
				return;
			}
			setPendingEditorDraftPatch({ access, response });
		},
		[editorDraftResponseIsCurrent, showEditorDraftError, t],
	);

	/**
	 * Advances the saved baseline to what a successful save sent. Editing further
	 * before the save resolved leaves the form and `current` ahead of this
	 * baseline, so those edits stay dirty and autosave again.
	 */
	const markSaved = React.useCallback(
		(
			state: string | null,
			referenceRows: Record<string, ReferenceEntryRow[]> | null | undefined,
			key: string | null,
			switches?: number,
			patches?: number | null,
		) => {
			// The editor stays mounted when it switches to another cached entry.
			if (switches !== undefined && switches !== entrySwitchesRef.current) return;
			savedSaveKeyRef.current = key;
			if (state) {
				setLastSavedData(state);
				editorGenerationRef.current++;
				if (patches != null) {
					keptPatchCountRef.current = Math.max(keptPatchCountRef.current, patches);
				}
			}
			if (!referenceRows) return;
			setReferenceState((prev) => {
				const next = { ...prev };
				for (const [group, rows] of Object.entries(referenceRows)) {
					const cur = next[group];
					if (cur) next[group] = { ...cur, baseline: rows };
				}
				return next;
			});
		},
		[],
	);

	React.useEffect(() => {
		if (!autosaveCompletionToken) {
			return;
		}

		markSaved(
			pendingAutosaveStateRef.current,
			pendingAutosaveReferencesRef.current,
			pendingAutosaveKeyRef.current,
			undefined,
			pendingAutosavePatchesRef.current,
		);
		pendingAutosaveStateRef.current = null;
		pendingAutosaveKeyRef.current = null;
		pendingAutosaveReferencesRef.current = null;
		pendingAutosavePatchesRef.current = null;
	}, [autosaveCompletionToken]);

	React.useEffect(() => {
		if (!autosaveRejectionToken || !pendingAutosaveKeyRef.current) {
			return;
		}

		setRejectedAutosaveState(pendingAutosaveKeyRef.current);
		pendingAutosaveKeyRef.current = null;
		pendingAutosaveStateRef.current = null;
		pendingAutosavePatchesRef.current = null;
		// The selections it carried were not saved, so nothing may advance their
		// baseline — least of all a later autosave completing.
		pendingAutosaveReferencesRef.current = null;
	}, [autosaveRejectionToken]);

	// A save refused under someone else's lock is retried once the entry is
	// writable again, so taking the entry back does not need a further edit.
	React.useEffect(() => {
		if (!readOnly) setRejectedAutosaveState(null);
	}, [readOnly]);

	const hasInvalidUrls = React.useCallback(
		(data: Record<string, unknown>) => {
			for (const [name, field] of Object.entries(fields)) {
				if (field.kind === "url") {
					const val = typeof data[name] === "string" ? data[name].trim() : "";
					if (val && !isValidUrl(val)) return true;
				}
			}
			return false;
		},
		[fields],
	);
	const firstBlockIssue = React.useCallback(
		(data: Record<string, unknown>): FieldBlockIssue | null => {
			for (const [name, field] of Object.entries(fields)) {
				if (field.kind !== "blocks") continue;
				const blockTypes = field.blockTypes ?? [];
				const [issue] = issuesInViewOrder(
					validateBlocks(data[name], blockTypes),
					data[name],
					blockTypes,
				);
				if (issue) return { name, issue };
			}
			return null;
		},
		[fields],
	);
	const blockFields = React.useMemo(
		() =>
			Object.entries(fields)
				.filter(([, field]) => field.kind === "blocks")
				.map(([name]) => name),
		[fields],
	);
	/** The blocks fields' current values, which a room holds while there is one. */
	const readBlockData = React.useCallback(
		() => (room ? room.fields.read(blockFields) : formDataRef.current),
		[room, blockFields],
	);
	const revealBlockIssue = React.useCallback(
		(found: FieldBlockIssue) => {
			const data = readBlockData();
			let count = 0;
			for (const [name, field] of Object.entries(fields)) {
				if (field.kind === "blocks") {
					count += validateBlocks(data[name], field.blockTypes ?? []).length;
				}
			}
			setBlockReveal((current) => ({
				token: current.token + 1,
				focusId: blockIssueElementId(found.name, found.issue),
				count,
			}));
		},
		[fields, readBlockData],
	);
	const showFirstBlockIssue = React.useCallback(() => {
		const found = firstBlockIssue(readBlockData());
		if (found) revealBlockIssue(found);
	}, [firstBlockIssue, readBlockData, revealBlockIssue]);
	const holdAutosaveFor = React.useCallback((found: FieldBlockIssue) => {
		setAutosaveHeldBy((current) =>
			current && blockIssueKey(current) === blockIssueKey(found) ? current : found,
		);
	}, []);
	React.useEffect(() => {
		if (autosaveHeldBy && !firstBlockIssue(formData)) setAutosaveHeldBy(null);
	}, [autosaveHeldBy, firstBlockIssue, formData]);
	/** Every field's current value, which a room holds while there is one. */
	const readFieldValues = React.useCallback(
		() => (room ? room.fields.read(Object.keys(fields)) : formDataRef.current),
		[room, fields],
	);
	const pluginAdmins = usePluginAdmins();
	const rendersWidget = React.useCallback(
		(field: { widget?: string }) =>
			resolvePluginFieldWidget(field.widget, pluginAdmins, manifest) !== null,
		[manifest, pluginAdmins],
	);
	/** Why a field's value can't be saved, or null when it can. */
	const fieldIssue = React.useCallback(
		(field: FieldDescriptor, value: unknown): FieldValueIssue | null => {
			const issue = fieldValueIssue(field, value, { creating: Boolean(isNew) });
			// A plugin widget draws the field's control, and its own checks decide whether it's empty.
			return issue === "required" && rendersWidget(field) ? null : issue;
		},
		[rendersWidget, isNew],
	);
	/** The first field, in the order the editor shows them, whose value can't be saved. */
	const firstInvalidField = React.useCallback(
		(
			data: Record<string, unknown>,
			stops: (issue: FieldValueIssue) => boolean = () => true,
		): { name: string; blockIssue?: FieldBlockIssue } | null => {
			for (const name of fieldOrder) {
				const field = fields[name];
				if (!field) continue;
				if (field.kind === "blocks") {
					const blockTypes = field.blockTypes ?? [];
					const [issue] = issuesInViewOrder(
						validateBlocks(data[name], blockTypes),
						data[name],
						blockTypes,
					);
					if (issue) return { name, blockIssue: { name, issue } };
					continue;
				}
				const issue = fieldIssue(field, data[name]);
				if (issue && stops(issue)) return { name };
			}
			return null;
		},
		[fieldOrder, fields, fieldIssue],
	);
	/**
	 * Stops a save or publish that `data` can't satisfy: shows every field's problem and reveals
	 * the first one, or the first that `stops` counts, wherever it is. True when it stopped.
	 */
	const stopForInvalidFields = React.useCallback(
		(data: Record<string, unknown>, stops?: (issue: FieldValueIssue) => boolean): boolean => {
			const found = firstInvalidField(data, stops);
			if (!found) return false;
			setSaveAttempted(true);
			if (found.blockIssue) revealBlockIssue(found.blockIssue);
			else revealField(found.name);
			return true;
		},
		[firstInvalidField, revealBlockIssue, revealField],
	);
	/**
	 * Stops a schedule, unschedule, unpublish or publication date change. One that saves the
	 * entry's edits too checks every field, as a save does; one that sends no field values stops
	 * only for an invalid URL or block. True when it stopped.
	 */
	const stopForStatusChange = React.useCallback(
		(sendsSave: boolean): boolean =>
			stopForInvalidFields(readFieldValues(), sendsSave ? undefined : (issue) => issue === "url"),
		[readFieldValues, stopForInvalidFields],
	);
	const createSavePayload = React.useCallback(() => {
		const payload: {
			data: Record<string, unknown>;
			slug?: string;
			bylines?: BylineCreditInput[];
			references?: Record<string, string[]>;
			terms?: NewEntryTerms;
		} = {
			data: formDataRef.current,
			slug: isNew && !slugTouched ? undefined : slugRef.current || undefined,
		};
		if (isNew || bylinesTouched) payload.bylines = activeBylines;
		const references = buildReferencesPayload(referenceStateRef.current);
		if (references) payload.references = references;
		if (isNew) payload.terms = newEntryTermsRef.current ?? undefined;
		return payload;
	}, [activeBylines, bylinesTouched, isNew, slugTouched]);
	/**
	 * Records `payload` as the save being sent and returns what `markSaved`
	 * takes once it succeeds.
	 */
	const beginSave = React.useCallback(
		(payload: ReturnType<typeof createSavePayload>) => {
			let referenceRows: Record<string, ReferenceEntryRow[]> | undefined;
			if (payload.references) {
				referenceRows = {};
				for (const group of Object.keys(payload.references)) {
					referenceRows[group] = referenceStateRef.current[group]?.current ?? [];
				}
			}
			const state = serializeEditorState({
				data: payload.data,
				slug: payload.slug || "",
				bylines: activeBylines,
			});
			const key = autosavePayloadKey(state, payload.references);
			sentSaveKeyRef.current = key;
			return {
				state,
				referenceRows,
				key,
				switches: entrySwitchesRef.current,
				patches: patchCountRef.current,
			};
		},
		[activeBylines],
	);
	const cancelPendingAutosave = React.useCallback(() => {
		if (autosaveTimeoutRef.current) {
			clearTimeout(autosaveTimeoutRef.current);
			autosaveTimeoutRef.current = null;
		}
		runAutosaveRef.current = null;
	}, []);

	React.useEffect(() => {
		// Don't autosave for new items (no ID yet) or if autosave isn't configured, or in a room,
		// which saves on its own
		if (
			room ||
			isNew ||
			!onAutosave ||
			!item?.id ||
			hasUnsupportedPortableTextMarks ||
			isPublishing ||
			readOnly ||
			isViewing ||
			fieldsLoading
		) {
			return;
		}

		// Don't autosave if not dirty or already saving
		if (!isDirty || isSaving || isAutosaving) {
			return;
		}

		if (currentSaveKey === rejectedAutosaveState) {
			return;
		}

		// Autosaving through a conflict would put the writer's copy over the other
		// version without them ever choosing to.
		if (hasSaveConflict) {
			return;
		}

		// Clear any pending autosave
		if (autosaveTimeoutRef.current) {
			clearTimeout(autosaveTimeoutRef.current);
		}

		const runAutosave = () => {
			autosaveTimeoutRef.current = null;
			runAutosaveRef.current = null;
			if (hasInvalidUrls(formDataRef.current)) return;
			const blockIssue = firstBlockIssue(formDataRef.current);
			if (blockIssue) {
				holdAutosaveFor(blockIssue);
				return;
			}
			const payload = createSavePayload();
			const { state, referenceRows, key, switches, patches } = beginSave(payload);
			pendingAutosaveStateRef.current = state;
			pendingAutosaveReferencesRef.current = referenceRows ?? null;
			pendingAutosaveKeyRef.current = key;
			pendingAutosavePatchesRef.current = patches;
			autosaveSwitchesRef.current = switches;
			const saved = onAutosave({
				...payload,
				...(referenceRows && { referenceRows }),
				// The first save of a patch keeps the revision it replaces, as a manual save does.
				...(patches > keptPatchCountRef.current && { keepReplacedRevision: true }),
			});
			if (saved) trackSaveInFlight(saved);
		};

		// Schedule autosave
		runAutosaveRef.current = runAutosave;
		autosaveTimeoutRef.current = setTimeout(runAutosave, AUTOSAVE_DELAY);

		return () => {
			if (autosaveTimeoutRef.current) {
				clearTimeout(autosaveTimeoutRef.current);
				autosaveTimeoutRef.current = null;
			}
			runAutosaveRef.current = null;
		};
	}, [
		currentData,
		isNew,
		onAutosave,
		item?.id,
		isDirty,
		isSaving,
		isAutosaving,
		activeBylines,
		bylinesTouched,
		createSavePayload,
		beginSave,
		hasInvalidUrls,
		firstBlockIssue,
		holdAutosaveFor,
		referenceState,
		hasUnsupportedPortableTextMarks,
		isPublishing,
		readOnly,
		isViewing,
		fieldsLoading,
		currentSaveKey,
		rejectedAutosaveState,
		hasSaveConflict,
		room,
		trackSaveInFlight,
	]);

	// Cancel pending autosave on manual save
	const submitSave = () => {
		setSaveAttempted(true);
		if (room) {
			if (isContentSaveBlocked || stopForInvalidFields(readFieldValues())) return;
			// A refused save reaches every tab as a notice, and the button stays unsaved.
			room.whenCovered({ save: true }).catch(() => undefined);
			return;
		}
		if (isContentSaveBlocked || isPublishingRef.current || hasUnsupportedPortableTextMarks) return;
		if (stopForInvalidFields(formData)) return;
		cancelPendingAutosave();
		const payload = createSavePayload();
		const saved = beginSave(payload);
		const result = onSave?.(payload);
		if (!result) return;
		trackSaveInFlight(result);
		void result.then(
			() => {
				markSaved(saved.state, saved.referenceRows, saved.key, saved.switches, saved.patches);
				return undefined;
			},
			() => undefined,
		);
	};
	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		submitSave();
	};
	const formRef = React.useRef<HTMLFormElement>(null);
	const submitShortcutSave = useStableCallback(() => {
		if (!isDirty || stopForInvalidFields(readFieldValues())) return;
		formRef.current?.requestSubmit();
	});
	// Runs before the browser checks the form's controls, so the first problem revealed is the
	// first in the editor's order, wherever its field is, rather than the first mounted control.
	const checkFieldsBeforeSubmit = (event: React.MouseEvent<HTMLFormElement>) => {
		const button =
			event.target instanceof Element ? event.target.closest('button[type="submit"]') : null;
		if (!button || (button as HTMLButtonElement).form !== event.currentTarget) return;
		if (isContentSaveBlocked || isPublishingRef.current) return;
		if (stopForInvalidFields(readFieldValues())) event.preventDefault();
	};
	/**
	 * The browser can't focus the first invalid control, or say what's wrong with it, while the
	 * phone sheet that holds it is closed. Opens the sheet on it and has the browser report it there.
	 */
	const revealInvalidInSheet = (event: React.FormEvent<HTMLFormElement>) => {
		const first = firstInvalidControl(event.currentTarget);
		if (!first?.closest("[inert]")) return;
		const section = first.closest<HTMLElement>("[data-settings-section]")?.dataset.settingsSection;
		if (!section) return;
		event.preventDefault();
		if (event.target !== first) return;
		requestReveal({ kind: "invalid", control: first }, section);
	};
	const handleSaveShortcut = useStableCallback((event: KeyboardEvent) => {
		if (
			event.defaultPrevented ||
			!(event.metaKey || event.ctrlKey) ||
			!(
				event.key.toLowerCase() === "s" ||
				(event.code === "KeyS" && event.key.length === 1 && event.key.charCodeAt(0) > 0x7f)
			) ||
			event.altKey ||
			event.shiftKey
		)
			return;
		// The image panel owns this shortcut, including while its dialogs are open.
		if (blockSidebarPanel?.type === "image") return;
		event.preventDefault();
		if (
			event.repeat ||
			document.querySelector(DIALOG_OVER_EDITOR) ||
			isContentSaveBlocked ||
			isAutosaving ||
			(!onSave && !room)
		)
			return;
		const active = document.activeElement;
		if (
			(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
			formRef.current?.contains(active)
		) {
			// Some fields commit on blur. Flush that commit before checking dirtiness or submitting.
			flushSync(() => active.blur());
			if (active.isConnected) active.focus({ preventScroll: true });
		}
		submitShortcutSave();
	});
	React.useEffect(() => {
		window.addEventListener("keydown", handleSaveShortcut);
		return () => window.removeEventListener("keydown", handleSaveShortcut);
	}, [handleSaveShortcut]);
	const handlePublish = React.useCallback(() => {
		setSaveAttempted(true);
		if (
			isPublishingRef.current ||
			isViewingRef.current ||
			!onPublish ||
			fieldsLoading ||
			hasUnsupportedPortableTextMarks ||
			hasSaveConflictRef.current
		)
			return;
		if (stopForInvalidFields(readFieldValues())) return;
		cancelPendingAutosave();
		const payload =
			!room && (hasPendingSaveRef.current || pendingAutosaveStateRef.current !== null)
				? createSavePayload()
				: undefined;
		const saved = payload && beginSave(payload);
		isPublishingRef.current = true;
		setIsPublishing(true);
		const result = onPublish(payload);
		if (!result) {
			isPublishingRef.current = false;
			setIsPublishing(false);
			return;
		}
		void result.then(
			() => {
				if (saved) {
					markSaved(saved.state, saved.referenceRows, saved.key, saved.switches, saved.patches);
				}
				isPublishingRef.current = false;
				setIsPublishing(false);
				return undefined;
			},
			() => {
				isPublishingRef.current = false;
				setIsPublishing(false);
				return undefined;
			},
		);
	}, [
		cancelPendingAutosave,
		createSavePayload,
		beginSave,
		markSaved,
		stopForInvalidFields,
		readFieldValues,
		hasUnsupportedPortableTextMarks,
		onPublish,
		fieldsLoading,
		room,
	]);
	const runScheduleChange = React.useCallback(
		(
			action: (payload?: {
				data: Record<string, unknown>;
				slug?: string;
				bylines?: BylineCreditInput[];
				references?: Record<string, string[]>;
			}) => void | Promise<void>,
			invalidFieldsMessage?: string,
			{ allowUnmodifiedConflict = false }: { allowUnmodifiedConflict?: boolean } = {},
		) => {
			if (hasPendingSaveRef.current) setSaveAttempted(true);
			if (isPublishingRef.current) {
				return Promise.reject(new Error(t`A publishing action is already in progress`));
			}
			if (isViewingRef.current) {
				return Promise.reject(new Error(t`Go back to editing first.`));
			}
			if (fieldsLoading) {
				return Promise.reject(new Error(t`This entry is still loading.`));
			}
			const sendsSave = !room && hasPendingSaveRef.current;
			if (hasUnsupportedPortableTextMarks || stopForStatusChange(sendsSave)) {
				return Promise.reject(
					new Error(invalidFieldsMessage ?? t`Fix invalid fields before changing the schedule`),
				);
			}
			if (hasSaveConflictRef.current && (!allowUnmodifiedConflict || hasPendingSaveRef.current)) {
				return Promise.reject(
					new Error(
						t`This entry changed somewhere else. Save anyway, or reload to get the newer version.`,
					),
				);
			}

			cancelPendingAutosave();
			const payload = sendsSave ? createSavePayload() : undefined;
			const saved = payload && beginSave(payload);
			isPublishingRef.current = true;
			setIsPublishing(true);

			let result: void | Promise<void>;
			try {
				result = action(payload);
			} catch (error) {
				isPublishingRef.current = false;
				setIsPublishing(false);
				throw error;
			}
			if (!result) {
				isPublishingRef.current = false;
				setIsPublishing(false);
				return;
			}

			return result
				.then(() => {
					if (saved)
						markSaved(saved.state, saved.referenceRows, saved.key, saved.switches, saved.patches);
					return undefined;
				})
				.finally(() => {
					isPublishingRef.current = false;
					setIsPublishing(false);
				});
		},
		[
			cancelPendingAutosave,
			createSavePayload,
			beginSave,
			markSaved,
			stopForStatusChange,
			hasUnsupportedPortableTextMarks,
			t,
			fieldsLoading,
			room,
		],
	);
	const handleSchedule = React.useCallback(
		(scheduledAt: string) =>
			onSchedule ? runScheduleChange((payload) => onSchedule(scheduledAt, payload)) : undefined,
		[onSchedule, runScheduleChange],
	);
	const handleUnschedule = React.useCallback(
		() => (onUnschedule ? runScheduleChange((payload) => onUnschedule(payload)) : undefined),
		[onUnschedule, runScheduleChange],
	);
	const handleUnscheduleFromDialog = React.useCallback(
		() => runScheduleChange((payload) => onUnschedule?.(payload, { showsFailure: true })),
		[onUnschedule, runScheduleChange],
	);
	const handleUnpublish = React.useCallback(() => {
		if (!onUnpublish) return;
		const unpublish = onUnpublish;
		void Promise.resolve(runScheduleChange((payload) => unpublish(payload))).catch(() => undefined);
	}, [onUnpublish, runScheduleChange]);
	const handlePublishedAtChange = React.useCallback(
		(publishedAt: string) =>
			onPublishedAtChange
				? runScheduleChange(
						(payload) => onPublishedAtChange(publishedAt, payload),
						t`Fix invalid fields before changing the publication date`,
						{ allowUnmodifiedConflict: true },
					)
				: undefined,
		[onPublishedAtChange, runScheduleChange, t],
	);

	// Preview URL state
	const [isLoadingPreview, setIsLoadingPreview] = React.useState(false);

	const urlPattern = manifest?.collections[collection]?.urlPattern;

	// When the collection configures a titleField, the editor header
	// shows the entry's title for existing entries; otherwise it keeps the
	// generic "Edit <label>".
	const entryTitle = item && titleField ? getEntryTitle(item, titleField) : "";
	const liveTitleValue = documentTitleField ? formData[documentTitleField] : undefined;
	const liveTitle = typeof liveTitleValue === "string" ? liveTitleValue.trim() : "";
	const fallbackBarTitle = entryTitle || (isNew ? t`New ${itemLabel}` : t`Edit ${itemLabel}`);
	const barTitle = liveTitle || fallbackBarTitle;
	const tabEntryTitle = item ? getEntryTitle({ ...item, data: formData }, titleField) : "";
	useAdminPageTitle(
		isNew
			? t`New ${itemLabel}`
			: tabEntryTitle
				? t`Edit ${itemLabel}: ${tabEntryTitle}`
				: t`Edit ${itemLabel}`,
	);

	const collectionListLabel = manifest?.collections[collection]?.label ?? collectionLabel;
	const documentTitleRef = React.useRef<HTMLTextAreaElement>(null);
	const editorHeadingRef = React.useRef<HTMLHeadingElement>(null);
	const focusEditorHeading = React.useCallback(() => {
		editorHeadingRef.current?.focus({ preventScroll: true });
	}, []);
	/** Moves on from the title to the header's next text, or to the body. False when neither is there. */
	const focusAfterTitle = React.useCallback(() => {
		const title = documentTitleRef.current;
		const header = title?.closest<HTMLElement>("[data-emdash-editor-header]");
		if (header && focusNextInHeader(header, title)) return true;
		if (!portableTextEditor) return false;
		focusDocumentStart(portableTextEditor);
		return true;
	}, [portableTextEditor]);
	// A new entry starts in its title, unless something else already has the focus.
	const startsInTitle = Boolean(isNew) && !readOnly && !fieldsLoading && !focusField;
	const startedEntryRef = React.useRef<string | null>(null);
	React.useEffect(() => {
		const title = documentTitleRef.current;
		if (!startsInTitle || !title || startedEntryRef.current === editorIdentity) return;
		startedEntryRef.current = editorIdentity;
		const active = document.activeElement;
		if (active?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))
			return;
		if (!window.matchMedia(FOCUS_WITHOUT_KEYBOARD_QUERY).matches) return;
		title.focus({ preventScroll: true });
	}, [editorIdentity, startsInTitle]);
	/** Moves back from the start of the body to the end of the header's text. */
	const focusBeforeBody = React.useCallback(
		() => focusHeaderEnd(fieldsRef.current?.querySelector("[data-emdash-editor-header]")),
		[],
	);

	const copyEdits = React.useCallback(
		() =>
			copyEditsText(fields, (name) => (room ? room.fields.get(name) : formDataRef.current[name])),
		[fields, room],
	);

	const handlePreview = async () => {
		if (!item?.id) return;
		const entry = item;
		const previewUrl = async (entrySlug: string) => {
			const result = await getPreviewUrl(collection, entry.id).catch(() => null);
			if (result?.url) return result.url;
			return contentUrl(collection, entrySlug || entry.id, urlPattern, {
				locale: entry.locale,
				i18n,
				id: entry.id,
				date: entry.publishedAt,
				basePath: manifest?.basePath,
			});
		};

		flushPendingAutosave();
		const saving = room ? room.whenCovered({ save: false }) : saveInFlightRef.current;
		if (saving) {
			// The tab opens on the click, and loads once this tab's edits are saved.
			const opened = openBlankPreviewWindow(collection, entry.id);
			setIsLoadingPreview(true);
			try {
				await saving;
			} catch {
				if (opened?.created) opened.preview.close();
				setIsLoadingPreview(false);
				onPreviewNotSaved?.();
				return;
			}
			try {
				const url = await previewUrl(room ? slugText(room.fields.get("slug")) : slug);
				if (opened) {
					opened.preview.location.href = url;
					opened.preview.focus();
				} else {
					openPreviewWindow(url, collection, entry.id);
				}
			} finally {
				setIsLoadingPreview(false);
			}
			return;
		}

		setIsLoadingPreview(true);
		try {
			openPreviewWindow(await previewUrl(slug), collection, entry.id);
		} finally {
			setIsLoadingPreview(false);
		}
	};

	const [refusedRoomChange, setRefusedRoomChange] = React.useState<{
		room: string;
		field: string;
	} | null>(null);
	const refusedRoomChangeRef = React.useRef(refusedRoomChange);
	refusedRoomChangeRef.current = refusedRoomChange;
	const refusedFieldLabel =
		refusedRoomChange && refusedRoomChange.room === room?.id
			? getFieldLabel(refusedRoomChange.field, fields[refusedRoomChange.field])
			: null;
	// The handlers write the refs as well as the state, so an editor draft read in the same
	// task sees an edit that hasn't rendered: the rich text editor reports changes outside
	// React events.
	const handleFieldChange = React.useCallback(
		(name: string, value: unknown) => {
			if (room) {
				const written = room.fields.set(
					name === (titleField ?? "title") && !slugTouched
						? withRoomAutoSlug(room, name, value)
						: { [name]: value },
				);
				const refused = refusedRoomChangeRef.current;
				if (!written && (refused?.room !== room.id || refused.field !== name)) {
					setRefusedRoomChange({ room: room.id, field: name });
				} else if (written && refused?.field === name) {
					setRefusedRoomChange(null);
				}
				return;
			}
			editorGenerationRef.current++;
			markDirty();
			formDataRef.current = { ...formDataRef.current, [name]: value };
			setFormData((prev) => ({ ...prev, [name]: value }));
			if (name === (titleField ?? "title") && !slugTouched && typeof value === "string" && value) {
				slugRef.current = slugify(value);
				setSlug(slugRef.current);
			}
		},
		[slugTouched, markDirty, titleField, room],
	);

	const handleSlugChange = React.useCallback(
		(value: string) => {
			if (room) {
				room.fields.set({ slug: value });
				setSlugTouched(true);
				return;
			}
			editorGenerationRef.current++;
			markDirty();
			slugRef.current = value;
			setSlug(value);
			setSlugTouched(true);
		},
		[markDirty, room],
	);

	const collectionTaxonomies = React.useMemo(
		() => collectionTaxonomyNames(manifest?.taxonomies, collection),
		[manifest?.taxonomies, collection],
	);
	const headerBlocks = React.useMemo(
		() =>
			buildHeaderBlocks(layout, fields, collectionTaxonomies, (name) => {
				const field = fields[name];
				return field ? rendersWidget(field) : false;
			}),
		[layout, fields, collectionTaxonomies, rendersWidget],
	);
	const hasHeaderText = headerBlocks.some(({ kind }) => kind === "title" || kind === "lead");
	const pageItems = React.useMemo(() => buildPlaceItems(layout.page), [layout.page]);

	/**
	 * The one step that writes an editor draft patch, trusted or sandboxed, into the editor.
	 * False when the room refuses the values, and nothing is written.
	 */
	const applyDraftChanges = React.useCallback(
		(changes: DraftChanges): boolean => {
			const names = Object.keys(changes.fields);
			if (room) {
				const values =
					changes.slug === undefined ? changes.fields : { ...changes.fields, slug: changes.slug };
				if (Object.keys(values).length > 0 && !room.applyPatch(values)) return false;
				if (changes.slug !== undefined) setSlugTouched(true);
			} else {
				const writesForm = names.length > 0 || changes.slug !== undefined;
				if (writesForm) {
					formDataRef.current = { ...formDataRef.current, ...changes.fields };
					// A new object even for a slug-only patch, so a render shows the patch count.
					setFormData((previous) => ({ ...previous, ...changes.fields }));
					patchCountRef.current++;
				}
				if (names.length > 0) {
					// An open block panel edits through a rich text editor this remount replaces.
					if (names.some((name) => READ_ONCE_FIELD_KINDS.has(fields[name]?.kind ?? ""))) {
						handleBlockSidebarClose();
					}
					setFieldGenerations((generations) => {
						const next = { ...generations };
						for (const name of names) next[name] = (next[name] ?? 0) + 1;
						return next;
					});
					editorGenerationRef.current++;
					markDirty();
				}
				if (changes.slug !== undefined) handleSlugChange(changes.slug);
			}
			if (changes.seo) {
				seoTextBridge.text = { ...seoTextBridge.text, ...changes.seo };
				// A mounted SeoPanel saves it after its debounce, as it saves typing. Without one it
				// is saved now, as the panel saves pending text when it closes.
				if (seoTextBridge.setText) seoTextBridge.setText(changes.seo);
				else void handleSeoChange(seoTextInput(changes.seo));
			}
			return true;
		},
		[
			fields,
			handleBlockSidebarClose,
			handleSeoChange,
			handleSlugChange,
			markDirty,
			room,
			seoTextBridge,
		],
	);

	const draftHost = {
		read: (): EditorDraftState => ({
			acceptsEdits: !readOnly && !isViewing,
			fields,
			formData: room ? room.fields.read(Object.keys(fields)) : formDataRef.current,
			slug: room ? slugText(room.fields.get("slug")) : slugRef.current,
			seo: seoAvailable ? seoTextBridge.text : null,
			pluginBlocks: pluginBlocks ?? [],
			rendersWidget,
		}),
		apply: applyDraftChanges,
	} satisfies EditorDraftHost;
	const draftHostRef = React.useRef(draftHost);
	draftHostRef.current = draftHost;
	/** Retires the draft objects once the editor unmounts. */
	const mountedRef = React.useRef(true);
	// A layout cleanup, so no task can patch between the unmount commit and the retirement.
	React.useLayoutEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	// Keyed by the switch count, which is what retires an object, so the object handed out
	// always matches the count, including after a render that advanced it was discarded.
	const editorDraft = React.useMemo(() => {
		const switches = entrySwitchesRef.current;
		return createContentEditorDraft({
			read: () =>
				mountedRef.current && entrySwitchesRef.current === switches
					? draftHostRef.current.read()
					: null,
			apply: (changes) => draftHostRef.current.apply(changes),
		});
	}, [entrySwitches]);

	const applyEditorDraftPatch = React.useCallback(() => {
		if (!pendingEditorDraftPatch) return;
		const { access, response } = pendingEditorDraftPatch;
		setPendingEditorDraftPatch(null);
		if (!response.patch || !editorDraftResponseIsCurrent(access, response)) {
			showEditorDraftError(
				t`The plugin result is stale because the editor changed while it was working.`,
			);
			return;
		}
		const checked = checkSandboxedPatch(response.patch.operations, draftHostRef.current.read());
		if (!checked.ok) {
			showEditorDraftError(t`The plugin proposed a value this editor can't load.`);
			return;
		}
		if (!applyDraftChanges(checked.changes)) {
			showEditorDraftError(
				t`The plugin result has formatting this editor can't show, so it wasn't applied.`,
			);
		}
	}, [
		applyDraftChanges,
		editorDraftResponseIsCurrent,
		pendingEditorDraftPatch,
		showEditorDraftError,
		t,
	]);

	const isPublished = status === "published";

	// Draft revision status (only meaningful when supportsDrafts is on)
	const draftStatus = item ? getDraftStatus(item) : "unpublished";
	const hasPendingChanges = draftStatus === "published_with_changes";
	const isLive = draftStatus === "published" || draftStatus === "published_with_changes";
	const liveViewUrl =
		isLive && item?.slug
			? contentUrl(collection, item.slug, urlPattern, {
					locale: item.locale,
					i18n,
					id: item.id,
					date: item.publishedAt,
					basePath: manifest?.basePath,
				})
			: null;

	// Scheduling — keyed off scheduledAt rather than status, since published
	// posts can now have a pending schedule without changing status.
	const hasSchedule = Boolean(item?.scheduledAt);
	const canSchedule =
		supportsScheduling &&
		!isNew &&
		!hasSchedule &&
		Boolean(onSchedule) &&
		(!isPublished || hasPendingChanges);
	const publishingState = getContentPublishingState({
		isLive,
		hasPendingChanges,
		scheduledAt: item?.scheduledAt,
	});
	const publishingPending = Boolean(isPublishing || isScheduling || isUnscheduling);
	const [scheduleDialogOpen, setScheduleDialogOpen] = React.useState(false);
	const scheduleEntryKey = `${item?.id ?? "new"}:${item?.locale ?? entryLocale ?? ""}`;
	const handleOpenSchedule = React.useCallback(() => setScheduleDialogOpen(true), []);

	React.useEffect(() => {
		setScheduleDialogOpen(false);
	}, [item?.id, item?.locale, item?.scheduledAt]);

	useRoomSelf(room, currentUser?.id ?? null);
	const presenceFieldLabel = React.useCallback(
		(name: string) => (name === "slug" ? t`Slug` : getFieldLabel(name, fields[name])),
		[fields, t],
	);
	const showPresenceField = useStableCallback((field: string, userId: string) => {
		if (!room) return;
		const roomId = room.id;
		revealField(field, { focus: false, onFocused: () => scrollToField(roomId, field, userId) });
	});
	const presencePhotos = React.useMemo(
		() =>
			new Map(
				users?.flatMap((user) => (user.avatarUrl ? [[user.id, user.avatarUrl] as const] : [])),
			),
		[users],
	);
	const sandboxedEditorActions = React.useMemo(
		() => (!isNew && item ? resolveSandboxedEditorActions(manifest?.plugins, collection) : []),
		[collection, isNew, item, manifest?.plugins],
	);

	// One bar for where you are and what you can do with the entry. Pinned
	// above the scrolling page on wide screens; on small screens it scrolls
	// away with the page to leave room to write.
	const pinEditorBar = !isBelowLg || isViewing;
	const editorBar = (
		<div className="shrink-0">
			<div
				data-emdash-editor-bar=""
				className="@container/editor-bar flex min-h-12 shrink-0 flex-wrap items-center gap-1.5 border-b sm:flex-nowrap border-kumo-line px-3 py-2 sm:px-4"
			>
				{/* The title gives up its width first, to the avatars and the actions;
				    the actions wrap only when even their icons don't fit. */}
				<RouterLinkButton
					to="/content/$collection"
					params={{ collection }}
					search={{ locale: undefined }}
					aria-label={t`Back to ${{ collectionLabel: collectionListLabel }} list`}
					variant="ghost"
					shape="square"
					size="sm"
					icon={<ArrowPrev className="size-4" />}
				/>
				{/* As tall as an avatar, so the row keeps its height when people arrive. */}
				<div className="flex min-h-7.5 min-w-0 flex-1 items-center gap-1.5">
					{/* Repeats the back link for pointers, so it stays out of the tab order. */}
					<Link
						to="/content/$collection"
						params={{ collection }}
						search={{ locale: undefined }}
						tabIndex={-1}
						aria-hidden="true"
						className="hidden max-w-48 shrink-0 truncate text-base text-kumo-subtle no-underline hover:text-kumo-default @[44rem]/editor-bar:block"
					>
						{collectionListLabel}
					</Link>
					<span aria-hidden="true" className="hidden text-kumo-inactive @[44rem]/editor-bar:block">
						/
					</span>
					<h1
						ref={editorHeadingRef}
						tabIndex={-1}
						dir="auto"
						data-presence-yields=""
						className="min-w-0 truncate text-base font-medium"
					>
						{room && documentTitleField ? (
							<RoomBarTitle room={room} field={documentTitleField} fallback={fallbackBarTitle} />
						) : (
							barTitle
						)}
					</h1>
					{i18n && item?.locale && (
						<Badge variant="outline" className="uppercase text-xs">
							{item.locale}
						</Badge>
					)}
					{room && (
						<PresenceAvatars
							room={room}
							fieldLabel={presenceFieldLabel}
							photos={presencePhotos}
							onShowField={showPresenceField}
						/>
					)}
				</div>
				{/* On wide screens the settings panel toggle stays enabled for a reader:
				    it changes the view, not the entry. So does the save button, which
				    explains a co-editing problem such as joining the room. */}
				<div
					data-emdash-editor-actions=""
					className="grid w-full auto-cols-[1fr] grid-flow-col items-center gap-1.5 sm:ms-1.5 sm:flex sm:w-auto sm:flex-wrap sm:justify-end"
				>
					{item && sandboxedEditorActions.length > 0 ? (
						<fieldset disabled={readOnly} className="contents">
							<SandboxedContentEditorActions
								actions={sandboxedEditorActions}
								collection={collection}
								entryId={item.id}
								locale={item.locale ?? entryLocale}
								isMobile={isBelowLg}
								disabled={Boolean(isSaving || isAutosaving) || isViewing}
								hasUnsavedChanges={isDirty}
								onEntryRefresh={onEntryRefresh}
								captureDraft={captureEditorDraft}
								onDraftResponse={handleEditorDraftResponse}
							/>
						</fieldset>
					) : null}
					<EditorActions
						collectionLabel={collectionLabel}
						isNew={isNew}
						supportsDrafts={supportsDrafts}
						isDirty={isDirty}
						onSaveControlRemoved={focusEditorHeading}
						showMobileSave={Boolean(
							isNew ||
							!onAutosave ||
							!onPublish ||
							!supportsDrafts ||
							!supportsRevisions ||
							saveError ||
							hasSaveConflict,
						)}
						isSaving={
							roomSaveState ? roomSaveState.saving || showsTermsSaving : Boolean(saveFeedbackActive)
						}
						isAutosaving={
							roomSaveState ? false : autosaveFeedbackActive || (showsTermsSaving && !isDirty)
						}
						saveDisabled={isContentSaveBlocked}
						sync={roomSync}
						onCopyEdits={copyEdits}
						readOnly={readOnly}
						isLive={isLive}
						hasPendingChanges={hasPendingChanges}
						publishingState={publishingState}
						publishingPending={publishingPending}
						publishDisabled={hasSaveConflict || isViewing}
						liveViewUrl={liveViewUrl}
						supportsPreview={supportsPreview}
						isLoadingPreview={isLoadingPreview}
						onPreview={handlePreview}
						onPublish={onPublish ? handlePublish : undefined}
						onUnpublish={onUnpublish ? handleUnpublish : undefined}
						revisions={
							supportsRevisions && item
								? {
										collection,
										entryId: item.id,
										liveRevisionId: item.liveRevisionId ?? null,
									}
								: undefined
						}
					/>
					{isBelowLg && (
						<MobileSettingsButton
							buttonRef={settingsButtonRef}
							panelId={settingsPanelId}
							disabled={readOnly}
						/>
					)}
					{canComment && (
						<Button
							variant="ghost"
							size="sm"
							type="button"
							aria-pressed={showComments}
							onClick={() => setCommentsOpen(!showComments)}
							aria-label={showComments ? t`Hide comments` : t`Show comments`}
							title={showComments ? t`Hide comments` : t`Show comments`}
							className="gap-1 px-2 max-sm:w-full max-sm:justify-center max-sm:px-0"
						>
							<ChatCircleText className="h-4 w-4" aria-hidden="true" />
							{editorial.openCount > 0 && (
								<span className="tabular-nums">{editorial.openCount}</span>
							)}
						</Button>
					)}
					{settingsPanel.toggle && <SettingsPanelToggle {...settingsPanel.toggle} />}
				</div>
			</div>
			{saveError && (
				<EditorSaveError
					key={`${item?.id ?? "new"}:${item?.locale ?? entryLocale}:${saveError.token}`}
					message={saveError.message}
					title={saveError.title}
				/>
			)}
		</div>
	);

	const [toolbarSlot, setToolbarSlot] = React.useState<HTMLDivElement | null>(null);
	const creditedBylines = React.useMemo(
		() => item?.bylines?.map((credit) => credit.byline),
		[item?.bylines],
	);
	const bylineDirectory = useBylineDirectory(availableBylines, creditedBylines);
	// The directory has the name someone was given since.
	const automaticByline =
		rememberedByline && (bylineDirectory.get(rememberedByline.id) ?? rememberedByline);
	const showBylineSettings = React.useCallback(() => revealField("bylines"), [revealField]);
	// A room keeps its title out of `formData`, and only a change of direction re-renders the editor.
	const contentDir = useRoomFieldSelection(room, documentTitleField ?? null, (roomTitle) =>
		contentDirection({
			locale: item?.locale ?? entryLocale ?? manifest?.contentLocale?.defaultLocale,
			implicit: manifest?.contentLocale?.implicit ?? false,
			title: !room ? liveTitle : typeof roomTitle === "string" ? roomTitle : "",
			adminLocale: uiLocale,
		}),
	);
	const renderField = (name: string, role: HeaderFieldRole | "page" | "panel"): React.ReactNode => {
		const field = fields[name];
		if (!field) return null;
		// Key by item id so all field editors remount cleanly when the
		// underlying content item changes (e.g. switching translations).
		// PortableTextEditor in particular freezes its initial content on
		// mount; without this key, navigating between translations leaves
		// the previous locale's body in the editor and silently overwrites
		// the new translation on the next edit.
		const fieldKey = `${name}:${item?.id ?? "new"}:${fieldsGeneration}:${fieldGenerations[name] ?? 0}`;
		const isDocumentBody = role === "page" && name === bodyField;
		const hostsRichText = field.kind === "portableText" || field.kind === "blocks";
		const labelMode =
			role === "property" ? "row" : role === "page" || role === "panel" ? "control" : "hidden";
		const labelledBy = labelMode === "control" ? undefined : fieldFrameLabelId(name);
		const label = getFieldLabel(name, field);
		// A cover draws the control in its photo's row of actions.
		const coverComments = role === "image" && !rendersWidget(field);
		const comments: FieldFrameComments | null =
			canComment && !isViewing && !isDocumentBody
				? {
						label: fieldLabels[name] ?? name,
						threads: fieldThreads.get(name) ?? [],
						activeThreadId: editorial.activeThreadId,
						onOpen: openEditorialThread,
						onStart: () => startFieldComment(name),
						place: coverComments
							? "field"
							: role === "panel"
								? "label"
								: role === "image"
									? "prompt"
									: role === "title" && !bodyField
										? "compactTitle"
										: role === "page" && field.kind === "blocks"
											? "blocks"
											: role,
					}
				: null;
		const drawField = (value: unknown, valueRead = true) => {
			const isPrompt = (role === "lead" || role === "image") && !value && !rendersWidget(field);
			// A reader sees no prompts to add what's missing.
			if (isPrompt && !canEditEntry && !fieldThreads.has(name)) return null;
			const issue = saveAttempted && valueRead ? fieldIssue(field, value) : null;
			// A boxed control shows a length or range limit as its own error, a URL field checks
			// itself, and an image or file picker says it's required. A plugin widget draws its own
			// control and may show none of these.
			const shownByControl =
				labelMode !== "row" &&
				!rendersWidget(field) &&
				(issue === "length" ||
					issue === "range" ||
					issue === "url" ||
					(issue === "required" && (field.kind === "image" || field.kind === "file")));
			const error =
				issue && !shownByControl ? (
					<FieldIssueMessage issue={issue} field={field} value={value} />
				) : undefined;
			const errorId = error ? fieldFrameErrorId(name) : undefined;
			const fieldProps: Omit<FieldRendererProps, "value"> = {
				name,
				field,
				onChange: handleFieldChange,
				onEditorReady:
					field.kind === "portableText" ? editorReadyFor(name, isDocumentBody) : undefined,
				onUneditableChange: isDocumentBody ? setBodyUneditable : undefined,
				editorialComments: editorialBridges.get(name),
				isDocumentTitle: role === "title",
				compactTitle: role === "title" && !bodyField,
				titleInputRef: role === "title" ? documentTitleRef : undefined,
				onDocumentTitleExit: role === "title" ? focusAfterTitle : undefined,
				isLead: role === "lead",
				coverImage: role === "image",
				renderCoverComments:
					comments && coverComments
						? (place) => (
								<FieldCommentsButton
									label={comments.label}
									threads={comments.threads}
									activeThreadId={comments.activeThreadId}
									onOpen={comments.onOpen}
									onStart={comments.onStart}
									place={place}
								/>
							)
						: undefined,
				labelledBy,
				errorId,
				place: role === "panel" ? "panel" : undefined,
				isDocumentBody,
				toolbarSlot: isDocumentBody ? toolbarSlot : undefined,
				contentDir,
				onArrowUpAtStart: isDocumentBody && hasHeaderText ? focusBeforeBody : undefined,
				minimal: role === "property" || undefined,
				chrome:
					role === "property" && labelledBy
						? {
								labelledBy,
								describedBy: errorId,
								placeholder: field.required ? t`Required` : t`Empty`,
								placeholderSays: field.required,
								invalid: Boolean(error),
								emptyIssue: issue === "required",
							}
						: undefined,
				pluginBlocks,
				onBlockSidebarOpen: hostsRichText ? handleBlockSidebarOpen : undefined,
				onBlockSidebarClose: hostsRichText ? closeBlockSidebarPanel : undefined,
				manifest,
				readOnly,
				timezone,
				blockReveal: field.kind === "blocks" ? blockReveal : undefined,
				focusField: field.kind === "blocks" ? focusField : undefined,
				onFieldFocused: field.kind === "blocks" ? onFieldFocused : undefined,
				referenceState,
				onReferenceChange: handleReferenceCurrentChange,
				onLoadMoreReferences: handleLoadMoreReferences,
				onRetryReferences: handleRetryReferences,
				// Existing entries carry their locale on `item`; new entries only
				// have the URL-derived `entryLocale`. Mirror ContentSettingsPanel.
				entryLocale: item?.locale ?? entryLocale,
			};
			return (
				<FieldFrame
					name={name}
					label={label}
					labelMode={labelMode}
					required={field.required}
					error={error}
					comments={comments}
					room={room}
					// A cover turns its own controls off, so its comment control stays on.
					disabled={readOnly && !coverComments}
					// The document pads its first line by 0.25rem, and the empty space it ends with
					// is all the gap the next field needs.
					className={cn(
						isDocumentBody && "-mt-1 mb-0",
						// Keeps the stacking of a blocks field's rows inside it, over the fade below the
						// pinned toolbar and under the toolbar. While one is in use, its menus also cover
						// the fields after it.
						bodyField && field.kind === "blocks" && "relative isolate z-10 focus-within:z-25",
					)}
				>
					{room ? (
						<RoomFieldRenderer
							key={`${name}:${item?.id ?? "new"}:${room.id}`}
							room={room}
							value={value}
							{...fieldProps}
						/>
					) : (
						<FieldRenderer key={fieldKey} value={value} {...fieldProps} />
					)}
				</FieldFrame>
			);
		};
		if (!room) return drawField(formData[name]);
		// A rich text field bound to the room renders its fragment itself, so it reads no value.
		const bound = field.kind === "portableText" && !field.widget;
		return (
			<RoomFieldValue room={room} name={bound ? null : name}>
				{(value) => drawField(value, !bound)}
			</RoomFieldValue>
		);
	};
	// A plugin's widget draws a body without the editor the outline reads.
	const bodyHasOutline =
		bodyField !== null && !rendersWidget(fields[bodyField]!) && !bodyUneditable;
	const renderPanelField = (name: string) => renderField(name, "panel");
	const isBodyItem = (pageItem: (typeof pageItems)[number] | undefined) =>
		pageItem?.kind === "field" && pageItem.field === bodyField;
	const revisionImageFields = headerImageFields(layout, fields);

	const form = (
		<form
			ref={formRef}
			onSubmit={handleSubmit}
			data-co-editing-room={room?.id}
			onClickCapture={checkFieldsBeforeSubmit}
			// A save the browser's own check stopped never reaches onSubmit.
			onInvalidCapture={(event) => {
				setSaveAttempted(true);
				settingsPanel.onInvalidCapture(event);
				if (isBelowLg) revealInvalidInSheet(event);
			}}
			className="flex h-full flex-col bg-kumo-elevated"
		>
			{hasBlocksField && (
				<AutosavePausedNotice
					heldBy={readOnly || isViewing ? null : autosaveHeldBy}
					onShow={showFirstBlockIssue}
				/>
			)}
			{editorDraftError && (
				<EditorDraftErrorToast error={editorDraftError} onShown={() => setEditorDraftError(null)} />
			)}
			{/* Wraps the whole layout so the bar's Settings button and the
			    block-panel sync can reach the sidebar context. Below lg Kumo
			    renders the panel as an inline (not portaled) sheet. */}
			<Sidebar.Provider
				contained={!isBelowLg}
				defaultOpen
				open={settingsPanel.providerOpen}
				onOpenChangeComplete={handleSettingsOpenComplete}
				side={panelSide}
				collapsible="offcanvas"
				resizable
				defaultWidth={EDITOR_SETTINGS_DEFAULT_WIDTH_PX}
				minWidth={EDITOR_SETTINGS_MIN_WIDTH_PX}
				maxWidth={EDITOR_SETTINGS_MAX_WIDTH_PX}
				mobileBreakpoint={1024}
				className="min-h-0 flex-1 flex-col"
				style={
					{
						"--sidebar-bg": "var(--color-kumo-elevated)",
						...(isBelowLg ? { "--sidebar-width": "min(20rem, 100vw)" } : {}),
					} as React.CSSProperties
				}
			>
				{pinEditorBar && editorBar}
				<div className="flex min-h-0 flex-1">
					{/* The scrollbar is drawn over the canvas rather than beside it, so the page
					    keeps its width, centered, whether or not it scrolls. */}
					<ScrollArea.Root className="relative min-w-0 flex-1">
						<ScrollArea.Viewport
							ref={canvasRef}
							data-emdash-editor-canvas=""
							// Keeps the canvas out of the Tab order, which the scroll area adds it to while it scrolls.
							tabIndex={undefined}
							className={cn(
								"h-full",
								// Where a field's own bars stick: under the body's pinned toolbar, whose buttons
								// are taller for touch.
								bodyField && !isViewing
									? "[--emdash-editor-sticky-top:3rem] pointer-coarse:[--emdash-editor-sticky-top:3.75rem]"
									: "[--emdash-editor-sticky-top:0px]",
								// Focus scrolled into view from above lands below a blocks field's pinned
								// 2.75rem head instead of under it.
								"scroll-pt-[calc(var(--emdash-editor-sticky-top)+3.25rem)]",
							)}
						>
							{/* Keeps the page to the canvas's width, where the scroll area would widen it
							    to fit its widest field. */}
							<ScrollArea.Content className="flex min-h-full flex-col" style={{ minWidth: 0 }}>
								{!pinEditorBar && editorBar}
								<div className={showMargin ? "flex flex-1 items-stretch gap-6 pe-6" : "contents"}>
									<div
										className={cn(
											"emdash-editor-page mx-auto w-full max-w-[52rem] space-y-6 pt-8 sm:pt-12",
											showMargin && "min-w-0 flex-1",
											// The revision bar settles under the last block, and stays at the bottom of
											// the canvas when the version is too short to fill it.
											isViewing ? "flex flex-1 flex-col pb-0" : "pb-16",
										)}
									>
										{notice}
										{refusedFieldLabel && !isViewing ? (
											<Banner
												variant="error"
												role="alert"
												title={t`Your change to ${refusedFieldLabel} wasn’t saved`}
												description={t`It has formatting this editor can’t keep.`}
											/>
										) : null}
										{bodyField && (
											<div
												ref={setToolbarSlot}
												hidden={isViewing}
												className="contents"
												style={
													{
														"--emdash-editor-surface": "var(--color-kumo-elevated)",
													} as React.CSSProperties
												}
											/>
										)}
										{/* Hidden, not unmounted, while a version is shown, so unsaved edits,
									    undo history and the outline survive. Comment controls stay enabled
									    while the entry is read-only, so each field disables itself. */}
										<fieldset hidden={isViewing} className="contents">
											{unsupportedFields.length > 0 && (
												<Banner
													className="mb-6"
													variant="error"
													role="alert"
													title={t`This entry is read-only because its schema uses field types this version of EmDash does not support.`}
													description={unsupportedFields
														.map(
															([name, field]) =>
																`${field.label ?? name}: ${field.unsupportedType?.type ?? field.kind}`,
														)
														.join(", ")}
												/>
											)}
											{hasSaveConflict && (
												<Banner
													className="mb-6"
													variant="error"
													role="alert"
													title={t`This entry changed somewhere else after you opened it.`}
													description={t`What you typed is still here. Saving replaces the newer version.`}
													action={
														<Button
															size="sm"
															variant="secondary"
															type="button"
															disabled={readOnly}
															onClick={submitSave}
														>
															{t`Save anyway`}
														</Button>
													}
												/>
											)}
											<div
												ref={fieldsRef}
												className={cn(
													"space-y-6 [&_input]:text-base [&_input]:font-normal [&_textarea]:text-base [&_textarea]:font-normal [&_[role=combobox]]:text-base",
													// The pinned toolbar holds 1rem below itself, half of what the page needs there.
													bodyField && "pt-4",
												)}
												style={
													fieldsLoading && roomFieldsHeightRef.current !== null
														? { minHeight: roomFieldsHeightRef.current }
														: undefined
												}
											>
												{fieldsLoading && (
													<div className="sticky top-24 flex justify-center py-16">
														<Loader aria-label={t`Loading`} />
													</div>
												)}
												{!fieldsLoading && headerBlocks.length > 0 && (
													<EditorLayoutHeader
														blocks={headerBlocks}
														renderField={renderField}
														dir={contentDir}
														bylines={{
															credits: activeBylines,
															inferred: automaticByline,
															directory: bylineDirectory,
															options: availableBylines ?? NO_BYLINES,
															loading: availableBylinesLoaded === false && !onRetryBylines,
															onRetry: onRetryBylines,
															entryLocale: item?.locale ?? entryLocale ?? null,
															canEdit:
																canEditEntry &&
																hasContentPermission(currentUser, "content:edit_any"),
															onChange: handleBylinesChange,
															onQuickCreate: onQuickCreateByline,
															onOpenSettings: showBylineSettings,
														}}
														date={{
															entryKey: scheduleEntryKey,
															publishedAt: item?.publishedAt ?? null,
															scheduledAt: item?.scheduledAt ?? null,
															onPublishedAtChange:
																canEditEntry &&
																onPublishedAtChange &&
																hasContentPermission(currentUser, "content:publish_any")
																	? handlePublishedAtChange
																	: undefined,
															isUpdatingPublishedAt,
															onOpenSchedule:
																canEditEntry &&
																supportsScheduling &&
																onSchedule &&
																(canSchedule || hasSchedule)
																	? handleOpenSchedule
																	: undefined,
														}}
														bodyEditor={portableTextEditor}
													/>
												)}
												{!fieldsLoading &&
													pageItems.map((pageItem, index) =>
														pageItem.kind === "field" ? (
															<React.Fragment key={pageItem.field}>
																{renderField(pageItem.field, "page")}
															</React.Fragment>
														) : (
															<section
																key={`group:${pageItem.id}`}
																aria-labelledby={`${settingsPanelId}-group-${pageItem.id}`}
																className={cn(
																	"grid gap-6",
																	index > 0 && !isBodyItem(pageItems[index - 1]) && "pt-4",
																)}
															>
																<h2
																	id={`${settingsPanelId}-group-${pageItem.id}`}
																	className="-mb-2 text-lg leading-6 font-semibold text-kumo-default"
																>
																	<bdi>{pageItem.label}</bdi>
																</h2>
																{pageItem.fields.map((name) => (
																	<React.Fragment key={name}>
																		{renderField(name, "page")}
																	</React.Fragment>
																))}
															</section>
														),
													)}
											</div>
										</fieldset>
										{isViewing ? (
											<RevisionViewErrorBoundary resetKey={revisionView.viewingId}>
												{revisionView.diff ? (
													<RevisionViewCanvas
														diff={revisionView.diff}
														fields={fields}
														titleField={layout.title ?? undefined}
														bodyField={bodyField}
														imageFields={revisionImageFields}
														showChanges={revisionView.showChanges}
														authorColor={revisionView.authorColor}
														label={revisionView.label}
														timezone={timezone}
													/>
												) : revisionView.diffFailed ? (
													<RevisionViewError />
												) : (
													<div className="flex justify-center py-16">
														<Loader />
													</div>
												)}
											</RevisionViewErrorBoundary>
										) : null}
										{item && revisionView.revision ? (
											<RevisionViewBar
												collection={collection}
												entryId={item.id}
												revision={revisionView.revision}
												authorColor={revisionView.authorColor}
												isCurrent={revisionView.isCurrent}
												isPublished={revisionView.isPublished}
												sameAsCurrent={revisionView.sameAsCurrent}
												hasDraft={
													Boolean(item.draftRevisionId) &&
													item.draftRevisionId !== item.liveRevisionId
												}
												scheduled={hasSchedule}
												canShowChanges={revisionView.diff?.hasPrevious ?? false}
												showChanges={revisionView.showChanges}
												onShowChangesChange={revisionView.setShowChanges}
												onExit={revisionView.exit}
												showStepper={!listVisible}
												hasOlder={revisionView.hasOlder}
												hasNewer={revisionView.hasNewer}
												onStep={revisionView.step}
												readOnly={readOnly}
												saveBusy={Boolean(isSaving || isAutosaving)}
												isDirty={isDirty}
												restorePending={revisionView.restorePending}
												onRestoreStart={revisionView.beginRestore}
												onRestoreFailed={revisionView.cancelRestore}
												onRestoreSettled={revisionView.completeRestore}
												onRevisionRestored={onRevisionRestored}
												titleRef={revisionView.barTitleRef}
												dockRef={revisionView.dockRef}
											/>
										) : null}
									</div>
									{showComments && !isViewing && (
										<div
											className={cn(
												isBelowLg
													? "mx-auto w-full max-w-[52rem] px-4 pb-16"
													: "flex w-72 shrink-0 flex-col pt-8 pb-16 sm:pt-12",
											)}
										>
											<MarginComments
												comments={editorial}
												currentUser={currentUser}
												fieldLabels={fieldLabels}
												fieldsRef={fieldsRef}
												positioned={!isBelowLg}
												canComment={canComment}
											/>
										</div>
									)}
								</div>
							</ScrollArea.Content>
						</ScrollArea.Viewport>
						{/* Shows while the canvas scrolls, and under a pointer at its edge. */}
						<ScrollArea.Scrollbar className="z-30 flex w-2.5 justify-center p-0.5 opacity-0 transition-opacity duration-150 ease-emdash hover:opacity-100 data-[scrolling]:opacity-100 pointer-coarse:pointer-events-none motion-reduce:transition-none">
							<ScrollArea.Thumb className="w-full rounded-full bg-kumo-interact" />
						</ScrollArea.Scrollbar>
					</ScrollArea.Root>

					<Sidebar
						id={settingsPanelId}
						aria-label={t`Settings`}
						className={settingsPanel.asideClassName}
						{...settingsPanel.asideProps}
					>
						<div
							className="flex min-h-0 flex-1 flex-col bg-kumo-base"
							style={isBelowLg ? { paddingTop: ADMIN_HEADER_HEIGHT_PX } : undefined}
						>
							<RevisionViewProvider value={supportsRevisions ? revisionView.context : null}>
								<EditorFieldRenderContext.Provider value={renderPanelField}>
									<RoomContentSettingsPanel
										room={room}
										layoutSections={layoutSections}
										shownSections={shownSections}
										tab={settingsTab}
										onTabSelect={setSettingsTab}
										onTabShown={setShownSettingsTab}
										closeButton={isBelowLg ? SHEET_CLOSE_BUTTON : undefined}
										saveButton={sheetSaveButton}
										readOnly={readOnly}
										collection={collection}
										item={item}
										isNew={isNew}
										manifest={manifest}
										entryLocale={entryLocale}
										slug={slug}
										onSlugChange={handleSlugChange}
										status={status}
										supportsDrafts={supportsDrafts}
										isLive={isLive}
										hasPendingChanges={hasPendingChanges}
										publishingState={publishingState}
										publishingDisabled={publishingPending || hasSaveConflict || isViewing}
										canSchedule={canSchedule}
										isScheduling={isScheduling}
										isUnscheduling={isUnscheduling}
										onOpenSchedule={
											supportsScheduling && onSchedule ? handleOpenSchedule : undefined
										}
										onUnschedule={onUnschedule ? handleUnschedule : undefined}
										supportsRevisions={supportsRevisions}
										onPublishedAtChange={onPublishedAtChange ? handlePublishedAtChange : undefined}
										isUpdatingPublishedAt={isUpdatingPublishedAt}
										onDiscardDraft={onDiscardDraft}
										onDelete={onDelete}
										isDeleting={isDeleting}
										currentUser={currentUser}
										adminLayout={adminLayout}
										users={users}
										onAuthorChange={onAuthorChange}
										activeBylines={activeBylines}
										inferredByline={automaticByline}
										availableBylines={availableBylines}
										availableBylinesLoaded={availableBylinesLoaded}
										onBylinesChange={handleBylinesChange}
										onQuickCreateByline={onQuickCreateByline}
										onQuickEditByline={onQuickEditByline}
										i18n={i18n}
										translations={translations}
										onTranslate={onTranslate}
										hasSeo={hasSeo}
										onSeoChange={onSeoChange ? handleSeoChange : undefined}
										seoInRoom={room !== null || roomResetting}
										portableTextEditor={portableTextEditor}
										hasOutline={bodyHasOutline}
										blockSidebarPanel={blockSidebarPanel}
										onBlockSidebarClose={handleBlockSidebarClose}
										onBlockSidebarDelete={handleBlockSidebarDelete}
										captureEditorDraft={captureEditorDraft}
										onEditorDraftResponse={handleEditorDraftResponse}
										onEntryRefresh={onEntryRefresh}
										editorDraft={editorDraft}
										seoTextBridge={seoTextBridge}
									/>
								</EditorFieldRenderContext.Provider>
							</RevisionViewProvider>
						</div>
						{!isBelowLg && <ContentEditorSettingsResizeHandle panelId={settingsPanelId} />}
					</Sidebar>
				</div>

				{/* Below lg, opening a block detail panel must open the sheet. */}
				<MobileBlockSidebarSync active={!!blockSidebarPanel} />
				<MobileSidebarPortalGuard />
				<FieldRevealer
					request={revealRequest}
					panelId={settingsPanelId}
					openToken={settingsOpenToken}
					onRevealPanel={revealSettings}
				/>
				<RevisionViewSheetSync sheetRef={revisionView.sheetRef} />
			</Sidebar.Provider>
			<span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{roomSync?.kind === "joining"
					? t`Joining…`
					: roomSync?.kind === "offline"
						? t`Offline`
						: roomSync?.kind === "not-saved" || roomSync?.kind === "not-kept"
							? t`Not saved`
							: roomSync !== undefined
								? roomSaveState?.saving || showsTermsSaving
									? t`Saving...`
									: roomSaveState && !roomSaveState.covered
										? t`Unsaved changes`
										: t`Saved`
								: saveFeedbackActive || autosaveFeedbackActive || (showsTermsSaving && !isDirty)
									? t`Saving...`
									: saveError || hasAutosaveError || hasSaveConflict
										? (saveError?.title ?? t`Failed to save`)
										: isNew
											? t`Not saved yet`
											: isDirty
												? t`Unsaved changes`
												: t`Saved`}
			</span>
			{/* Outside the sidebar, which is inert while the phone sheet is closed. */}
			<p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
				{revisionView.announcement}
			</p>
			<PublishingScheduleDialog
				open={supportsScheduling && scheduleDialogOpen}
				entryKey={scheduleEntryKey}
				scheduledAt={item?.scheduledAt}
				isLive={isLive}
				isPending={isScheduling}
				onOpenChange={setScheduleDialogOpen}
				onSchedule={supportsScheduling && onSchedule ? handleSchedule : undefined}
				onUnschedule={onUnschedule ? handleUnscheduleFromDialog : undefined}
			/>
			{pendingEditorDraftPatch?.response.patch ? (
				<EditorDraftPatchPreview
					operations={pendingEditorDraftPatch.response.patch.operations}
					fields={fields}
					currentValues={
						room
							? room.fields.read(
									pendingEditorDraftPatch.response.patch.operations.map(
										(operation) => operation.field,
									),
								)
							: formDataRef.current
					}
					onApply={applyEditorDraftPatch}
					onClose={() => setPendingEditorDraftPatch(null)}
				/>
			) : null}
			<UnsavedChangesGuard
				when={isNew ? hasUnsavedNewEntry : isDirty || editsNotKept || outsideListsUnsent}
				saveBeforeLeaving={isNew ? undefined : saveBeforeLeaving}
				isUnsaved={room ? readRoomUnsaved : undefined}
			/>
		</form>
	);

	return (
		<SaveAttemptedContext.Provider value={saveAttempted}>
			<EntryTermsProvider
				collection={collection}
				newEntryRef={newEntryTermsRef}
				entryId={item?.id}
				entryLocale={item?.locale ?? entryLocale ?? undefined}
				defaultLocale={i18n?.defaultLocale}
				canEdit={canEditEntry}
				canManageTaxonomies={hasContentPermission(currentUser, "taxonomies:manage")}
				isLive={isLive}
				onChange={isNew ? handleTermsChange : undefined}
				onUnsentChange={setTermsUnsent}
				onShowInSettings={() => revealField("taxonomies")}
			>
				<BylineDirectoryContext.Provider value={bylineDirectory}>
					{form}
				</BylineDirectoryContext.Provider>
			</EntryTermsProvider>
		</SaveAttemptedContext.Provider>
	);
}

function ContentEditorSettingsResizeHandle({ panelId }: { panelId: string }) {
	const { t } = useLingui();
	const { side, width, minWidth, maxWidth, setWidth } = useSidebar();

	const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
		let nextWidth: number;
		switch (event.key) {
			case "ArrowLeft":
				nextWidth = width + (side === "right" ? 1 : -1) * EDITOR_SETTINGS_KEYBOARD_STEP_PX;
				break;
			case "ArrowRight":
				nextWidth = width + (side === "left" ? 1 : -1) * EDITOR_SETTINGS_KEYBOARD_STEP_PX;
				break;
			case "Home":
				nextWidth = minWidth;
				break;
			case "End":
				nextWidth = maxWidth;
				break;
			default:
				return;
		}

		event.preventDefault();
		setWidth(nextWidth);
	};

	return (
		<Sidebar.ResizeHandle
			role="separator"
			aria-label={t`Resize settings panel`}
			aria-orientation="vertical"
			aria-controls={panelId}
			aria-valuemin={minWidth}
			aria-valuemax={maxWidth}
			aria-valuenow={width}
			className="touch-none"
			onKeyDown={handleKeyDown}
		/>
	);
}

/**
 * Opens the settings sheet when a portable-text block requests sidebar
 * space below the mobile breakpoint, and restores the sheet's prior
 * open/closed state when the block panel closes. Renders nothing.
 */
function MobileBlockSidebarSync({ active }: { active: boolean }) {
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	const prevActiveRef = React.useRef(active);
	const prevIsMobileRef = React.useRef(isMobile);
	const priorOpenRef = React.useRef<boolean | null>(null);

	React.useEffect(() => {
		const becameActive = active && !prevActiveRef.current;
		const becameInactive = !active && prevActiveRef.current;
		const becameMobileWithActivePanel = active && isMobile && !prevIsMobileRef.current;
		prevActiveRef.current = active;
		prevIsMobileRef.current = isMobile;

		if (!isMobile) {
			priorOpenRef.current = null;
			if (openMobile) setOpenMobile(false);
			return;
		}

		if (becameInactive) {
			setOpenMobile(priorOpenRef.current ?? false);
			priorOpenRef.current = null;
			return;
		}

		if (becameActive || becameMobileWithActivePanel) {
			priorOpenRef.current = openMobile;
			setOpenMobile(true);
		}
	}, [active, isMobile, openMobile, setOpenMobile]);

	return null;
}

/**
 * Kumo closes its mobile sheet whenever focus leaves the sheet DOM. Keep it
 * open when focus moves into a portaled control, and keep those overlays above
 * the sheet's z-50 layer.
 */
function MobileSidebarPortalGuard() {
	const { isMobile, openMobile, setOpenMobile } = useSidebar();

	React.useEffect(() => {
		if (!isMobile || !openMobile) return;
		const nestedOverlaySelector =
			'[role="dialog"], [role="listbox"], [role="menu"], .kumo-tooltip-popup';
		const keepSheetOpen = () => queueMicrotask(() => setOpenMobile(true));
		const reopenSheetAfterDismiss = () => setTimeout(setOpenMobile, 0, true);
		const promotePortal = (element: Element) => {
			const overlay =
				element.closest(nestedOverlaySelector) ?? element.querySelector(nestedOverlaySelector);
			const portal = overlay?.closest<HTMLElement>("[data-base-ui-portal]");
			if (!portal) return;
			portal.style.position = "relative";
			portal.style.zIndex = "60";
		};

		const handleFocusOut = (event: FocusEvent) => {
			const source = event.target;
			const destination = event.relatedTarget;
			if (!(source instanceof Element)) return;

			// dnd-kit briefly blurs and then restores the activator after a
			// pointer drop. Kumo interprets the null relatedTarget as leaving the
			// sheet and closes it before focus is restored. Keep this transient
			// sortable-handle blur inside the mobile settings interaction.
			if (source.closest("[data-sortable-handle]") && destination === null) {
				event.stopPropagation();
				keepSheetOpen();
				return;
			}
			if (source.closest("[data-keep-mobile-sidebar-open]") && destination === null) {
				event.stopPropagation();
				keepSheetOpen();
				return;
			}

			if (!(destination instanceof Element)) return;

			const sheet = source.closest('nav[data-sidebar="sidebar"][data-mobile="true"]');
			if (!sheet || sheet.contains(destination)) return;
			if (!destination.closest(nestedOverlaySelector)) return;

			promotePortal(destination);
			keepSheetOpen();
		};

		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const target = event.target;
			if (!(target instanceof Element)) return;

			// Escape cancels a keyboard drag, but Kumo also treats it as a request
			// to dismiss the mobile sheet. Let dnd-kit receive the key while
			// restoring the sheet after its dismissal handler runs.
			if (target.closest('[data-sortable-handle][data-sorting="true"]')) {
				reopenSheetAfterDismiss();
				return;
			}

			if (!target.closest(nestedOverlaySelector)) return;
			keepSheetOpen();
		};

		document.addEventListener("focusout", handleFocusOut, true);
		document.addEventListener("keydown", handleKeyDown, true);
		const portalObserver = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (node instanceof Element) promotePortal(node);
				}
			}
		});
		portalObserver.observe(document.body, { childList: true, subtree: true });
		document
			.querySelectorAll<HTMLElement>("[data-base-ui-portal]")
			.forEach((portal) => promotePortal(portal));
		return () => {
			document.removeEventListener("focusout", handleFocusOut, true);
			document.removeEventListener("keydown", handleKeyDown, true);
			portalObserver.disconnect();
		};
	}, [isMobile, openMobile, setOpenMobile]);

	return null;
}

/** How long a reveal waits for a section that joins the panel once it loads, as Taxonomies does. */
const REVEAL_WAIT_FRAMES = 120;

/**
 * Carries out a reveal from inside the sidebar's context: opens the settings panel, or the sheet
 * below lg, for a target in it, waits for it to finish opening, then scrolls to the target, tints
 * it and focuses it. For a setting that is the field marked `data-reveal-field` around its
 * control, or its whole section. Each request is tried once.
 */
function FieldRevealer({
	request,
	panelId,
	openToken,
	onRevealPanel,
}: {
	request: RevealRequest | null;
	panelId: string;
	/** Advances once the sidebar finishes opening, after its own mobile autofocus. */
	openToken: number;
	/** Opens the desktop panel. */
	onRevealPanel: () => void;
}) {
	const { isMobile, open, openMobile, setOpenMobile } = useSidebar();
	const startedRef = React.useRef<{ token: number; mobile: boolean } | null>(null);
	const waitingTokenRef = React.useRef<number | null>(null);
	const triedRef = React.useRef<number | null>(null);
	const revealPanel = useStableCallback(onRevealPanel);
	const focused = useStableCallback(() => request?.onFocused?.());

	React.useEffect(() => {
		if (!request || triedRef.current === request.token) return;
		const { target, section } = request;
		const started = startedRef.current;
		if (started?.token !== request.token || started.mobile !== isMobile) {
			startedRef.current = { token: request.token, mobile: isMobile };
			if (section) {
				waitingTokenRef.current = (isMobile ? openMobile : open) ? null : openToken;
				revealPanel();
				if (isMobile) setOpenMobile(true);
			} else if (isMobile && openMobile) {
				setOpenMobile(false);
			}
		}
		if (section && (!(isMobile ? openMobile : open) || waitingTokenRef.current === openToken)) {
			return;
		}
		let frame = 0;
		let framesLeft = REVEAL_WAIT_FRAMES;
		const show = () => {
			if (triedRef.current === request.token) return;
			if (target.kind === "setting") {
				const panel = document.getElementById(panelId);
				const marker = panel?.querySelector<HTMLElement>(`[data-settings-field="${target.alias}"]`);
				const field = marker?.closest<HTMLElement>("[data-reveal-field]");
				const area =
					field ?? panel?.querySelector<HTMLElement>(`[data-settings-section="${target.section}"]`);
				if (!area && --framesLeft > 0) {
					frame = requestAnimationFrame(show);
					return;
				}
				triedRef.current = request.token;
				if (!area) return;
				tintRevealed(area, field ? "field" : "section");
				bringIntoView(area);
				const control = focusableIn(marker);
				if (!control || control.closest("[inert]")) return;
				if (request.focus) {
					control.focus({ preventScroll: true });
					if (document.activeElement !== control) return;
				}
				focused();
				return;
			}
			triedRef.current = request.token;
			if (target.kind === "invalid") {
				const field = target.control.closest<HTMLElement>("[data-editorial-field]");
				if (field) tintRevealed(field, "field");
				target.control.reportValidity();
				return;
			}
			const element =
				document.getElementById(`field-${target.path}`) ??
				document.querySelector<HTMLElement>(`[data-editorial-field="${CSS.escape(target.field)}"]`);
			if (!element) return;
			const wholeField = target.path === target.field;
			const control = wholeField ? fieldControl(target.field, element) : focusableIn(element);
			const fieldFrame = element.closest<HTMLElement>("[data-editorial-field]") ?? element;
			tintRevealed(wholeField ? fieldFrame : (element.parentElement ?? element), "field");
			bringIntoView(element);
			if (request.focus && control && !control.closest("[inert]")) {
				control.focus({ preventScroll: true });
			}
			focused();
		};
		frame = requestAnimationFrame(show);
		return () => cancelAnimationFrame(frame);
	}, [
		request,
		panelId,
		openToken,
		isMobile,
		open,
		openMobile,
		setOpenMobile,
		revealPanel,
		focused,
	]);

	return null;
}

/** Tells the revision view whether the phone settings sheet is open, and lets it close the sheet. */
function RevisionViewSheetSync({
	sheetRef,
}: {
	sheetRef: React.MutableRefObject<RevisionViewSheet | null>;
}) {
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	React.useLayoutEffect(() => {
		sheetRef.current = { isOpen: isMobile && openMobile, close: () => setOpenMobile(false) };
	}, [sheetRef, isMobile, openMobile, setOpenMobile]);
	React.useLayoutEffect(
		() => () => {
			sheetRef.current = null;
		},
		[sheetRef],
	);
	return null;
}

function EditorSaveError({ message, title }: { message: string; title?: string }) {
	const { t } = useLingui();
	const [dismissed, setDismissed] = React.useState(false);
	if (dismissed) return null;
	return (
		<Banner
			variant="error"
			role="alert"
			className="rounded-none"
			title={title ?? t`Failed to save`}
			description={message}
			action={
				<Button
					type="button"
					variant="ghost"
					shape="square"
					size="sm"
					aria-label={t`Dismiss save error`}
					onClick={() => setDismissed(true)}
					icon={<X />}
				/>
			}
		/>
	);
}

/**
 * "Settings" trigger for the mobile sheet. Lives in the editor strip,
 * which sits inside the Sidebar.Provider, so it can reach the context.
 */
function MobileSettingsButton({
	buttonRef,
	panelId,
	disabled,
}: {
	buttonRef?: React.Ref<HTMLButtonElement>;
	panelId: string;
	disabled?: boolean;
}) {
	const { side, openMobile, toggleSidebar } = useSidebar();
	return (
		<SettingsPanelToggle
			open={openMobile}
			side={side}
			onClick={toggleSidebar}
			controls={panelId}
			buttonRef={buttonRef}
			disabled={disabled}
			className="max-sm:w-full"
		/>
	);
}

function MobileSettingsCloseButton() {
	const { t } = useLingui();
	const { setOpenMobile } = useSidebar();
	return (
		<Button
			type="button"
			variant="ghost"
			shape="square"
			icon={<X />}
			aria-label={t`Close settings`}
			onClick={() => setOpenMobile(false)}
		/>
	);
}

/** One element for every render, which keeps the memoized settings panel from rendering again. */
const SHEET_CLOSE_BUTTON = <MobileSettingsCloseButton />;

interface FieldRendererProps {
	name: string;
	field: FieldDescriptor;
	value: unknown;
	onChange: (name: string, value: unknown) => void;
	/** Callback when a portableText editor is ready.
	 * Called with the editor on mount, and with `null` on unmount. */
	onEditorReady?: (editor: Editor | null) => void;
	/** Called with true when a portableText value can't be edited, so no editor gets ready. */
	onUneditableChange?: (uneditable: boolean) => void;
	/** Editorial comment hooks for a Portable Text field's editor. */
	editorialComments?: PortableTextEditorProps["editorialComments"];
	/** Minimal chrome - hides toolbar, fades labels, removes borders */
	minimal?: boolean;
	/** Plugin block types available for insertion in Portable Text fields */
	pluginBlocks?: PluginBlockDef[];
	/** Callback when a block node requests sidebar space */
	onBlockSidebarOpen?: (panel: BlockSidebarPanel) => void;
	/** Callback when a block node closes its sidebar, with the panel it opened */
	onBlockSidebarClose?: (panel: BlockSidebarPanel) => void;
	/** Admin manifest for resolving sandboxed field widget elements */
	manifest?: import("../lib/api/client.js").AdminManifest | null;
	/** Staged reference selections for every reference field, by field slug. */
	referenceState?: Record<string, ReferenceGroupState>;
	/** Replace a reference field's staged current selection. */
	onReferenceChange?: (fieldSlug: string, rows: ReferenceEntryRow[]) => void;
	/** Page the rest of a relation's hydrated set. */
	onLoadMoreReferences?: (group: string) => void;
	/** Clear a reference field's load error so paging resumes from the same cursor. */
	onRetryReferences?: (fieldSlug: string) => void;
	/** Locale of the editing entry; threaded to reference pickers. */
	entryLocale?: string | null;
	/** Render the value without accepting edits. */
	readOnly?: boolean;
	timezone: string;
	/** Render this string field as the page's large title. */
	isDocumentTitle?: boolean;
	/** The title of a page with no body, which is set smaller. */
	compactTitle?: boolean;
	titleInputRef?: React.Ref<HTMLTextAreaElement>;
	/** Enter, or ArrowDown at the end of the page title, moves on. */
	onDocumentTitleExit?: () => boolean;
	/** Render this text field as the header's lead text. */
	isLead?: boolean;
	/** Render this image field at the header column's width. */
	coverImage?: boolean;
	/** Draws a cover image's comment control among its actions. */
	renderCoverComments?: (place: "photo" | "prompt") => React.ReactNode;
	/** The id of the label the field's frame draws, for a control that draws none. */
	labelledBy?: string;
	/** The id of the frame's message about the field's value, which marks the control invalid. */
	errorId?: string;
	/** The settings panel, where a text field starts shorter. */
	place?: "panel";
	/** Lay out this Portable Text field as the page's body, below the title. */
	isDocumentBody?: boolean;
	/** Where the body's toolbar renders, pinned to the top of the page. */
	toolbarSlot?: HTMLElement | null;
	/** The direction the entry reads in. */
	contentDir?: "ltr" | "rtl";
	/** ArrowUp from the body's first line, to move back to the title. */
	onArrowUpAtStart?: () => void;
	/** Binds a rich-text field's editor to the room, which then owns its content. */
	collaboration?: RichTextBinding;
	/** Draws a field that a blocks field lays out: no label of its own, and quiet until reached for. */
	chrome?: FieldChrome;
	/** For a blocks field: shows its problems and focuses one, as Save does. */
	blockReveal?: BlockReveal;
	focusField?: string;
	onFieldFocused?: () => void;
}

function quietControlProps(chrome: FieldChrome, required: boolean | undefined) {
	return {
		"aria-labelledby": chrome.labelledBy,
		"aria-describedby": chrome.describedBy,
		"aria-invalid": chrome.invalid || undefined,
		// Native `required` would let the browser stop the editor's form before its own messages show.
		"aria-required": required || undefined,
		"data-empty-issue": chrome.emptyIssue || undefined,
		placeholder: chrome.placeholder,
	};
}

/**
 * Kumo's Select keeps `aria-describedby`, `aria-invalid` and `aria-required` off its trigger, so
 * they are set on it here. A native `required` would also mark the trigger, but the browser then
 * shows its message at Base UI's hidden input, away from the field.
 */
function DescribedSelect({
	chrome,
	required,
	children,
}: {
	chrome?: FieldChrome;
	required: boolean | undefined;
	children: React.ReactNode;
}) {
	const ref = React.useRef<HTMLDivElement>(null);
	React.useLayoutEffect(() => {
		const trigger = ref.current?.querySelector('[role="combobox"]');
		if (!trigger) return;
		if (chrome?.describedBy) trigger.setAttribute("aria-describedby", chrome.describedBy);
		else if (chrome) trigger.removeAttribute("aria-describedby");
		if (chrome?.invalid) trigger.setAttribute("aria-invalid", "true");
		else if (chrome) trigger.removeAttribute("aria-invalid");
		if (required) trigger.setAttribute("aria-required", "true");
		else trigger.removeAttribute("aria-required");
	});
	return (
		<div ref={ref} className="contents">
			{children}
		</div>
	);
}

/**
 * Shows `meta`, such as a character count, where the blocks field keeps the control's count: on its
 * label's line, or at the end of its own line, which show it while the control has focus. A control
 * with no room for it, such as a table cell, shows none.
 */
function QuietControl({
	meta,
	slotId,
	children,
}: {
	meta?: React.ReactNode;
	slotId?: string;
	children: React.ReactNode;
}) {
	const [slots, setSlots] = React.useState<readonly HTMLElement[]>([]);
	React.useLayoutEffect(() => {
		setSlots(
			slotId
				? [...document.querySelectorAll<HTMLElement>("[data-count-slot]")].filter(
						(slot) => slot.dataset.countSlot === slotId,
					)
				: [],
		);
	}, [slotId]);
	return (
		<>
			{children}
			{meta && slots.map((slot, index) => createPortal(meta, slot, index))}
		</>
	);
}

/** A text area that starts one line tall and grows with its content. */
function GrowingTextArea({
	value,
	...props
}: React.ComponentProps<typeof InputArea> & { value: string }) {
	const ref = React.useRef<HTMLTextAreaElement>(null);
	const fit = React.useCallback(() => {
		const element = ref.current;
		if (!element) return;
		element.style.height = "auto";
		element.style.height = `${element.scrollHeight}px`;
	}, []);

	React.useLayoutEffect(fit, [fit, value]);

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

	return <InputArea ref={ref} rows={1} value={value} {...props} />;
}

/**
 * Render field based on type
 */
function FieldRenderer({
	name,
	field,
	value,
	onChange,
	onEditorReady,
	onUneditableChange,
	editorialComments,
	minimal,
	pluginBlocks,
	onBlockSidebarOpen,
	onBlockSidebarClose,
	manifest,
	referenceState,
	onReferenceChange,
	onLoadMoreReferences,
	onRetryReferences,
	entryLocale,
	readOnly = false,
	timezone,
	isDocumentTitle = false,
	compactTitle = false,
	titleInputRef,
	onDocumentTitleExit,
	isLead = false,
	coverImage = false,
	renderCoverComments,
	labelledBy,
	errorId,
	place,
	isDocumentBody = false,
	toolbarSlot,
	contentDir,
	onArrowUpAtStart,
	collaboration,
	chrome,
	blockReveal,
	focusField,
	onFieldFocused,
}: FieldRendererProps) {
	const { t } = useLingui();
	const pluginAdmins = usePluginAdmins();
	const label = getFieldLabel(name, field);
	const id = `field-${name}`;
	const labelClass = minimal ? "text-kumo-subtle/50 text-xs font-normal" : undefined;
	const quiet = chrome ? quietControlProps(chrome, field.required) : undefined;

	const handleChange = React.useCallback((v: unknown) => onChange(name, v), [onChange, name]);
	if (field.kind === "unsupported") {
		if (chrome) {
			return (
				<p
					id={id}
					aria-describedby={chrome.describedBy}
					className="px-2 text-xs leading-4 text-kumo-subtle"
				>
					{t`This field cannot be edited by this version of EmDash.`}
				</p>
			);
		}
		return (
			<div className="grid gap-2">
				<p className="text-base font-medium">{label}</p>
				<p className="text-xs leading-4 text-kumo-subtle">
					{t`This field cannot be edited by this version of EmDash.`}
				</p>
			</div>
		);
	}

	if (field.widget && field.widget.indexOf(":") <= 0) {
		console.warn(
			`[emdash] Field "${name}" has widget "${field.widget}" but it should use the format "pluginId:widgetName". Falling back to default editor.`,
		);
	}
	const widget = resolvePluginFieldWidget(field.widget, pluginAdmins, manifest);
	if (widget?.type === "trusted") {
		const PluginField = widget.component;
		return (
			<PluginFieldErrorBoundary fieldKind={field.kind}>
				<PluginField
					value={value}
					onChange={handleChange}
					label={label}
					id={id}
					required={field.required}
					options={field.options}
					validation={field.validation}
					minimal={minimal}
				/>
			</PluginFieldErrorBoundary>
		);
	}
	if (widget?.type === "sandboxed") {
		return (
			<PluginFieldErrorBoundary fieldKind={field.kind}>
				<BlockKitFieldWidget
					label={label}
					labelledBy={chrome?.labelledBy}
					elements={widget.elements}
					value={value}
					onChange={handleChange}
				/>
			</PluginFieldErrorBoundary>
		);
	}

	if (LIST_FIELD_KINDS.has(field.kind) && isNonListValue(value)) {
		return (
			<NonListFieldValue id={id} label={label} value={value} onReplace={() => handleChange([])} />
		);
	}

	switch (field.kind) {
		case "string": {
			const text = typeof value === "string" ? value : "";
			const length = lengthConstraints(field.validation);
			const tooLong = isOutOfBounds(text.length, length, typeof value === "string");
			const hint = hasBounds(length) ? (
				<LengthHint count={text.length} bounds={length} />
			) : undefined;
			const isSlug = field.type === "slug";
			const boxDir = isSlug ? "ltr" : text ? "auto" : undefined;
			const boxPlaceholder = isSlug ? undefined : t`Enter text...`;
			if (quiet) {
				return (
					<QuietControl meta={hint} slotId={chrome?.countSlotId}>
						<Input
							id={id}
							value={text}
							onChange={(e) => handleChange(e.target.value)}
							maxLength={length.max}
							dir="auto"
							{...quiet}
							className={cn(QUIET_INPUT, chrome?.heading && QUIET_HEADING)}
						/>
					</QuietControl>
				);
			}
			if (isDocumentTitle && !minimal && labelledBy) {
				return (
					<HeaderTitle
						ref={titleInputRef}
						id={id}
						labelledBy={labelledBy}
						value={text}
						onChange={handleChange}
						onExit={onDocumentTitleExit}
						compact={compactTitle}
						required={field.required}
						maxLength={length.max}
						invalid={tooLong || Boolean(errorId)}
						describedBy={errorId}
						description={hint}
						error={boundsError(hint, tooLong)}
					/>
				);
			}
			return (
				<Input
					label={<span className={labelClass}>{label}</span>}
					id={id}
					value={text}
					onChange={(e) => handleChange(e.target.value)}
					required={field.required}
					maxLength={length.max}
					aria-invalid={tooLong || Boolean(errorId) || undefined}
					aria-describedby={errorId}
					description={hint}
					error={boundsError(hint, tooLong)}
					dir={boxDir}
					placeholder={boxPlaceholder}
					className={
						minimal
							? "border-0 bg-transparent px-0 text-lg font-medium focus-visible:ring-0 focus-visible:ring-offset-0"
							: undefined
					}
				/>
			);
		}

		case "number": {
			const range = rangeConstraints(field.validation);
			const outOfRange = typeof value === "number" && isOutOfBounds(value, range, true);
			const hint = hasBounds(range) ? <RangeHint bounds={range} /> : undefined;
			if (quiet) {
				return (
					<QuietControl meta={hint} slotId={chrome?.countSlotId}>
						<Input
							id={id}
							type="number"
							step={field.integer ? "1" : "any"}
							value={typeof value === "number" ? value : ""}
							onChange={(e) => handleChange(e.target.value ? Number(e.target.value) : null)}
							min={range.min}
							max={range.max}
							{...quiet}
							className={QUIET_INPUT}
						/>
					</QuietControl>
				);
			}
			return (
				<Input
					label={<span className={labelClass}>{label}</span>}
					id={id}
					type="number"
					step={field.integer ? "1" : "any"}
					value={typeof value === "number" ? value : ""}
					onChange={(e) => handleChange(e.target.value ? Number(e.target.value) : null)}
					required={field.required}
					min={range.min}
					max={range.max}
					aria-invalid={outOfRange || Boolean(errorId) || undefined}
					aria-describedby={errorId}
					description={hint}
					error={boundsError(hint, outOfRange)}
				/>
			);
		}

		case "boolean":
			if (chrome) {
				return (
					<div className="flex min-h-8 items-center px-2">
						<Switch
							id={id}
							checked={Boolean(value)}
							onCheckedChange={handleChange}
							aria-labelledby={chrome.labelledBy}
							aria-describedby={chrome.describedBy}
						/>
					</div>
				);
			}
			return (
				<div className="w-fit max-w-full">
					<Switch id={id} label={label} checked={Boolean(value)} onCheckedChange={handleChange} />
				</div>
			);

		case "portableText": {
			const imageDarkVariant = !Array.isArray(field.options) && field.options?.darkVariant === true;
			if (chrome) {
				return (
					<div
						id={id}
						role="group"
						aria-labelledby={chrome.labelledBy}
						aria-describedby={chrome.describedBy}
					>
						<PortableTextEditor
							value={Array.isArray(value) ? value : []}
							onChange={handleChange}
							placeholder={t`Start writing, or type '/' for commands`}
							aria-labelledby={chrome.labelledBy}
							className="bg-kumo-control [--emdash-editor-surface:var(--color-kumo-control)] focus-within:border-kumo-focus/50"
							pluginBlocks={pluginBlocks}
							onEditorReady={onEditorReady}
							editorialComments={editorialComments}
							onBlockSidebarOpen={onBlockSidebarOpen}
							onBlockSidebarClose={onBlockSidebarClose}
							editable={!readOnly}
							imageDarkVariant={imageDarkVariant}
						/>
					</div>
				);
			}
			const labelId = `${id}-label`;
			return (
				<div id={id} className={cn(!minimal && !isDocumentBody && "grid gap-2")}>
					{!minimal &&
						(isDocumentBody ? (
							<span id={labelId} className="sr-only">
								{label}
							</span>
						) : (
							<Label>
								<span id={labelId}>{label}</span>
							</Label>
						))}
					<PortableTextEditor
						value={Array.isArray(value) ? value : []}
						onChange={handleChange}
						placeholder={t`Start writing, or type '/' for commands`}
						aria-labelledby={labelId}
						variant={isDocumentBody && !minimal ? "document" : "boxed"}
						onArrowUpAtStart={onArrowUpAtStart}
						className={cn(
							!minimal &&
								!isDocumentBody &&
								"bg-kumo-control [--emdash-editor-surface:var(--color-kumo-control)] focus-within:ring-kumo-focus/50 focus-within:ring-[1.5px]",
						)}
						pluginBlocks={pluginBlocks}
						onEditorReady={onEditorReady}
						onUneditableChange={onUneditableChange}
						editorialComments={editorialComments}
						minimal={minimal}
						onBlockSidebarOpen={onBlockSidebarOpen}
						onBlockSidebarClose={onBlockSidebarClose}
						editable={!readOnly}
						collaboration={collaboration}
						imageDarkVariant={imageDarkVariant}
						toolbarSlot={isDocumentBody ? toolbarSlot : undefined}
						emptyDir={isDocumentBody ? contentDir : undefined}
					/>
				</div>
			);
		}

		case "richText": {
			const text = typeof value === "string" ? value : "";
			const length = lengthConstraints(field.validation);
			const tooLong = isOutOfBounds(text.length, length, typeof value === "string");
			const hint = hasBounds(length) ? (
				<LengthHint count={text.length} bounds={length} />
			) : undefined;
			if (isLead && labelledBy) {
				return (
					<HeaderLead
						id={id}
						label={label}
						labelledBy={labelledBy}
						value={text}
						onChange={handleChange}
						required={field.required}
						maxLength={length.max}
						invalid={tooLong || Boolean(errorId)}
						describedBy={errorId}
						description={hint}
						error={boundsError(hint, tooLong)}
					/>
				);
			}
			if (quiet) {
				return (
					<QuietControl meta={hint} slotId={chrome?.countSlotId}>
						<GrowingTextArea
							id={id}
							value={text}
							onChange={(e) => handleChange(e.target.value)}
							maxLength={length.max}
							dir="auto"
							{...quiet}
							className={cn(QUIET_TEXTAREA, chrome?.heading && QUIET_HEADING)}
						/>
					</QuietControl>
				);
			}
			return (
				<InputArea
					label={label}
					id={id}
					value={text}
					onChange={(e) => handleChange(e.target.value)}
					rows={textareaRows(field.options, place === "panel" ? 3 : 10)}
					maxLength={length.max}
					aria-invalid={tooLong || Boolean(errorId) || undefined}
					{...describedByProps(errorId)}
					description={hint}
					error={boundsError(hint, tooLong)}
					dir={text ? "auto" : undefined}
					placeholder={t`Enter plain text...`}
				/>
			);
		}

		case "select": {
			const selectOptions = Array.isArray(field.options) ? field.options : [];
			const selectItems: Record<string, string> = {};
			for (const opt of selectOptions) {
				selectItems[opt.value] = opt.label;
			}
			if (chrome) {
				return (
					<DescribedSelect chrome={chrome} required={field.required}>
						<Select
							id={id}
							aria-labelledby={chrome.labelledBy}
							placeholder={chrome.placeholder}
							value={typeof value === "string" && value ? value : null}
							onValueChange={(v) => handleChange(v ?? "")}
							items={selectItems}
							alignOffset={QUIET_SELECT_ALIGN_OFFSET}
							className={cn(
								QUIET_SELECT,
								// A long option shortens to fit the row instead of widening it.
								"min-w-0",
								chrome.emptyIssue
									? "[&_[data-placeholder]]:text-kumo-danger!"
									: chrome.placeholderSays && "[&_[data-placeholder]]:text-kumo-subtle!",
							)}
						>
							{selectOptions.map((opt) => (
								<Select.Option key={opt.value} value={opt.value} className={QUIET_OPTION}>
									{opt.label}
								</Select.Option>
							))}
						</Select>
					</DescribedSelect>
				);
			}
			return (
				<DescribedSelect required={field.required}>
					<Select
						id={id}
						label={label}
						value={typeof value === "string" ? value : ""}
						onValueChange={(v) => handleChange(v ?? "")}
						items={selectItems}
					>
						{selectOptions.map((opt) => (
							<Select.Option key={opt.value} value={opt.value}>
								{opt.label}
							</Select.Option>
						))}
					</Select>
				</DescribedSelect>
			);
		}

		case "multiSelect": {
			const multiSelectOptions = Array.isArray(field.options) ? field.options : [];
			const selected: string[] = Array.isArray(value) ? (value as string[]) : [];
			const checkboxes = multiSelectOptions.map((opt) => {
				const isChecked = selected.includes(opt.value);
				return (
					<Checkbox
						key={opt.value}
						label={opt.label}
						checked={isChecked}
						onCheckedChange={(checked) => {
							const next = checked
								? [...selected, opt.value]
								: selected.filter((v) => v !== opt.value);
							handleChange(next);
						}}
					/>
				);
			});
			if (chrome) {
				return (
					<fieldset
						id={id}
						aria-labelledby={chrome.labelledBy}
						aria-describedby={chrome.describedBy}
						className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 px-2 py-1.5"
					>
						{checkboxes}
					</fieldset>
				);
			}
			return (
				<fieldset>
					<Label className={labelClass}>{label}</Label>
					<div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{checkboxes}</div>
				</fieldset>
			);
		}

		case "datetime": {
			const dateValue = toDatetimeLocalInputValue(value, timezone);
			return (
				<Input
					label={quiet ? undefined : label}
					id={id}
					type="datetime-local"
					value={dateValue}
					onChange={(e) => {
						try {
							handleChange(fromDatetimeLocalInputValue(e.target.value, timezone));
						} catch {
							handleChange(e.target.value);
						}
					}}
					required={quiet ? undefined : field.required}
					aria-invalid={errorId ? true : undefined}
					aria-describedby={errorId}
					{...quiet}
					className={
						quiet
							? cn(
									QUIET_DATE,
									!dateValue && "focus:text-kumo-default",
									!dateValue && (chrome?.emptyIssue ? "text-kumo-danger" : "text-kumo-placeholder"),
								)
							: undefined
					}
				/>
			);
		}

		case "image": {
			// value is either an ImageFieldValue object, a legacy string URL, or undefined
			const imageValue =
				value != null && typeof value === "object" ? (value as ImageFieldValue) : undefined;
			return (
				<ImageFieldRenderer
					id={id}
					label={label}
					value={imageValue}
					onChange={handleChange}
					required={field.required}
					allowedMimeTypes={
						Array.isArray(field.validation?.allowedMimeTypes)
							? (field.validation.allowedMimeTypes as string[])
							: undefined
					}
					fieldId={field.id}
					blockType={field.blockType}
					blockVersion={field.blockVersion}
					variant={coverImage ? "cover" : "default"}
					darkVariant={!Array.isArray(field.options) && field.options?.darkVariant === true}
					labelledBy={chrome?.labelledBy ?? (coverImage ? labelledBy : undefined)}
					renderComments={renderCoverComments}
					disabled={coverImage && readOnly}
					describedBy={chrome?.describedBy}
					invalid={chrome?.emptyIssue}
					thumbnail={chrome?.thumbnail}
				/>
			);
		}

		case "file": {
			// value is either a FileFieldValue object or undefined.
			// The file field type was unusable before this PR (rendered as a text input
			// that produced raw strings nobody could meaningfully save), so there is no
			// "legacy string" data to preserve here.
			const fileValue =
				value != null && typeof value === "object" ? (value as FileFieldValue) : undefined;
			return (
				<FileFieldRenderer
					id={id}
					label={label}
					value={fileValue}
					onChange={handleChange}
					required={field.required}
					allowedMimeTypes={
						Array.isArray(field.validation?.allowedMimeTypes)
							? (field.validation.allowedMimeTypes as string[])
							: undefined
					}
					fieldId={field.id}
					blockType={field.blockType}
					blockVersion={field.blockVersion}
					labelledBy={chrome?.labelledBy}
					describedBy={chrome?.describedBy}
					invalid={chrome?.emptyIssue}
				/>
			);
		}

		case "repeater": {
			const validation = field.validation;
			const subFields = (validation?.subFields ?? []) as Array<{
				slug: string;
				type: string;
				label: string;
				required?: boolean;
				options?: string[];
				validation?: { allowedMimeTypes?: string[] };
				darkVariant?: boolean;
			}>;
			return (
				<RepeaterField
					fieldId={field.id}
					blockType={field.blockType}
					blockVersion={field.blockVersion}
					label={label}
					id={id}
					value={value}
					onChange={handleChange}
					required={field.required}
					subFields={subFields}
					timezone={timezone}
					minItems={typeof validation?.minItems === "number" ? validation.minItems : undefined}
					maxItems={typeof validation?.maxItems === "number" ? validation.maxItems : undefined}
				/>
			);
		}

		case "reference": {
			const bound = boundReference(field);
			// For a bound field the manifest reports the relation's own cardinality
			// here; the field row's `multiple` is only the create-time input that set
			// it, and a later schema edit can rewrite the row without it.
			const multiple = field.validation?.multiple !== false;
			// A reference field created before relations existed keeps its own column
			// holding one entry id, so it stays the text input it has always been
			// until an admin gives it a target collection.
			if (!bound) {
				if (quiet) {
					return (
						<Input
							id={id}
							value={typeof value === "string" ? value : ""}
							onChange={(e) => handleChange(e.target.value)}
							dir="auto"
							{...quiet}
							className={QUIET_INPUT}
						/>
					);
				}
				return (
					<Input
						label={label}
						id={id}
						value={typeof value === "string" ? value : ""}
						onChange={(e) => handleChange(e.target.value)}
						required={field.required}
						aria-invalid={errorId ? true : undefined}
						aria-describedby={errorId}
						dir="auto"
						description={t`Holds an entry ID. Set a target collection under Content Types to pick entries instead.`}
					/>
				);
			}
			return (
				<div data-emdash-outside="references">
					<ReferenceFieldRenderer
						label={label}
						labelledBy={chrome?.labelledBy}
						labelClass={labelClass}
						required={field.required}
						targetCollection={bound.targetCollection}
						multiple={multiple}
						reorderable={field.validation?.relationSide !== "child"}
						state={referenceState?.[name]}
						onChange={(rows) => onReferenceChange?.(name, rows)}
						onLoadMore={() => onLoadMoreReferences?.(name)}
						onRetry={() => onRetryReferences?.(name)}
						entryLocale={entryLocale}
					/>
				</div>
			);
		}

		case "blocks": {
			const allowedTypes = Array.isArray(field.validation?.allowedTypes)
				? field.validation.allowedTypes.filter(
						(blockType): blockType is string => typeof blockType === "string",
					)
				: [];
			const retiredTypes = Array.isArray(field.validation?.retiredTypes)
				? field.validation.retiredTypes.filter(
						(blockType): blockType is string => typeof blockType === "string",
					)
				: [];
			return (
				<BlocksField
					id={id}
					fieldId={field.id}
					fieldPath={name}
					label={label}
					value={value}
					onChange={handleChange}
					blockTypes={field.blockTypes ?? []}
					allowedTypes={allowedTypes}
					retiredTypes={retiredTypes}
					minItems={
						typeof field.validation?.minItems === "number" ? field.validation.minItems : undefined
					}
					maxItems={
						typeof field.validation?.maxItems === "number" ? field.validation.maxItems : undefined
					}
					readOnly={readOnly}
					reveal={blockReveal}
					focusField={focusField}
					onFieldFocused={onFieldFocused}
					renderField={({
						name: nestedName,
						field: nestedField,
						value: nestedValue,
						onChange: onNestedChange,
						chrome: nestedChrome,
					}) => (
						<FieldRenderer
							name={nestedName}
							field={nestedField}
							value={nestedValue}
							onChange={(_fieldName, nextValue) => onNestedChange(nextValue)}
							minimal={minimal}
							pluginBlocks={pluginBlocks}
							onBlockSidebarOpen={onBlockSidebarOpen}
							onBlockSidebarClose={onBlockSidebarClose}
							manifest={manifest}
							readOnly={readOnly}
							timezone={timezone}
							chrome={nestedChrome}
						/>
					)}
				/>
			);
		}

		case "json": {
			const jsonString =
				typeof value === "string" ? value : value != null ? JSON.stringify(value, null, 2) : "";
			return (
				<JsonFieldEditor
					label={label}
					labelledBy={chrome?.labelledBy}
					id={id}
					value={jsonString}
					onChange={handleChange}
					required={field.required}
					errorId={errorId}
				/>
			);
		}

		case "url":
			return (
				<UrlFieldEditor
					label={label}
					labelClass={labelClass}
					id={id}
					value={value as string | null | undefined}
					onChange={handleChange}
					required={field.required}
					placeholder="https://"
					chrome={chrome}
					errorId={errorId}
				/>
			);

		default:
			if (quiet) {
				return (
					<Input
						id={id}
						value={typeof value === "string" ? value : ""}
						onChange={(e) => handleChange(e.target.value)}
						dir="auto"
						{...quiet}
						className={QUIET_INPUT}
					/>
				);
			}
			// Default to text input
			return (
				<Input
					label={label}
					id={id}
					value={typeof value === "string" ? value : ""}
					onChange={(e) => handleChange(e.target.value)}
					required={field.required}
					aria-invalid={errorId ? true : undefined}
					aria-describedby={errorId}
					dir="auto"
				/>
			);
	}
}

type RoomFieldRendererProps = Omit<FieldRendererProps, "collaboration"> & {
	room: RoomEditing;
};

/**
 * A field whose value lives in the room's document, given that value by the one subscription
 * that re-renders it only when the field changes. A bound rich text editor renders the field's
 * fragment itself.
 */
function RoomFieldRenderer({ room, ...props }: RoomFieldRendererProps) {
	const { name, field } = props;
	const scope = useFieldScope();
	const bound = field.kind === "portableText" && !field.widget;
	const remountKey = useRemountKey(
		room,
		name,
		field.kind === "blocks" || Boolean(field.widget),
		scope,
	);
	return (
		<FieldRenderer
			key={remountKey}
			{...props}
			collaboration={bound ? room.richText(name) : undefined}
		/>
	);
}

/** The bar title in a room, re-rendering only when the title field changes. */
function RoomBarTitle({
	room,
	field,
	fallback,
}: {
	room: RoomEditing;
	field: string;
	fallback: string;
}) {
	const value = useRoomFieldValue(room, field);
	return (typeof value === "string" ? value.trim() : "") || fallback;
}

/**
 * The settings panel, with the slug from the room when there is one, so a change to the slug
 * re-renders only the panel.
 */
function RoomContentSettingsPanel({
	room,
	...props
}: ContentSettingsPanelProps & { room: RoomEditing | null }) {
	const roomSlug = useRoomFieldValue(room, room ? "slug" : null);
	const roomRevision = useRoomSaveState(room)?.rev ?? null;
	return (
		<ContentSettingsPanel
			{...props}
			slug={room ? slugText(roomSlug) : props.slug}
			roomRevision={roomRevision}
			room={room}
		/>
	);
}

function slugText(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/**
 * The title change, with the slug it derives in the same write. The slug follows the title only
 * while it is empty or still the title's own slug, so a title edit never replaces a slug someone
 * typed.
 */
function withRoomAutoSlug(
	room: RoomEditing,
	titleField: string,
	title: unknown,
): Record<string, unknown> {
	if (typeof title !== "string" || !title) return { [titleField]: title };
	const slug = slugText(room.fields.get("slug"));
	const previous = room.fields.get(titleField);
	const derived = typeof previous === "string" && previous ? slugify(previous) : "";
	return slug === "" || slug === derived
		? { [titleField]: title, slug: slugify(title) }
		: { [titleField]: title };
}

/** Whether a list saver has nothing left to send within `ms`. */
function settledWithin<T>(saver: ListSaver<T>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<boolean>((resolve) => {
		timer = setTimeout(resolve, ms, false);
	});
	return Promise.race([saver.whenSettled(), timeout]).finally(() => clearTimeout(timer));
}

/** Whether a checkpoint covers the room's edits within `ms`. Never rejects. */
function coveredWithin(room: RoomEditing, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<boolean>((resolve) => {
		timer = setTimeout(resolve, ms, false);
	});
	const covered = room.whenCovered({ save: false }).then(
		() => true,
		() => false,
	);
	return Promise.race([covered, timeout]).finally(() => clearTimeout(timer));
}

/** Display label for a staged reference row: title, then slug, then id. */
function referenceRowLabel(row: ReferenceEntryRow): string {
	return row.title || row.slug || row.id;
}

/** Identity of a staged row for selection/dedupe: the entry, not the variant. */
function referenceRowKey(row: ReferenceEntryRow): string {
	return row.translationGroup ?? row.id;
}

/**
 * Reference field editor. Renders the staged selections with remove/reorder
 * controls and a picker to add more. All mutations flow through `onChange`
 * into the parent's `referenceState`; nothing is persisted until the content
 * entry saves (edges ride in the `references` payload key).
 */
function ReferenceFieldRenderer({
	label,
	labelledBy,
	labelClass,
	required,
	targetCollection,
	multiple,
	reorderable,
	state,
	onChange,
	onLoadMore,
	onRetry,
	entryLocale,
}: {
	label: string;
	/** The id of a label drawn outside the field, which then draws none of its own. */
	labelledBy?: string;
	labelClass?: string;
	required?: boolean;
	targetCollection: string;
	multiple: boolean;
	/**
	 * Whether the selection has an order to change. A field on the child end of
	 * its relation has none: `sort_order` positions children within one parent,
	 * and nothing positions a child's parents.
	 */
	reorderable: boolean;
	state?: ReferenceGroupState;
	onChange: (rows: ReferenceEntryRow[]) => void;
	onLoadMore: () => void;
	onRetry: () => void;
	/** Locale of the editing entry; scopes the picker to one variant per target. */
	entryLocale?: string | null;
}) {
	const { t } = useLingui();
	const [pickerOpen, setPickerOpen] = React.useState(false);
	const errorId = React.useId();

	const rows = state?.current ?? [];
	const nextCursor = state?.nextCursor;
	const loading = state?.loading ?? false;
	const loadError = state?.error ?? false;
	// Reorder/remove are gated until the full hydrated set is loaded, so a save
	// can never emit a truncated list that would delete the unloaded tail.
	const fullyLoaded = !nextCursor && !loading;

	// Auto-page the remaining hydrated set so the field is edit-ready. Chains:
	// each load advances `nextCursor`, re-firing until the set is exhausted. A
	// failed page sets `error`, which halts the chain so a throwing request never
	// retries in a tight loop; reseeding for a new entry clears it.
	React.useEffect(() => {
		if (nextCursor && !loading && !loadError) onLoadMore();
	}, [nextCursor, loading, loadError, onLoadMore]);

	// Keyed by translation group to match the picker's collapsed rows: a hydrated
	// row's `id` is the variant resolved for this entry's locale, which need not
	// be the variant the picker shows for the same entry.
	const selectedIds = React.useMemo(() => new Set(rows.map((r) => referenceRowKey(r))), [rows]);

	const move = (index: number, delta: number) => {
		const target = index + delta;
		if (target < 0 || target >= rows.length) return;
		const next = [...rows];
		const [moved] = next.splice(index, 1);
		if (moved) next.splice(target, 0, moved);
		onChange(next);
	};

	const remove = (index: number) => {
		onChange(rows.filter((_, i) => i !== index));
	};

	const handleConfirm = (picked: PickedContentEntry[]) => {
		const additions: ReferenceEntryRow[] = picked.map((p) => ({
			id: p.id,
			slug: p.slug,
			title: p.title,
			locale: p.locale,
			translationGroup: p.translationGroup,
		}));
		if (multiple) {
			const existing = new Set(rows.map((r) => referenceRowKey(r)));
			onChange([...rows, ...additions.filter((a) => !existing.has(referenceRowKey(a)))]);
		} else {
			// Single-value: the picked entry replaces the current selection.
			onChange(additions.slice(0, 1));
		}
	};

	// A required field with nothing picked is the one rejection the editor can
	// make on its own: the save's own message is built server-side in English,
	// with no code to localize against.
	const missingRequired = useShowRequiredError(required, rows.length === 0);

	const content = (
		<>
			<div className="space-y-2">
				{rows.length === 0 ? (
					<p className="text-sm text-kumo-subtle">{t`No references selected.`}</p>
				) : (
					<ul className="space-y-2">
						{rows.map((row, index) => {
							return (
								<li
									key={row.id}
									className="flex items-center gap-2 rounded-md border bg-kumo-base px-3 py-2"
								>
									<Link
										to="/content/$collection/$id"
										params={{ collection: targetCollection, id: row.id }}
										search={{ locale: row.locale ?? undefined }}
										className="group min-w-0 flex-1"
									>
										<div className="truncate text-sm font-medium group-hover:underline">
											{referenceRowLabel(row)}
										</div>
										{row.slug && (
											<div className="flex items-center gap-2 text-xs text-kumo-subtle">
												<span className="truncate">
													<bdi dir="ltr">{row.slug}</bdi>
												</span>
											</div>
										)}
									</Link>
									<RouterLinkButton
										to="/content/$collection/$id"
										params={{ collection: targetCollection, id: row.id }}
										search={{ locale: row.locale ?? undefined }}
										target="_blank"
										variant="ghost"
										shape="square"
										size="sm"
										icon={<ArrowSquareOut className="h-4 w-4" />}
										aria-label={t`Open ${referenceRowLabel(row)} in a new tab`}
									/>
									{multiple && reorderable && (
										<div className="flex items-center gap-1">
											<Button
												type="button"
												variant="ghost"
												shape="square"
												size="sm"
												disabled={index === 0 || !fullyLoaded}
												onClick={() => move(index, -1)}
												aria-label={t`Move ${referenceRowLabel(row)} up`}
											>
												<CaretUp className="h-4 w-4" />
											</Button>
											<Button
												type="button"
												variant="ghost"
												shape="square"
												size="sm"
												disabled={index === rows.length - 1 || !fullyLoaded}
												onClick={() => move(index, 1)}
												aria-label={t`Move ${referenceRowLabel(row)} down`}
											>
												<CaretDown className="h-4 w-4" />
											</Button>
										</div>
									)}
									<Button
										type="button"
										variant="ghost"
										shape="square"
										size="sm"
										disabled={!fullyLoaded}
										onClick={() => remove(index)}
										aria-label={t`Remove ${referenceRowLabel(row)}`}
									>
										<Trash className="h-4 w-4 text-kumo-danger" />
									</Button>
								</li>
							);
						})}
					</ul>
				)}

				{loadError ? (
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<span className="text-kumo-danger">{t`Couldn't load all references.`}</span>
						<Button type="button" variant="outline" size="sm" onClick={onRetry}>
							{t`Retry`}
						</Button>
					</div>
				) : (
					!fullyLoaded && (
						<div className="flex items-center gap-2 text-sm text-kumo-subtle">
							<Loader size="sm" /> {t`Loading references...`}
						</div>
					)
				)}

				<Button
					type="button"
					variant="outline"
					size="sm"
					icon={<Plus />}
					disabled={!fullyLoaded}
					onClick={() => setPickerOpen(true)}
					aria-invalid={missingRequired || undefined}
					aria-describedby={missingRequired ? errorId : undefined}
				>
					{multiple ? t`Add reference` : rows.length > 0 ? t`Replace reference` : t`Add reference`}
				</Button>
				{missingRequired && (
					<RequiredFieldMessage id={errorId}>{t`Select at least one entry.`}</RequiredFieldMessage>
				)}
			</div>

			<ContentPickerModal
				open={pickerOpen}
				onOpenChange={setPickerOpen}
				collection={targetCollection}
				multiple={multiple}
				selectedIds={selectedIds}
				onConfirm={handleConfirm}
				locale={entryLocale ?? undefined}
			/>
		</>
	);
	return labelledBy ? (
		<div role="group" aria-labelledby={labelledBy}>
			{content}
		</div>
	) : (
		<Field label={<span className={labelClass}>{label}</span>} required={required}>
			{content}
		</Field>
	);
}

function textareaRows(options: FieldDescriptor["options"], fallback: number) {
	const rows = Array.isArray(options) ? undefined : options?.rows;
	return typeof rows === "number" && Number.isInteger(rows) && rows > 0 ? rows : fallback;
}

function boundsError(hint: React.ReactNode, violated: boolean) {
	return violated && hint ? { message: hint, match: true } : undefined;
}

/** What a field's frame says about a value that can't be saved. */
function FieldIssueMessage({
	issue,
	field,
	value,
}: {
	issue: FieldValueIssue;
	field: FieldDescriptor;
	value: unknown;
}) {
	const { t } = useLingui();
	switch (issue) {
		case "required":
			return t`This field is required`;
		case "url":
			return t`Enter a valid URL (e.g. https://example.com)`;
		case "integer":
			return t`Enter a whole number`;
		case "length":
			return (
				<LengthHint
					count={typeof value === "string" ? value.length : 0}
					bounds={lengthConstraints(field.validation)}
				/>
			);
		case "range":
			return <RangeHint bounds={rangeConstraints(field.validation)} />;
	}
}

interface BoundsHintProps {
	bounds: Bounds;
}

function LengthHint({ count, bounds }: BoundsHintProps & { count: number }) {
	const { i18n } = useLingui();
	const counted = i18n.number(count);
	let text: string;
	if (bounds.max !== undefined && bounds.min !== undefined) {
		const min = i18n.number(bounds.min);
		text = plural(bounds.max, {
			one: `${counted} of # character, at least ${min}`,
			other: `${counted} of # characters, at least ${min}`,
		});
	} else if (bounds.max !== undefined) {
		text = plural(bounds.max, {
			one: `${counted} of # character`,
			other: `${counted} of # characters`,
		});
	} else if (bounds.min !== undefined) {
		text = plural(bounds.min, { one: "At least # character", other: "At least # characters" });
	} else {
		return null;
	}
	return (
		<span dir="auto" className="tabular-nums">
			{text}
		</span>
	);
}

function RangeHint({ bounds }: BoundsHintProps) {
	const { t, i18n } = useLingui();
	let text: string;
	if (bounds.min !== undefined && bounds.max !== undefined) {
		const min = i18n.number(bounds.min);
		const max = i18n.number(bounds.max);
		text = t`Between ${min} and ${max}`;
	} else if (bounds.max !== undefined) {
		const max = i18n.number(bounds.max);
		text = t`At most ${max}`;
	} else if (bounds.min !== undefined) {
		const min = i18n.number(bounds.min);
		text = t`At least ${min}`;
	} else {
		return null;
	}
	return (
		<span dir="auto" className="tabular-nums">
			{text}
		</span>
	);
}

/**
 * URL field editor with validation on blur
 */
function UrlFieldEditor({
	label,
	labelClass,
	id,
	value,
	onChange,
	required,
	placeholder,
	chrome,
	errorId,
}: {
	label: string;
	labelClass?: string;
	id: string;
	value: string | null | undefined;
	onChange: (value: unknown) => void;
	required?: boolean;
	placeholder?: string;
	/** The blocks field checks the value itself, so this editor shows no error of its own. */
	chrome?: FieldChrome;
	/** The id of the field frame's message about the value. */
	errorId?: string;
}) {
	const { t } = useLingui();
	const ownErrorId = `${id}-url-error`;
	const [blurError, setError] = React.useState<string | null>(null);
	const saveAttempted = React.useContext(SaveAttemptedContext);
	const trimmed = typeof value === "string" ? value.trim() : "";
	const error =
		blurError ??
		(saveAttempted && trimmed && !isValidUrl(trimmed)
			? t`Enter a valid URL (e.g. https://example.com)`
			: null);

	const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
		const raw = e.target.value;
		const val = raw.trim();
		if (!val) {
			setError(null);
			if (value != null) onChange(null);
			return;
		}
		if (val !== raw && val !== value) onChange(val);
		if (chrome) return;
		if (!isValidUrl(val)) {
			setError(t`Enter a valid URL (e.g. https://example.com)`);
		} else {
			setError(null);
		}
	};
	const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		if (blurError) setError(null);
		const next = e.target.value;
		if (next === "") {
			if (value != null) onChange(null);
		} else if (next !== value) {
			onChange(next);
		}
	};

	if (chrome) {
		return (
			<Input
				id={id}
				type="text"
				inputMode="url"
				dir="ltr"
				value={value ?? ""}
				onChange={handleChange}
				onBlur={handleBlur}
				{...quietControlProps(chrome, required)}
				className={QUIET_INPUT}
			/>
		);
	}

	return (
		<div>
			<Input
				label={<span className={labelClass}>{label}</span>}
				id={id}
				type="text"
				inputMode="url"
				dir="ltr"
				value={value ?? ""}
				onChange={handleChange}
				onBlur={handleBlur}
				required={required}
				placeholder={placeholder}
				aria-invalid={error || errorId ? true : undefined}
				aria-describedby={[errorId, error && ownErrorId].filter(Boolean).join(" ") || undefined}
			/>
			{error && (
				<p id={ownErrorId} className="mt-1 text-xs leading-4 text-kumo-danger">
					{error}
				</p>
			)}
		</div>
	);
}

/**
 * JSON field editor with syntax validation
 */
function JsonFieldEditor({
	label,
	labelledBy,
	id,
	value,
	onChange,
	required,
	errorId,
}: {
	label: string;
	/** The id of a label drawn outside the field, which then draws none of its own. */
	labelledBy?: string;
	id: string;
	value: string;
	onChange: (value: unknown) => void;
	required?: boolean;
	errorId?: string;
}) {
	const { t } = useLingui();
	const [text, setText] = React.useState(value);
	const [error, setError] = React.useState<string | null>(null);

	// Sync from parent when value changes externally
	React.useEffect(() => {
		setText(value);
		setError(null);
	}, [value]);

	const handleChange = (newText: string) => {
		setText(newText);
		setError(null);
	};

	const handleBlur = () => {
		const trimmed = text.trim();
		if (trimmed === "") {
			setError(null);
			onChange(null);
			return;
		}
		try {
			const parsed = JSON.parse(trimmed);
			setError(null);
			onChange(parsed);
		} catch {
			setError(t`Invalid JSON`);
		}
	};

	return (
		<div>
			<InputArea
				dir="ltr"
				{...(labelledBy ? { "aria-labelledby": labelledBy } : { label })}
				id={id}
				value={text}
				onChange={(e) => handleChange(e.target.value)}
				onBlur={handleBlur}
				rows={8}
				placeholder="{}"
				required={required}
				aria-invalid={errorId ? true : undefined}
				aria-describedby={errorId}
				className="font-mono text-base"
			/>
			{error && <p className="mt-1 text-xs leading-4 text-kumo-danger">{error}</p>}
		</div>
	);
}

// ImageFieldRenderer (and its ImageFieldValue shape) moved to
// ./ImageFieldRenderer so repeater sub-fields can reuse the picker.

/**
 * File field value — matches the "file" shape validated by the Zod generator:
 * { id, provider?, url?, src?, filename?, mimeType?, size?, meta? }
 */
interface FileFieldValue {
	id: string;
	/** Provider ID (e.g., "local", "s3") */
	provider?: string;
	/** Direct URL for non-local media */
	src?: string;
	/** Legacy cached URL */
	url?: string;
	filename?: string;
	mimeType?: string;
	size?: number;
	/** Provider-specific metadata */
	meta?: Record<string, unknown>;
}

interface FileFieldRendererProps {
	id?: string;
	label: string;
	value: FileFieldValue | undefined;
	onChange: (value: FileFieldValue | null) => void;
	required?: boolean;
	allowedMimeTypes?: string[];
	fieldId?: string;
	blockType?: string;
	blockVersion?: number;
	/** Leaves the label to the caller, which names the control with this element id. */
	labelledBy?: string;
	describedBy?: string;
	invalid?: boolean;
}

/**
 * File field with media picker
 *
 * Like ImageFieldRenderer but for arbitrary file types. Shows a mime-type-appropriate
 * icon, filename, and size instead of an image preview.
 */
function FileFieldRenderer({
	id,
	label,
	value,
	onChange,
	required,
	allowedMimeTypes,
	fieldId,
	blockType,
	blockVersion,
	labelledBy,
	describedBy,
	invalid,
}: FileFieldRendererProps) {
	const { t } = useLingui();
	const [pickerOpen, setPickerOpen] = React.useState(false);
	const labelled = labelledBy !== undefined;
	const errorId = React.useId();

	// Local snapshots may only reuse internal paths. External providers may link
	// to HTTP(S) URLs, while unsafe schemes remain plain text.
	const normalized = React.useMemo(() => {
		if (!value) return null;
		const isLocal = !value.provider || value.provider === "local";
		const storageKey =
			typeof value.meta?.storageKey === "string" ? value.meta.storageKey : undefined;
		const directUrl = value.src ?? value.url;
		const localSrc =
			typeof directUrl === "string" && directUrl.startsWith("/_emdash/") ? directUrl : undefined;
		// Clients can write meta.storageKey, so it is encoded per path segment: query or
		// fragment delimiters cannot escape the route path, and a key with folders still
		// reaches the [...key] route.
		const localUrl = isLocal
			? storageKey
				? localMediaFileUrl(storageKey)
				: (localSrc ?? localMediaFileUrl(value.id))
			: undefined;
		const externalUrl = !isLocal && directUrl && isSafeUrl(directUrl) ? directUrl : undefined;
		return {
			displayUrl: localUrl ?? externalUrl,
			filename: value.filename || t`Untitled file`,
			mimeType: value.mimeType || "",
			size: value.size,
		};
	}, [value, t]);

	const handleSelect = (item: MediaItem) => {
		const isLocalProvider = !item.provider || item.provider === "local";
		onChange({
			id: item.id,
			provider: item.provider || "local",
			src: isLocalProvider ? undefined : item.url,
			filename: item.filename,
			mimeType: item.mimeType,
			size: item.size,
			meta: isLocalProvider ? { ...item.meta, storageKey: item.storageKey } : item.meta,
		});
	};

	const handleRemove = () => {
		onChange(null);
	};

	const showRequiredError = useShowRequiredError(required, !normalized);

	const hasMime = !!normalized?.mimeType;
	const size = typeof normalized?.size === "number" ? normalized.size : undefined;
	const hasSize = size !== undefined;

	const picker = (
		<MediaPickerModal
			open={pickerOpen}
			onOpenChange={setPickerOpen}
			onSelect={handleSelect}
			mimeTypeFilters={allowedMimeTypes ?? []}
			fieldId={fieldId}
			blockType={blockType}
			blockVersion={blockVersion}
			hideUrlInput
			mediaKind="file"
			title={normalized ? t`Replace ${label}` : t`Select ${label}`}
			confirmLabel={normalized ? t`Replace` : undefined}
		/>
	);

	if (labelled) {
		return (
			<div
				id={id}
				role="group"
				aria-labelledby={labelledBy}
				aria-describedby={describedBy}
				className="flex min-h-8 min-w-0 flex-wrap items-center gap-1 px-2"
			>
				{normalized ? (
					<>
						<span aria-hidden="true">{getFileIcon(normalized.mimeType)}</span>
						{normalized.displayUrl ? (
							<a
								href={normalized.displayUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="min-w-0 flex-1 truncate hover:underline"
							>
								{normalized.filename}
							</a>
						) : (
							<span className="min-w-0 flex-1 truncate">{normalized.filename}</span>
						)}
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className={cn("h-8 px-2 text-base font-normal text-kumo-subtle", ROW_BUTTON)}
							onClick={() => setPickerOpen(true)}
						>
							{t`Replace`}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className={cn("h-8 px-2 text-base font-normal text-kumo-subtle", ROW_BUTTON)}
							onClick={handleRemove}
							aria-label={t`Remove ${label}`}
						>
							{t`Remove`}
						</Button>
					</>
				) : (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						icon={<Paperclip className="size-4" aria-hidden="true" />}
						className={cn(
							"-ms-2 h-8 px-2 text-base font-normal text-kumo-subtle",
							ROW_BUTTON,
							invalid && "text-kumo-danger",
						)}
						onClick={() => setPickerOpen(true)}
						aria-label={t`Select ${label}`}
					>
						{t`Select file`}
					</Button>
				)}
				{picker}
			</div>
		);
	}

	return (
		<div id={id} className="grid gap-2">
			<Label>{label}</Label>
			{normalized ? (
				<div className="flex items-center gap-3 rounded-lg border p-3">
					<span className="text-3xl" aria-hidden="true">
						{getFileIcon(normalized.mimeType)}
					</span>
					<div className="flex-1 min-w-0">
						{normalized.displayUrl ? (
							<a
								href={normalized.displayUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="block truncate text-base font-medium hover:underline"
							>
								{normalized.filename}
							</a>
						) : (
							<p className="truncate text-base font-medium">{normalized.filename}</p>
						)}
						{(hasMime || hasSize) && (
							<p className="text-xs text-kumo-subtle">
								{hasMime ? normalized.mimeType : null}
								{hasMime && hasSize ? " • " : null}
								{hasSize ? formatFileSize(size) : null}
							</p>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						<Button type="button" size="sm" variant="secondary" onClick={() => setPickerOpen(true)}>
							{t`Replace`}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="secondary-destructive"
							icon={<X aria-hidden="true" />}
							onClick={handleRemove}
							aria-label={t`Remove ${label}`}
						>
							{t`Remove`}
						</Button>
					</div>
				</div>
			) : (
				<Button
					type="button"
					variant="outline"
					className="w-full h-32 justify-center border-dashed"
					onClick={() => setPickerOpen(true)}
					aria-label={t`Select ${label}`}
					aria-invalid={showRequiredError || undefined}
					aria-describedby={showRequiredError ? errorId : undefined}
				>
					<div className="flex flex-col items-center gap-2 text-kumo-subtle">
						<Paperclip className="h-8 w-8" />
						<span>{t`Select file`}</span>
					</div>
				</Button>
			)}
			{picker}
			{showRequiredError && (
				<RequiredFieldMessage id={errorId}>{t`This field is required`}</RequiredFieldMessage>
			)}
		</div>
	);
}
