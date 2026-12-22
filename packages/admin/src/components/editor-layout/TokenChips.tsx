import { Button, Tooltip } from "@cloudflare/kumo";
import {
	closestCenter,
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
import { useDragAnnouncements } from "../useDragAnnouncements.js";
import type { TokenOption } from "./TokenField.js";

export type TokenVariant = "tag" | "person";

/** Marks what a chip, or [+], takes focus with. The arrow keys move between them in page order. */
export const TOKEN_STOP = { "data-token-stop": "" } as const;

/** Space between chips in px, across and between rows. */
const CHIP_GAP: Record<TokenVariant, number> = { tag: 6, person: 4 };

export const CHIP_ROW: Record<TokenVariant, string> = {
	tag: "min-h-6 gap-1.5 pointer-coarse:min-h-8",
	// Chips are 4px wider than what they show on each side, so a focus ring clears the avatar.
	person: "-mx-1 min-h-7 gap-1 pointer-coarse:min-h-8",
};

/** How far a row of chips starts before what's around it, in px. */
export const CHIP_ROW_INSET: Record<TokenVariant, number> = { tag: 0, person: 4 };

const CHIP: Record<TokenVariant, string> = {
	tag: "h-6 bg-kumo-tint px-2 text-[13px] leading-5 text-kumo-subtle pointer-coarse:h-8",
	person: "h-7 px-1 text-base leading-5 text-kumo-default pointer-coarse:h-8",
};

function chipClassName(variant: TokenVariant, removable: boolean): string {
	return cn(
		"relative inline-flex max-w-[min(100%,20rem)] min-w-0 items-center rounded-md outline-none",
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
	note?: string;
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
}

/** A value shown for reading only. With `tabStop`, it takes focus so its note can be read. */
export function PlainChip({
	option,
	lead,
	variant,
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
					className={chipClassName(variant, false)}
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
	tabStop: boolean;
	onRemove: (id: string) => void;
}

function RemoveButton({
	option,
	onRemove,
	...stop
}: {
	option: TokenOption;
	onRemove: (id: string) => void;
	tabIndex: number;
	"data-token-stop"?: "";
}) {
	const { t } = useLingui();
	return (
		<Button
			variant="ghost"
			size="xs"
			shape="square"
			aria-label={t`Remove ${option.label}`}
			className="size-4 text-kumo-subtle/80 hover:bg-transparent hover:text-kumo-default focus-visible:text-kumo-default focus-visible:ring-0 pointer-coarse:size-8"
			icon={<X className="size-3" aria-hidden="true" />}
			onClick={() => onRemove(option.id)}
			{...stop}
		/>
	);
}

export function RemovableChip({ option, lead, variant, tabStop, onRemove }: RemovableChipProps) {
	return (
		<ChipTooltip
			label={option.label}
			render={
				<span data-token-id={option.id} className={chipClassName(variant, true)}>
					<ChipLabel label={option.label} lead={lead} />
					<RemoveButton
						option={option}
						onRemove={onRemove}
						tabIndex={tabStop ? 0 : -1}
						{...TOKEN_STOP}
					/>
				</span>
			}
		/>
	);
}

/**
 * A chip whose name is its drag handle. The handle takes the focus, except in a lone chip, which
 * has nowhere to move.
 */
function SortableChip({
	option,
	lead,
	variant,
	tabStop,
	movable,
	onRemove,
}: RemovableChipProps & { movable: boolean }) {
	const { t } = useLingui();
	const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
		useSortable({ id: option.id, disabled: !movable });
	const stop = { tabIndex: tabStop ? 0 : -1, ...TOKEN_STOP };
	return (
		<span
			ref={setNodeRef}
			data-token-id={option.id}
			className={cn(
				chipClassName(variant, true),
				"motion-reduce:transition-none!",
				isDragging && "z-10 bg-kumo-base shadow-md ring ring-kumo-line",
			)}
			style={{ transform: CSS.Translate.toString(transform), transition }}
		>
			<ChipTooltip
				label={option.label}
				render={
					<span
						ref={setActivatorNodeRef}
						className={cn(
							"inline-flex h-full min-w-0 items-center outline-none select-none",
							movable && "cursor-grab active:cursor-grabbing",
						)}
						{...(movable && {
							role: "button",
							"aria-label": t`Reorder ${option.label}`,
							...listeners,
							...stop,
						})}
					>
						<ChipLabel label={option.label} lead={lead} />
					</span>
				}
			/>
			<RemoveButton option={option} onRemove={onRemove} {...(movable ? { tabIndex: -1 } : stop)} />
		</span>
	);
}

/** Where chips of these widths go, in rows no wider than `rowWidth`. */
function placeInRows(widths: readonly number[], rowWidth: number, gap: number) {
	let x = 0;
	let row = 0;
	return widths.map((width) => {
		if (x > 0 && Math.floor(x + width) > rowWidth) {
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
function wrappingStrategy(rowWidth: number, gap: number, rtl: boolean): SortingStrategy {
	return ({ rects, activeIndex, overIndex, index }) => {
		const rect = rects[index];
		if (!rect || overIndex < 0) return null;
		const before = rects.map((_, position) => position);
		const after = arrayMove(before, activeIndex, overIndex);
		const widthOf = (position: number) => rects[position]?.width ?? 0;
		const from = placeInRows(before.map(widthOf), rowWidth, gap)[index];
		const to = placeInRows(after.map(widthOf), rowWidth, gap)[after.indexOf(index)];
		if (!from || !to) return null;
		return {
			x: (to.x - from.x) * (rtl ? -1 : 1),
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
	focusedId,
	rowRef,
	onDragChange,
	announce,
	onRemove,
	onChange,
}: {
	tokens: readonly TokenOption[];
	variant: TokenVariant;
	leadOf: (option: TokenOption) => React.ReactNode;
	focusedId: string | null;
	rowRef: React.RefObject<HTMLElement | null>;
	onDragChange: (drag: ChipDrag | null) => void;
	announce: (message: string) => void;
	onRemove: (id: string) => void;
	onChange: (ids: string[]) => void;
}) {
	const ids = tokens.map((token) => token.id);
	const gap = CHIP_GAP[variant];
	const [row, setRow] = React.useState({ width: 0, rtl: false });
	/** How much taller the row is with one chip moved, counting [+] after the last. */
	const growthOf = (from: number, to: number) => {
		const items = [
			...(rowRef.current?.querySelectorAll<HTMLElement>("[data-token-id], [role=combobox]") ?? []),
		];
		const widths = items.map((item) => item.getBoundingClientRect().width);
		const lastRow = (order: number[]) => placeInRows(order, row.width, gap).at(-1)?.row ?? 0;
		const added = lastRow(arrayMove(widths, from, to)) - lastRow(widths);
		return Math.max(0, added) * ((items[0]?.offsetHeight ?? 0) + gap);
	};
	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);
	const drag = useDragAnnouncements({
		keys: ids,
		nameOf: (id) => tokens.find((token) => token.id === id)?.label ?? "",
		announce,
		onMove: (from, to) => onChange(arrayMove(ids, from, to)),
	});
	return (
		<DndContext
			{...drag}
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={[restrictToRows]}
			onDragStart={(event) => {
				const element = rowRef.current;
				if (element) {
					setRow({
						width: element.clientWidth,
						rtl: getComputedStyle(element).direction === "rtl",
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
			<SortableContext items={ids} strategy={wrappingStrategy(row.width, gap, row.rtl)}>
				{tokens.map((token) => (
					<SortableChip
						key={token.id}
						option={token}
						lead={leadOf(token)}
						variant={variant}
						tabStop={focusedId === token.id}
						movable={tokens.length > 1}
						onRemove={onRemove}
					/>
				))}
			</SortableContext>
		</DndContext>
	);
}
