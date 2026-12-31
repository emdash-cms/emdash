import { Badge, Banner, Button, DropdownMenu } from "@cloudflare/kumo";
import {
	DndContext,
	DragOverlay,
	KeyboardSensor,
	PointerSensor,
	useDraggable,
	useSensor,
	useSensors,
	type Announcements,
	type DragMoveEvent,
	type DragStartEvent,
	type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { DotsSixVertical, DotsThree, Pencil, Plus, Trash } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import type {
	CollectionEditorLayout,
	EditorLayoutGroup,
	SchemaCollectionWithFields,
	SchemaField,
} from "../../lib/api.js";
import { fetchManifest } from "../../lib/api/client.js";
import {
	addableHeaderParts,
	addGroup,
	addHeaderPart,
	arrangementFromLayout,
	currentSlot,
	editorLayoutUpdate,
	groupField,
	groupIdForLabel,
	groupIds,
	isLayoutGroup,
	itemRowId,
	keepEmptyGroups,
	LAYOUT_PLACES,
	layoutRowId,
	layoutSlots,
	moveFieldToGroup,
	moveFieldToPlace,
	moveToSlot,
	placeAcceptsField,
	removeGroup,
	removeHeaderPart,
	renameGroup,
	sameSlot,
	slotAnchor,
	slotAtPoint,
	slotPosition,
	type LayoutArrangement,
	type LayoutDragItem,
	type LayoutPlace,
	type LayoutSlot,
	type SlotAnchor,
} from "../../lib/content-type-layout.js";
import { completeEditorLayout, formEditorLayout, isHeaderPart } from "../../lib/editor-layout.js";
import { useApplicableTaxonomies } from "../../lib/taxonomy-queries.js";
import { cn } from "../../lib/utils.js";
import { GroupLabelDialog, type GroupLabelRequest } from "./GroupLabelDialog.js";

const PLACE_LABELS: Record<LayoutPlace, MessageDescriptor> = {
	header: msg`Header`,
	page: msg`Page`,
	panel: msg`Settings panel`,
};

const PLACE_DESCRIPTIONS: Record<LayoutPlace, MessageDescriptor> = {
	header: msg`What the entry's page shows above the body, in the same order.`,
	page: msg`The body and the rest of the entry's content.`,
	panel: msg`What the entry's page doesn't show, such as flags, IDs and notes.`,
};

const PART_LABELS: Record<string, MessageDescriptor> = {
	terms: msg`Taxonomies`,
	bylines: msg`Bylines`,
	publishedAt: msg`Publication date`,
	readingTime: msg`Reading time`,
};

const TERMS_PREFIX = "terms:";
const NO_GROUP = "";

/** The attributes of the row controls the list keeps focus on as rows move and remount. */
const FOCUS_ATTRIBUTES = ["data-layout-handle", "data-layout-menu", "data-layout-add"] as const;

function controlSelector(attribute: string, key: string): string {
	return `[${attribute}="${CSS.escape(key)}"]`;
}

const silent = () => undefined;
const SILENT_ANNOUNCEMENTS: Announcements = {
	onDragStart: silent,
	onDragOver: silent,
	onDragEnd: silent,
	onDragCancel: silent,
};

function dragId(item: LayoutDragItem): string {
	switch (item.kind) {
		case "field":
			return layoutRowId.field(item.slug);
		case "part":
			return layoutRowId.part(item.part);
		case "group":
			return layoutRowId.group(item.id);
	}
}

interface DragSession {
	readonly item: LayoutDragItem;
	readonly keyboard: boolean;
	readonly slots: readonly LayoutSlot[];
	/** The position in `slots` the keyboard has reached. */
	at: number;
}

interface LayoutListContext {
	readonly arrangement: LayoutArrangement;
	readonly readOnly: boolean;
	readonly dragging: LayoutDragItem | null;
	readonly dropAnchor: SlotAnchor | null;
	readonly fieldsBySlug: ReadonlyMap<string, SchemaField>;
	/** Why a header part doesn't show, by part. */
	readonly notShown: ReadonlyMap<string, string>;
	partLabel: (part: string) => string;
	onEditField: (field: SchemaField) => void;
	onDeleteField: (field: SchemaField) => void;
	onMoveToPlace: (slug: string, place: LayoutPlace) => void;
	onMoveToGroup: (slug: string, group: string | null) => void;
	onNewGroup: (slug: string) => void;
	onRemovePart: (part: string) => void;
	onRenameGroup: (group: EditorLayoutGroup) => void;
	onRemoveGroup: (group: EditorLayoutGroup, place: LayoutPlace) => void;
}

const LayoutContext = React.createContext<LayoutListContext | null>(null);

function useLayoutContext(): LayoutListContext {
	const context = React.useContext(LayoutContext);
	if (!context) throw new Error("Layout rows render inside FieldLayoutList");
	return context;
}

export interface FieldLayoutListProps {
	collection: SchemaCollectionWithFields;
	/** Shows the layout without the controls that change it. */
	readOnly: boolean;
	onEditField: (field: SchemaField) => void;
	onDeleteField: (field: SchemaField) => void;
	/** Sends one collection update; rejects with the server's message. */
	onUpdateLayout?: (layout: CollectionEditorLayout) => Promise<unknown>;
}

/**
 * A collection's fields arranged as its editor layout: the Header, Page and Settings panel areas,
 * with header parts and groups. Each change sends one update; the list then shows the layout the
 * server resolved.
 */
export function FieldLayoutList({
	collection,
	readOnly,
	onEditField,
	onDeleteField,
	onUpdateLayout,
}: FieldLayoutListProps) {
	const { t } = useLingui();
	const { fields } = collection;
	const fieldsBySlug = React.useMemo(
		() => new Map(fields.map((field) => [field.slug, field])),
		[fields],
	);
	const fieldTypes = React.useMemo(
		() => Object.fromEntries(fields.map((field) => [field.slug, field.type])),
		[fields],
	);
	const { data: manifest } = useQuery({ queryKey: ["manifest"], queryFn: fetchManifest });
	const defaultLocale = manifest?.i18n?.defaultLocale;
	const taxonomies = useApplicableTaxonomies(collection.slug, defaultLocale, defaultLocale);
	const taxonomyNames = React.useMemo(
		() => taxonomies.map((taxonomy) => taxonomy.name),
		[taxonomies],
	);
	const taxonomyLabels = React.useMemo(
		() => new Map(taxonomies.map((taxonomy) => [taxonomy.name, taxonomy.label])),
		[taxonomies],
	);

	const confirmed = React.useMemo(() => {
		const slugs = fields.map((field) => field.slug);
		const resolved = collection.resolvedEditorLayout ?? formEditorLayout(slugs);
		return arrangementFromLayout(
			completeEditorLayout(resolved, slugs),
			collection.editorLayout?.header,
		);
	}, [collection.editorLayout, collection.resolvedEditorLayout, fields]);
	const confirmedKey = JSON.stringify(confirmed);
	const notShown = React.useMemo(
		() =>
			new Map(collection.resolvedEditorLayout?.notShown?.map(({ item, reason }) => [item, reason])),
		[collection.resolvedEditorLayout],
	);

	// What the list shows: the server's layout, or a change still on its way there, plus any
	// empty group, which the server never stores.
	const [view, setView] = React.useState({ key: confirmedKey, arrangement: confirmed });
	const [pending, setPending] = React.useState(0);
	let arrangement = view.arrangement;
	if (pending === 0 && view.key !== confirmedKey) {
		arrangement = keepEmptyGroups(view.arrangement, confirmed);
		setView({ key: confirmedKey, arrangement });
	}

	const [error, setError] = React.useState<string | null>(null);
	const [announcement, setAnnouncement] = React.useState("");
	const queue = React.useRef<Promise<void>>(Promise.resolve());
	const inFlight = React.useRef(0);
	const failed = React.useRef(false);

	// Focus to restore after a change moves or remounts the row that had it.
	const refocus = React.useRef<string | null>(null);
	// The row control that last had focus. When a failed update puts the rows back, it remounts.
	const lastFocus = React.useRef<string | null>(null);
	// Set when an update fails while focus is in the list, or on its way there.
	const restoreFocus = React.useRef(false);
	const containerRef = React.useRef<HTMLDivElement>(null);
	React.useLayoutEffect(() => {
		if (restoreFocus.current && pending === 0) {
			restoreFocus.current = false;
			if (document.activeElement === document.body) refocus.current = lastFocus.current;
		}
		if (!refocus.current) return;
		// After the menu or drag that made the change has let go of focus.
		const frame = requestAnimationFrame(() => {
			const selector = refocus.current;
			refocus.current = null;
			if (selector) containerRef.current?.querySelector<HTMLElement>(selector)?.focus();
		});
		return () => cancelAnimationFrame(frame);
	});
	const focusAfterChange = (attribute: string, key: string) => {
		refocus.current = controlSelector(attribute, key);
	};
	const rememberFocus = (event: React.FocusEvent) => {
		const target = event.target;
		if (!(target instanceof HTMLElement)) return;
		for (const attribute of FOCUS_ATTRIBUTES) {
			const key = target.getAttribute(attribute);
			if (key !== null) {
				lastFocus.current = controlSelector(attribute, key);
				return;
			}
		}
	};
	// Where focus goes once the group dialog closes, when the dialog can't return it by itself: its
	// label field takes focus before it notes what had it, and a row it moved has remounted.
	const focusAfterDialog = React.useRef<string | null>(null);

	const commit = (next: LayoutArrangement) => {
		const before = arrangement;
		const update = editorLayoutUpdate(before, next);
		setView((current) => ({ ...current, arrangement: next }));
		if (!update || !onUpdateLayout) return;
		setError(null);
		inFlight.current++;
		setPending(inFlight.current);
		const send = async () => {
			try {
				if (!failed.current) await onUpdateLayout(update);
			} catch (updateError) {
				failed.current = true;
				setError(
					updateError instanceof Error
						? updateError.message
						: t`The editor layout couldn't be saved.`,
				);
				// Once the queue is done, the list shows the server's layout again, with the empty
				// groups it had before this change and any added since.
				setView((current) => ({
					key: "",
					arrangement: keepEmptyGroups(current.arrangement, before),
				}));
				if (refocus.current || containerRef.current?.contains(document.activeElement)) {
					restoreFocus.current = true;
				}
			} finally {
				inFlight.current--;
				if (inFlight.current === 0) failed.current = false;
				setPending(inFlight.current);
			}
		};
		queue.current = queue.current.then(send);
	};

	const placeLabel = (place: LayoutPlace) => t(PLACE_LABELS[place]);
	const partLabel = (part: string) => {
		if (part.startsWith(TERMS_PREFIX)) {
			const name = part.slice(TERMS_PREFIX.length);
			return taxonomyLabels.get(name) ?? name;
		}
		const label = PART_LABELS[part];
		return label ? t(label) : part;
	};
	const groupOf = (id: string) =>
		LAYOUT_PLACES.flatMap((place) => arrangement[place]).find(
			(entry): entry is EditorLayoutGroup => isLayoutGroup(entry) && entry.id === id,
		);
	const nameOf = (item: LayoutDragItem) => {
		switch (item.kind) {
			case "field":
				return fieldsBySlug.get(item.slug)?.label ?? item.slug;
			case "part":
				return partLabel(item.part);
			case "group":
				return groupOf(item.id)?.label ?? item.id;
		}
	};
	const describeSlot = (item: LayoutDragItem, slot: LayoutSlot) => {
		const area = placeLabel(slot.place);
		const { position, count } = slotPosition(arrangement, item, slot);
		if (slot.group === null) return t`${area}, position ${position} of ${count}`;
		const group = groupOf(slot.group)?.label ?? slot.group;
		return t`${area}, in ${group}, position ${position} of ${count}`;
	};

	const boundsOf = React.useCallback(
		(id: string) =>
			containerRef.current
				?.querySelector(`[data-layout-row="${CSS.escape(id)}"]`)
				?.getBoundingClientRect(),
		[],
	);

	const session = React.useRef<DragSession | null>(null);
	const arrangementRef = React.useRef(arrangement);
	React.useLayoutEffect(() => {
		arrangementRef.current = arrangement;
	});
	const [dragging, setDragging] = React.useState<LayoutDragItem | null>(null);
	const [dropSlot, setDropSlot] = React.useState<LayoutSlot | null>(null);
	const dropSlotRef = React.useRef<LayoutSlot | null>(null);
	const describeSlotRef = React.useRef(describeSlot);
	React.useLayoutEffect(() => {
		describeSlotRef.current = describeSlot;
	});

	const showSlot = React.useCallback((slot: LayoutSlot | null) => {
		dropSlotRef.current = slot;
		setDropSlot(slot);
	}, []);

	const coordinateGetter = React.useCallback<KeyboardCoordinateGetter>(
		(event, { currentCoordinates, context }) => {
			const drag = session.current;
			if (!drag || (event.code !== "ArrowDown" && event.code !== "ArrowUp")) return undefined;
			event.preventDefault();
			const at = drag.at + (event.code === "ArrowDown" ? 1 : -1);
			const slot = drag.slots[at];
			if (!slot) return undefined;
			drag.at = at;
			showSlot(slot);
			setAnnouncement(describeSlotRef.current(drag.item, slot));
			const anchor = slotAnchor(arrangementRef.current, drag.item, slot);
			const bounds = anchor ? boundsOf(anchor.id) : undefined;
			const rect = context.collisionRect;
			if (!anchor || !bounds || !rect) return currentCoordinates;
			const target =
				anchor.edge === "top"
					? bounds.top
					: anchor.edge === "bottom"
						? bounds.bottom
						: (bounds.top + bounds.bottom) / 2;
			return {
				x: currentCoordinates.x,
				y: currentCoordinates.y + target - (rect.top + rect.height / 2),
			};
		},
		[boundsOf, showSlot],
	);

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
		useSensor(KeyboardSensor, { coordinateGetter }),
	);

	const endDrag = () => {
		session.current = null;
		showSlot(null);
		setDragging(null);
	};

	const handleDragStart = ({ active, activatorEvent }: DragStartEvent) => {
		const item = active.data.current?.item as LayoutDragItem | undefined;
		if (!item) return;
		const slots = layoutSlots(arrangement, fieldTypes, item);
		const home = currentSlot(arrangement, item);
		session.current = {
			item,
			keyboard: activatorEvent instanceof KeyboardEvent,
			slots,
			at: slots.findIndex((slot) => sameSlot(slot, home)),
		};
		showSlot(home);
		setDragging(item);
		const name = nameOf(item);
		setAnnouncement(t`Picked up ${name}.`);
	};

	const handleDragMove = ({ active }: DragMoveEvent) => {
		const drag = session.current;
		const rect = active.rect.current.translated;
		if (!drag || drag.keyboard || !rect) return;
		const slot = slotAtPoint(
			arrangement,
			fieldTypes,
			drag.item,
			rect.top + rect.height / 2,
			boundsOf,
		);
		if (!sameSlot(slot, dropSlotRef.current)) showSlot(slot);
	};

	const handleDragEnd = () => {
		const drag = session.current;
		const slot = dropSlotRef.current;
		endDrag();
		if (!drag) return;
		const name = nameOf(drag.item);
		if (
			!slot ||
			sameSlot(slot, currentSlot(arrangement, drag.item)) ||
			!layoutSlots(arrangement, fieldTypes, drag.item).some((candidate) =>
				sameSlot(candidate, slot),
			)
		) {
			setAnnouncement(t`${name} was not moved.`);
			return;
		}
		const where = describeSlot(drag.item, slot);
		if (drag.keyboard) focusAfterChange("data-layout-handle", dragId(drag.item));
		commit(moveToSlot(arrangement, drag.item, slot));
		setAnnouncement(t`Moved ${name} to ${where}.`);
	};

	const handleDragCancel = () => {
		const drag = session.current;
		endDrag();
		if (!drag) return;
		const name = nameOf(drag.item);
		setAnnouncement(t`${name} was not moved.`);
	};

	const [groupRequest, setGroupRequest] = React.useState<
		| (GroupLabelRequest & {
				target:
					| { kind: "area"; place: "page" | "panel" }
					| { kind: "field"; slug: string }
					| { kind: "rename"; id: string };
		  })
		| null
	>(null);

	const submitGroupLabel = (label: string) => {
		const target = groupRequest?.target;
		if (!target) return;
		if (target.kind === "rename") {
			commit(renameGroup(arrangement, target.id, label));
			focusAfterDialog.current = controlSelector("data-layout-menu", layoutRowId.group(target.id));
			return;
		}
		const id = groupIdForLabel(label, groupIds(arrangement));
		if (target.kind === "area") {
			commit(addGroup(arrangement, target.place, { id, label }));
			focusAfterDialog.current = controlSelector("data-layout-menu", layoutRowId.group(id));
			setAnnouncement(
				t`Added the ${label} group. Drag fields into it, or choose it in a field's menu.`,
			);
			return;
		}
		commit(groupField(arrangement, target.slug, { id, label }));
		focusAfterDialog.current = controlSelector("data-layout-menu", target.slug);
		const name = nameOf({ kind: "field", slug: target.slug });
		setAnnouncement(t`Moved ${name} to ${label}.`);
	};

	const context: LayoutListContext = {
		arrangement,
		readOnly,
		dragging,
		dropAnchor:
			dragging && dropSlot && !sameSlot(dropSlot, currentSlot(arrangement, dragging))
				? slotAnchor(arrangement, dragging, dropSlot)
				: null,
		fieldsBySlug,
		notShown,
		partLabel,
		onEditField,
		onDeleteField,
		onMoveToPlace: (slug, place) => {
			commit(moveFieldToPlace(arrangement, slug, place));
			focusAfterChange("data-layout-menu", slug);
			const name = nameOf({ kind: "field", slug });
			const area = placeLabel(place);
			setAnnouncement(t`Moved ${name} to ${area}.`);
		},
		onMoveToGroup: (slug, group) => {
			const slot = currentSlot(arrangement, { kind: "field", slug });
			if (!slot) return;
			commit(
				group === null
					? moveToSlot(
							arrangement,
							{ kind: "field", slug },
							{
								place: slot.place,
								group: null,
								index:
									arrangement[slot.place].findIndex(
										(entry) => isLayoutGroup(entry) && entry.id === slot.group,
									) + 1,
							},
						)
					: moveFieldToGroup(arrangement, slug, group),
			);
			focusAfterChange("data-layout-menu", slug);
			const name = nameOf({ kind: "field", slug });
			const where = group === null ? placeLabel(slot.place) : (groupOf(group)?.label ?? group);
			setAnnouncement(t`Moved ${name} to ${where}.`);
		},
		onNewGroup: (slug) =>
			setGroupRequest({ mode: "create", label: "", target: { kind: "field", slug } }),
		onRemovePart: (part) => {
			commit(removeHeaderPart(arrangement, part));
			focusAfterChange("data-layout-add", "header");
			const name = partLabel(part);
			setAnnouncement(t`Removed ${name} from the header.`);
		},
		onRenameGroup: (group) =>
			setGroupRequest({
				mode: "rename",
				label: group.label,
				target: { kind: "rename", id: group.id },
			}),
		onRemoveGroup: (group, place) => {
			commit(removeGroup(arrangement, group.id));
			const first = group.fields[0];
			if (first === undefined) focusAfterChange("data-layout-add", place);
			else focusAfterChange("data-layout-menu", first);
			const name = group.label;
			setAnnouncement(
				first === undefined
					? t`Removed the ${name} group.`
					: t`Removed the ${name} group. Its fields stay where it was.`,
			);
		},
	};

	const addableParts = addableHeaderParts(arrangement, taxonomyNames);

	return (
		<LayoutContext.Provider value={context}>
			<div ref={containerRef} onFocus={rememberFocus}>
				{error && (
					<div role="alert" className="border-b p-4 wrap-anywhere">
						<Banner
							variant="error"
							title={t`The editor layout wasn't changed`}
							description={error}
						/>
					</div>
				)}
				<DndContext
					sensors={sensors}
					accessibility={{
						announcements: SILENT_ANNOUNCEMENTS,
						screenReaderInstructions: {
							draggable: t`To move a row, press Space or Enter, then use the up and down arrow keys to move it within and between the Header, Page and Settings panel, and in and out of groups. Press Space or Enter to drop it, or Escape to cancel.`,
						},
					}}
					onDragStart={handleDragStart}
					onDragMove={handleDragMove}
					onDragEnd={handleDragEnd}
					onDragCancel={handleDragCancel}
				>
					{LAYOUT_PLACES.map((place) => (
						<LayoutArea
							key={place}
							place={place}
							label={placeLabel(place)}
							description={t(PLACE_DESCRIPTIONS[place])}
							action={
								readOnly ? null : place === "header" ? (
									<DropdownMenu>
										<DropdownMenu.Trigger
											render={
												<Button
													variant="ghost"
													size="xs"
													icon={<Plus aria-hidden="true" />}
													disabled={addableParts.length === 0}
													data-layout-add="header"
												>
													{t`Add to header`}
												</Button>
											}
										/>
										<DropdownMenu.Content align="end">
											{addableParts.map((part) => (
												<DropdownMenu.Item
													key={part}
													onClick={() => {
														const next = addHeaderPart(arrangement, part);
														commit(next);
														// The menu returns focus to Add to header, unless that's now disabled.
														if (addableHeaderParts(next, taxonomyNames).length === 0) {
															focusAfterChange("data-layout-menu", layoutRowId.part(part));
														}
														const name = partLabel(part);
														setAnnouncement(t`Added ${name} to the header.`);
													}}
												>
													{partLabel(part)}
												</DropdownMenu.Item>
											))}
										</DropdownMenu.Content>
									</DropdownMenu>
								) : (
									<AddGroupButton
										place={place}
										area={placeLabel(place)}
										onClick={() => {
											focusAfterDialog.current = controlSelector("data-layout-add", place);
											setGroupRequest({
												mode: "create",
												label: "",
												target: { kind: "area", place },
											});
										}}
									/>
								)
							}
						/>
					))}
					<DragOverlay dropAnimation={null}>
						{dragging ? <DragPreview label={nameOf(dragging)} item={dragging} /> : null}
					</DragOverlay>
				</DndContext>
				<p className="sr-only" aria-live="polite">
					{announcement}
				</p>
				<GroupLabelDialog
					request={groupRequest}
					onClose={() => setGroupRequest(null)}
					onClosed={(focusIsFree) => {
						const selector = focusAfterDialog.current;
						focusAfterDialog.current = null;
						if (selector && focusIsFree) {
							containerRef.current?.querySelector<HTMLElement>(selector)?.focus();
						}
					}}
					onSubmit={submitGroupLabel}
				/>
			</div>
		</LayoutContext.Provider>
	);
}

function AddGroupButton({
	place,
	area,
	onClick,
}: {
	place: LayoutPlace;
	area: string;
	onClick: () => void;
}) {
	const { t } = useLingui();
	return (
		<Button
			variant="ghost"
			size="xs"
			icon={<Plus aria-hidden="true" />}
			onClick={onClick}
			data-layout-add={place}
			aria-label={t`Add group to ${area}`}
		>
			{t`Add group`}
		</Button>
	);
}

function LayoutArea({
	place,
	label,
	description,
	action,
}: {
	place: LayoutPlace;
	label: string;
	description: string;
	action: React.ReactNode;
}) {
	const { t } = useLingui();
	const { arrangement, dropAnchor } = useLayoutContext();
	const items = arrangement[place];
	const headingId = React.useId();
	const hintId = layoutRowId.areaHint(place);
	return (
		// flow-root keeps a last group's margin inside the area, so a drop just below the group lands
		// after it instead of in the next area.
		<section
			aria-labelledby={headingId}
			data-layout-row={layoutRowId.area(place)}
			className="flow-root border-t first-of-type:border-t-0"
		>
			<div className="flex min-h-9 items-center justify-between gap-3 border-b bg-kumo-tint/50 px-4 py-1.5">
				<div className="min-w-0">
					<h3
						id={headingId}
						className="text-xs font-medium uppercase tracking-wider text-kumo-subtle"
					>
						{label}
					</h3>
					<p className="text-xs text-kumo-subtle">{description}</p>
				</div>
				{action}
			</div>
			{items.length === 0 ? (
				<p
					data-layout-row={hintId}
					className={cn(
						"m-3 rounded-lg border border-dashed px-4 py-3 text-sm text-kumo-subtle",
						dropAnchor?.id === hintId && "border-kumo-brand bg-kumo-brand/5",
					)}
				>
					{t`Nothing shows here yet. Drag a field here, or use a field's menu.`}
				</p>
			) : (
				<ul className="divide-y">
					{items.map((entry) =>
						isLayoutGroup(entry) ? (
							<GroupBox key={itemRowId(entry)} group={entry} place={place} />
						) : (
							<LayoutRow key={itemRowId(entry)} entry={entry} place={place} group={null} />
						),
					)}
				</ul>
			)}
		</section>
	);
}

function DropLine({ edge }: { edge: "top" | "bottom" }) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-kumo-brand",
				edge === "top" ? "-top-px" : "-bottom-px",
			)}
		/>
	);
}

function useLayoutDraggable(item: LayoutDragItem, label: string, disabled: boolean) {
	const { t } = useLingui();
	const id = dragId(item);
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
		id,
		data: { item },
		disabled,
		attributes: { roleDescription: t`draggable` },
	});
	const handle = disabled ? (
		<span className="size-7 shrink-0" aria-hidden="true" />
	) : (
		<Button
			ref={setActivatorNodeRef}
			variant="ghost"
			size="sm"
			shape="square"
			{...attributes}
			{...listeners}
			data-layout-handle={id}
			aria-label={t`Move ${label}`}
			className="size-7 shrink-0 cursor-grab touch-none text-kumo-subtle active:cursor-grabbing"
			icon={<DotsSixVertical size={18} weight="bold" aria-hidden="true" />}
		/>
	);
	return { rowRef: setNodeRef, handle, isDragging };
}

function LayoutRow({
	entry,
	place,
	group,
}: {
	entry: string;
	place: LayoutPlace;
	group: EditorLayoutGroup | null;
}) {
	const { arrangement, fieldsBySlug, notShown, partLabel, readOnly, dropAnchor } =
		useLayoutContext();
	const part = place === "header" && isHeaderPart(entry);
	const notShownReason = part ? notShown.get(entry) : undefined;
	const field = part ? undefined : fieldsBySlug.get(entry);
	const label = part ? partLabel(entry) : (field?.label ?? entry);
	const item: LayoutDragItem = part
		? { kind: "part", part: entry }
		: { kind: "field", slug: entry };
	const rowId = dragId(item);
	const { rowRef, handle, isDragging } = useLayoutDraggable(item, label, readOnly);
	const anchor = dropAnchor?.id === rowId ? dropAnchor : null;

	return (
		<li
			ref={rowRef}
			data-layout-row={rowId}
			className={cn(
				"relative flex items-center gap-2 py-3 hover:bg-kumo-tint/25",
				group ? "px-2" : "px-3",
				isDragging && "opacity-50",
			)}
		>
			{handle}
			<div className="min-w-0 flex-1 wrap-anywhere">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-medium">{label}</span>
					<code dir="ltr" className="rounded bg-kumo-tint px-1.5 py-0.5 text-xs text-kumo-subtle">
						{entry}
					</code>
					{field && entry === arrangement.title && <TitleBadge />}
					{field && entry === arrangement.body && <BodyBadge />}
					{notShownReason && <NotShownBadge />}
				</div>
				{part ? <PartMeta notShownReason={notShownReason} /> : field && <FieldMeta field={field} />}
			</div>
			{!readOnly &&
				(part ? (
					<PartMenu part={entry} label={label} />
				) : (
					field && <FieldActions field={field} place={place} group={group} />
				))}
			{anchor && anchor.edge !== "fill" && <DropLine edge={anchor.edge} />}
		</li>
	);
}

function TitleBadge() {
	const { t } = useLingui();
	return <Badge variant="secondary">{t`Title`}</Badge>;
}

function BodyBadge() {
	const { t } = useLingui();
	return <Badge variant="secondary">{t`Body`}</Badge>;
}

function NotShownBadge() {
	const { t } = useLingui();
	return <Badge variant="secondary">{t`Not shown`}</Badge>;
}

function PartMeta({ notShownReason }: { notShownReason: string | undefined }) {
	const { t } = useLingui();
	return (
		<p className="mt-1 text-xs text-kumo-subtle">
			{notShownReason ? <bdi>{notShownReason}</bdi> : t`Header part`}
		</p>
	);
}

function FieldMeta({ field }: { field: SchemaField }) {
	const { t } = useLingui();
	return (
		<div className="mt-1 flex flex-wrap items-center gap-2">
			<span className={cn("text-xs text-kumo-subtle", !field.unsupportedType && "capitalize")}>
				{field.unsupportedType?.type ?? field.type}
			</span>
			{field.unsupportedType && <Badge variant="secondary">{t`Unsupported`}</Badge>}
			{field.required && <Badge variant="secondary">{t`Required`}</Badge>}
			{field.unique && <Badge variant="secondary">{t`Unique`}</Badge>}
			{field.searchable && <Badge variant="secondary">{t`Searchable`}</Badge>}
		</div>
	);
}

/** Keeps Kumo's check at the end edge in right-to-left layouts. */
function MenuCheck() {
	return (
		<DropdownMenu.RadioItemIndicator
			keepMounted
			className="m-0 ms-auto ps-4 data-unchecked:invisible"
		/>
	);
}

function FieldActions({
	field,
	place,
	group,
}: {
	field: SchemaField;
	place: LayoutPlace;
	group: EditorLayoutGroup | null;
}) {
	const { t } = useLingui();
	const { arrangement, onEditField, onDeleteField, onMoveToPlace, onMoveToGroup, onNewGroup } =
		useLayoutContext();
	const fieldTypes = { [field.slug]: field.type };
	const places = LAYOUT_PLACES.filter((candidate) =>
		placeAcceptsField(arrangement, fieldTypes, candidate, field.slug),
	);
	const canGroup = place !== "header" && field.slug !== arrangement.body;
	const groups = canGroup
		? arrangement[place].filter((entry): entry is EditorLayoutGroup => isLayoutGroup(entry))
		: [];
	const label = field.label;

	return (
		<div className="flex shrink-0 items-center gap-1">
			<Button
				variant="ghost"
				shape="square"
				onClick={() => onEditField(field)}
				disabled={Boolean(field.unsupportedType)}
				aria-label={t`Edit ${label} field`}
			>
				<Pencil className="h-4 w-4" />
			</Button>
			<Button
				variant="ghost"
				shape="square"
				onClick={() => onDeleteField(field)}
				aria-label={t`Delete ${label} field`}
			>
				<Trash className="h-4 w-4 text-kumo-danger" />
			</Button>
			{places.length > 1 || canGroup ? (
				<DropdownMenu>
					<DropdownMenu.Trigger
						render={
							<Button
								variant="ghost"
								shape="square"
								data-layout-menu={field.slug}
								aria-label={t`Show ${label} in`}
							>
								<DotsThree weight="bold" size={18} aria-hidden="true" />
							</Button>
						}
					/>
					<DropdownMenu.Content align="end">
						<DropdownMenu.RadioGroup
							value={place}
							onValueChange={(next: LayoutPlace) => {
								if (next !== place) onMoveToPlace(field.slug, next);
							}}
						>
							<DropdownMenu.Label className="text-xs text-kumo-subtle">{t`Show in`}</DropdownMenu.Label>
							{places.map((candidate) => (
								<DropdownMenu.RadioItem key={candidate} value={candidate}>
									{t(PLACE_LABELS[candidate])}
									<MenuCheck />
								</DropdownMenu.RadioItem>
							))}
						</DropdownMenu.RadioGroup>
						{canGroup && (
							<>
								<DropdownMenu.Separator />
								<DropdownMenu.Sub>
									<DropdownMenu.SubTrigger className="rtl:[&>svg:last-child]:-scale-x-100">
										<span className="flex-1">{t`Group`}</span>
									</DropdownMenu.SubTrigger>
									<DropdownMenu.SubContent>
										<DropdownMenu.RadioGroup
											value={group?.id ?? NO_GROUP}
											onValueChange={(next: string) => {
												if (next !== (group?.id ?? NO_GROUP)) {
													onMoveToGroup(field.slug, next === NO_GROUP ? null : next);
												}
											}}
										>
											<DropdownMenu.RadioItem value={NO_GROUP}>
												{t`No group`}
												<MenuCheck />
											</DropdownMenu.RadioItem>
											{groups.map((candidate) => (
												<DropdownMenu.RadioItem key={candidate.id} value={candidate.id}>
													{candidate.label}
													<MenuCheck />
												</DropdownMenu.RadioItem>
											))}
										</DropdownMenu.RadioGroup>
										<DropdownMenu.Separator />
										<DropdownMenu.Item
											icon={<Plus aria-hidden="true" />}
											onClick={() => onNewGroup(field.slug)}
										>
											{t`New group…`}
										</DropdownMenu.Item>
									</DropdownMenu.SubContent>
								</DropdownMenu.Sub>
							</>
						)}
					</DropdownMenu.Content>
				</DropdownMenu>
			) : (
				<span aria-hidden="true" className="size-9" />
			)}
		</div>
	);
}

/** A row's menu. `focusKey` lets the list return focus to it after a change remounts the row. */
function RowMenu({
	label,
	focusKey,
	children,
}: {
	label: string;
	focusKey: string;
	children: React.ReactNode;
}) {
	return (
		<DropdownMenu>
			<DropdownMenu.Trigger
				render={
					<Button variant="ghost" shape="square" data-layout-menu={focusKey} aria-label={label}>
						<DotsThree weight="bold" size={18} aria-hidden="true" />
					</Button>
				}
			/>
			<DropdownMenu.Content align="end">{children}</DropdownMenu.Content>
		</DropdownMenu>
	);
}

function PartMenu({ part, label }: { part: string; label: string }) {
	const { t } = useLingui();
	const { onRemovePart } = useLayoutContext();
	return (
		<RowMenu label={t`Actions for ${label}`} focusKey={layoutRowId.part(part)}>
			<DropdownMenu.Item icon={<Trash aria-hidden="true" />} onClick={() => onRemovePart(part)}>
				{t`Remove from header`}
			</DropdownMenu.Item>
		</RowMenu>
	);
}

function GroupBox({ group, place }: { group: EditorLayoutGroup; place: LayoutPlace }) {
	const { t } = useLingui();
	const { readOnly, dropAnchor, onRenameGroup, onRemoveGroup } = useLayoutContext();
	const item: LayoutDragItem = { kind: "group", id: group.id };
	const boxId = layoutRowId.group(group.id);
	const hintId = layoutRowId.groupHint(group.id);
	const headingId = React.useId();
	const { rowRef, handle, isDragging } = useLayoutDraggable(item, group.label, readOnly);
	const anchor = dropAnchor?.id === boxId ? dropAnchor : null;
	const label = group.label;

	return (
		<li
			data-layout-row={boxId}
			aria-labelledby={headingId}
			className={cn(
				"relative mx-3 my-2 rounded-lg border bg-kumo-base",
				isDragging && "opacity-50",
			)}
		>
			<div
				ref={rowRef}
				data-layout-row={layoutRowId.groupHeading(group.id)}
				className="flex items-center gap-2 rounded-t-lg bg-kumo-tint/40 px-2 py-1.5"
			>
				{handle}
				<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
					<h4 id={headingId} className="text-sm leading-5 font-semibold">
						{label}
					</h4>
					<code dir="ltr" className="rounded bg-kumo-tint px-1.5 py-0.5 text-xs text-kumo-subtle">
						{group.id}
					</code>
				</div>
				{!readOnly && (
					<RowMenu label={t`Actions for the ${label} group`} focusKey={boxId}>
						<DropdownMenu.Item
							icon={<Pencil aria-hidden="true" />}
							onClick={() => onRenameGroup(group)}
						>
							{t`Rename group…`}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							icon={<Trash aria-hidden="true" />}
							onClick={() => onRemoveGroup(group, place)}
						>
							{t`Remove group`}
						</DropdownMenu.Item>
					</RowMenu>
				)}
			</div>
			{group.fields.length === 0 ? (
				<p
					data-layout-row={hintId}
					className={cn(
						"m-2 rounded-md border border-dashed px-3 py-2 text-sm text-kumo-subtle",
						dropAnchor?.id === hintId && "border-kumo-brand bg-kumo-brand/5",
					)}
				>
					{t`Drag fields here, or choose this group in a field's menu. The group is saved once it holds a field.`}
				</p>
			) : (
				<ul className="divide-y border-t">
					{group.fields.map((slug) => (
						<LayoutRow key={slug} entry={slug} place={place} group={group} />
					))}
				</ul>
			)}
			{anchor && anchor.edge !== "fill" && <DropLine edge={anchor.edge} />}
		</li>
	);
}

function DragPreview({ label, item }: { label: string; item: LayoutDragItem }) {
	const code = item.kind === "field" ? item.slug : item.kind === "part" ? item.part : item.id;
	return (
		// As tall as the row, whose middle picks the drop slot. That keeps the card level with the
		// row's handle, and so with the pointer.
		<div aria-hidden="true" className="flex h-full cursor-grabbing items-center">
			<div className="flex w-full items-center gap-2 rounded-lg bg-kumo-base px-3 py-2.5 shadow-lg ring ring-kumo-line">
				<DotsSixVertical size={18} weight="bold" className="text-kumo-default" />
				<span className="min-w-0 truncate font-medium">{label}</span>
				<code
					dir="ltr"
					className="min-w-0 truncate rounded bg-kumo-tint px-1.5 py-0.5 text-xs text-kumo-subtle"
				>
					{code}
				</code>
			</div>
		</div>
	);
}
