import { Button, Loader, Tooltip } from "@cloudflare/kumo";
import {
	closestCenter,
	type CollisionDetection,
	DndContext,
	KeyboardSensor,
	type Modifier,
	MouseSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	sortableKeyboardCoordinates,
	SortableContext,
	type SortingStrategy,
	useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLingui } from "@lingui/react/macro";
import { X } from "@phosphor-icons/react";
import * as React from "react";

import { cn } from "../../lib/utils.js";
import { ignoreHeldEnter } from "../LayerMenu.js";
import { useDragAnnouncements } from "../useDragAnnouncements.js";
import type { TokenOption } from "./TokenField.js";

export type TokenVariant = "tag" | "person";

/** Marks what a chip, or [+], takes focus with. The arrow keys move between them in page order. */
export const TOKEN_STOP = { "data-token-stop": "" } as const;

/** Space between chips in px, across and between rows. */
const CHIP_GAP: Record<TokenVariant, number> = { tag: 6, person: 4 };

// `--add` is the width of [+] and the gap before it. The last chip keeps that much free after it
// and [+] sits there, so a wrapping row never leaves [+] on a line of its own.
export const CHIP_ROW: Record<TokenVariant, string> = {
	tag: "min-h-6 gap-1.5 [--add:1.875rem] pointer-coarse:min-h-8 pointer-coarse:[--add:2.375rem]",
	// Chips are 4px wider than what they show on each side, so a focus ring clears the avatar.
	person:
		"-mx-1 min-h-7 gap-1 [--add:1.75rem] pointer-coarse:min-h-8 pointer-coarse:[--add:2.25rem]",
};

/** Moves [+] into the room the last chip keeps for it. */
export const ADD_BESIDE_CHIP = "-ms-(--add)";

/** How far a row of chips starts before what's around it, in px. */
export const CHIP_ROW_INSET: Record<TokenVariant, number> = { tag: 0, person: 4 };

const CHIP: Record<TokenVariant, string> = {
	tag: "h-6 bg-kumo-tint px-2 text-[13px] leading-5 text-kumo-subtle pointer-coarse:h-8",
	person: "h-7 px-1 text-base leading-5 text-kumo-default pointer-coarse:h-8",
};

function chipClassName(variant: TokenVariant, removable: boolean, beforeAdd = false): string {
	return cn(
		"relative inline-flex min-w-0 items-center rounded-md outline-none",
		beforeAdd ? "me-(--add) max-w-[min(100%_-_var(--add),20rem)]" : "max-w-[min(100%,20rem)]",
		"focus-visible:ring-2 focus-visible:ring-kumo-brand has-focus-visible:ring-2 has-focus-visible:ring-kumo-brand",
		CHIP[variant],
		removable && "gap-0.5 pointer-coarse:pe-0",
		removable && variant === "tag" && "pe-1",
	);
}

/** Shows `note`, or the chip's own label once it's too long to read in place. */
function ChipTooltip({
	label,
	note,
	render,
}: {
	label: string;
	note: string | undefined;
	render: React.ReactElement;
}) {
	return (
		<Tooltip
			content={
				<span dir="auto" className="max-w-72 wrap-anywhere">
					{note ?? label}
				</span>
			}
			onOpenChange={(open, details) => {
				if (!open || note !== undefined) return;
				const text = details.trigger?.querySelector("[data-token-label]");
				if (!text || text.scrollWidth <= text.clientWidth) details.cancel();
			}}
			render={render}
		/>
	);
}

function ChipLabel({ label, lead }: { label: string; lead: React.ReactNode }) {
	return (
		<>
			{lead != null && <span className="me-1.5 inline-flex shrink-0">{lead}</span>}
			<span data-token-label="" dir="auto" className="min-w-0 truncate">
				{label}
			</span>
		</>
	);
}

interface ChipProps {
	option: TokenOption;
	lead: React.ReactNode;
	variant: TokenVariant;
	/** The last chip before [+]. */
	beforeAdd?: boolean;
}

/** A value shown for reading only. With `tabStop`, it takes focus so its note can be read. */
export function PlainChip({
	option,
	lead,
	variant,
	beforeAdd,
	note,
	tabStop,
}: ChipProps & { note?: string; tabStop?: boolean }) {
	return (
		<ChipTooltip
			label={option.label}
			note={note}
			render={
				<span
					data-token-id={option.id}
					className={chipClassName(variant, false, beforeAdd)}
					{...(tabStop !== undefined && { tabIndex: tabStop ? 0 : -1, ...TOKEN_STOP })}
				>
					<ChipLabel label={option.label} lead={lead} />
					{note !== undefined && <span className="sr-only">{note}</span>}
				</span>
			}
		/>
	);
}

interface RemovableChipProps extends ChipProps {
	/** Its label, with what tells it from another chip that has the same one. */
	name: string;
	tabStop: boolean;
	onRemove: (id: string) => void;
}

/** What the chip's tooltip adds to a label that two chips share. */
const noteOf = (name: string, { label }: TokenOption) => (name === label ? undefined : name);

function RemoveButton({
	name,
	onRemove,
	...stop
}: {
	name: string;
	onRemove: () => void;
	tabIndex: number;
	"data-token-stop"?: "";
}) {
	const { t } = useLingui();
	return (
		<Button
			variant="ghost"
			size="xs"
			shape="square"
			aria-label={t`Remove ${name}`}
			className="size-4 text-kumo-subtle/80 hover:bg-transparent hover:text-kumo-default focus-visible:text-kumo-default focus-visible:ring-0 pointer-coarse:size-8"
			icon={<X className="size-3" aria-hidden="true" />}
			onClick={onRemove}
			onKeyDown={ignoreHeldEnter}
			{...stop}
		/>
	);
}

export function RemovableChip({
	option,
	name,
	lead,
	variant,
	beforeAdd,
	tabStop,
	onRemove,
}: RemovableChipProps) {
	return (
		<ChipTooltip
			label={option.label}
			note={noteOf(name, option)}
			render={
				<span data-token-id={option.id} className={chipClassName(variant, true, beforeAdd)}>
					<ChipLabel label={option.label} lead={lead} />
					<RemoveButton
						name={name}
						onRemove={() => onRemove(option.id)}
						tabIndex={tabStop ? 0 : -1}
						{...TOKEN_STOP}
					/>
				</span>
			}
		/>
	);
}

/** A value on its way, as wide as its chip will be: the spinner sits where Remove goes. */
export function PendingChip({
	label,
	variant,
	beforeAdd,
}: {
	label: string;
	variant: TokenVariant;
	beforeAdd: boolean;
}) {
	const { t } = useLingui();
	return (
		<span className={chipClassName(variant, true, beforeAdd)}>
			<span className="inline-flex min-w-0 opacity-60">
				<ChipLabel label={label} lead={null} />
			</span>
			<span className="flex size-4 shrink-0 items-center justify-center pointer-coarse:size-8">
				<Loader size={12} aria-hidden="true" />
			</span>
			<span className="sr-only">{t`Adding…`}</span>
		</span>
	);
}

/**
 * A chip whose name is its drag handle. The handle takes the focus, except in a lone chip, which
 * has nowhere to move.
 */
function SortableChip({
	option,
	name,
	lead,
	variant,
	beforeAdd,
	tabStop,
	movable,
	keysId,
	onRemove,
}: RemovableChipProps & { movable: boolean; keysId: string }) {
	const { t } = useLingui();
	const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
		useSortable({ id: option.id, disabled: !movable });
	const stop = { tabIndex: tabStop ? 0 : -1, ...TOKEN_STOP };
	return (
		<span
			ref={setNodeRef}
			data-token-id={option.id}
			className={cn(
				chipClassName(variant, true, beforeAdd),
				"motion-reduce:transition-none!",
				isDragging && "z-10 bg-kumo-fill shadow-lg",
			)}
			style={{ transform: CSS.Translate.toString(transform), transition }}
		>
			<ChipTooltip
				label={option.label}
				note={noteOf(name, option)}
				render={
					<span
						ref={setActivatorNodeRef}
						className={cn(
							"inline-flex h-full min-w-0 items-center outline-none select-none",
							movable && "cursor-grab active:cursor-grabbing",
						)}
						{...(movable && {
							role: "button",
							"aria-label": t`Reorder ${name}`,
							"aria-describedby": keysId,
							...listeners,
							...stop,
						})}
					>
						<ChipLabel label={option.label} lead={lead} />
					</span>
				}
			/>
			<RemoveButton
				name={name}
				onRemove={() => onRemove(option.id)}
				{...(movable ? { tabIndex: -1 } : stop)}
			/>
		</span>
	);
}

interface ChipRow {
	width: number;
	rtl: boolean;
	/** The room the last chip keeps for [+]. */
	add: number;
}

/** Where chips of these widths go in the row's lines. */
function placeInRows(widths: readonly number[], { width: rowWidth, add }: ChipRow, gap: number) {
	let x = 0;
	let row = 0;
	return widths.map((width, index) => {
		const needed = index === widths.length - 1 ? width + add : width;
		if (x > 0 && Math.floor(x + needed) > rowWidth) {
			x = 0;
			row++;
		}
		const place = { x, row };
		x += width + gap;
		return place;
	});
}

/**
 * Shows each chip where it lands once the dragged one drops. Chips have different widths and
 * wrap, which dnd-kit's own strategies don't lay out.
 */
function wrappingStrategy(row: ChipRow, gap: number): SortingStrategy {
	return ({ rects, activeIndex, overIndex, index }) => {
		const rect = rects[index];
		if (!rect || overIndex < 0) return null;
		const before = rects.map((_, position) => position);
		const after = arrayMove(before, activeIndex, overIndex);
		const widthOf = (position: number) => rects[position]?.width ?? 0;
		const from = placeInRows(before.map(widthOf), row, gap)[index];
		const to = placeInRows(after.map(widthOf), row, gap)[after.indexOf(index)];
		if (!from || !to) return null;
		return {
			x: (to.x - from.x) * (row.rtl ? -1 : 1),
			y: (to.row - from.row) * (rect.height + gap),
			scaleX: 1,
			scaleY: 1,
		};
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

const restrictToRows: Modifier = ({ activeNodeRect, containerNodeRect, transform }) => {
	if (!activeNodeRect || !containerNodeRect) return transform;
	return {
		...transform,
		x: clamp(
			transform.x,
			containerNodeRect.left - activeNodeRect.left,
			containerNodeRect.right - activeNodeRect.right,
		),
		y: clamp(
			transform.y,
			containerNodeRect.top - activeNodeRect.top,
			containerNodeRect.bottom - activeNodeRect.bottom,
		),
	};
};

/** How far `at` is outside the space between two edges. */
const outside = (from: number, to: number, at: number) => Math.max(from - at, at - to, 0);

/**
 * Finds the chip under the pointer, or the nearest one in the line nearest to it. Chips differ in
 * width, so the one with the nearest middle can be in another line. On the dragged chip's own old
 * place, the middles of its line decide, so a wide chip moves before the pointer has left it.
 */
const underPointer: CollisionDetection = (args) => {
	const { active, droppableContainers, droppableRects, pointerCoordinates: pointer } = args;
	// The arrow keys have none.
	if (!pointer) return closestCenter(args);
	const places = droppableContainers.flatMap((container) => {
		const rect = droppableRects.get(container.id);
		if (!rect) return [];
		const x = outside(rect.left, rect.right, pointer.x);
		return [{ container, top: rect.top, x, y: outside(rect.top, rect.bottom, pointer.y) }];
	});
	const nearest = places.toSorted((a, b) => a.y - b.y || a.x - b.x)[0];
	if (!nearest) return [];
	if (nearest.container.id !== active.id) return [{ id: nearest.container.id }];
	const line = places.filter(({ top }) => top === nearest.top);
	return closestCenter({ ...args, droppableContainers: line.map(({ container }) => container) });
};

/** A chip on the move. From pick-up to drop, the arrow keys move it instead of the focus. */
export interface ChipDrag {
	/** How much taller the row gets if the chip drops here, in px. */
	growth: number;
}

/** Chips to drag into another order, or to pick up with Space and move with the arrow keys. */
export function SortableChips({
	tokens,
	variant,
	leadOf,
	nameOf,
	focusedId,
	rowRef,
	onDragChange,
	announce,
	onRemove,
	onChange,
	beforeAdd,
}: {
	tokens: readonly TokenOption[];
	variant: TokenVariant;
	leadOf: (option: TokenOption) => React.ReactNode;
	nameOf: (option: TokenOption) => string;
	focusedId: string | null;
	rowRef: React.RefObject<HTMLElement | null>;
	onDragChange: (drag: ChipDrag | null) => void;
	announce: (message: string) => void;
	onRemove: (id: string) => void;
	/** `moved` is the chip that changed places. */
	onChange: (ids: string[], moved: string) => void;
	/** [+] comes right after these chips. */
	beforeAdd: boolean;
}) {
	const { t } = useLingui();
	const keysId = React.useId();
	const ids = tokens.map((token) => token.id);
	const gap = CHIP_GAP[variant];
	const [row, setRow] = React.useState<ChipRow>({ width: 0, rtl: false, add: 0 });
	/** How much taller the row is with one chip moved. */
	const growthOf = (from: number, to: number) => {
		const chips = [...(rowRef.current?.querySelectorAll<HTMLElement>("[data-token-id]") ?? [])];
		const widths = chips.map((chip) => chip.getBoundingClientRect().width);
		const lastRow = (order: number[]) => placeInRows(order, row, gap).at(-1)?.row ?? 0;
		const added = lastRow(arrayMove(widths, from, to)) - lastRow(widths);
		return Math.max(0, added) * ((chips[0]?.offsetHeight ?? 0) + gap);
	};
	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);
	const drag = useDragAnnouncements({
		keys: ids,
		nameOf: (id) => {
			const token = tokens.find((other) => other.id === id);
			return token ? nameOf(token) : "";
		},
		announce,
		onMove: (from, to) => onChange(arrayMove(ids, from, to), ids[from]!),
	});
	return (
		<DndContext
			{...drag}
			sensors={sensors}
			collisionDetection={underPointer}
			modifiers={[restrictToRows]}
			onDragStart={(event) => {
				const element = rowRef.current;
				const add = element?.querySelector<HTMLElement>("[role=combobox]");
				if (element && add) {
					setRow({
						width: element.clientWidth,
						rtl: getComputedStyle(element).direction === "rtl",
						add: add.offsetWidth + gap,
					});
				}
				onDragChange({ growth: 0 });
				drag.onDragStart(event);
			}}
			onDragOver={(event) => {
				const to = event.over ? ids.indexOf(String(event.over.id)) : -1;
				if (to >= 0) onDragChange({ growth: growthOf(ids.indexOf(String(event.active.id)), to) });
				drag.onDragOver(event);
			}}
			onDragEnd={(event) => {
				onDragChange(null);
				drag.onDragEnd(event);
			}}
			onDragCancel={(event) => {
				onDragChange(null);
				drag.onDragCancel(event);
			}}
		>
			<SortableContext items={ids} strategy={wrappingStrategy(row, gap)}>
				{tokens.map((token, index) => (
					<SortableChip
						key={token.id}
						option={token}
						name={nameOf(token)}
						lead={leadOf(token)}
						variant={variant}
						beforeAdd={beforeAdd && index === tokens.length - 1}
						tabStop={focusedId === token.id}
						movable={tokens.length > 1}
						keysId={keysId}
						onRemove={onRemove}
					/>
				))}
			</SortableContext>
			<span id={keysId} hidden>
				{t`Press Space to pick it up, then the arrow keys to move it. Press Delete to remove it.`}
			</span>
		</DndContext>
	);
}
