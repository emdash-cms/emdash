// Menus layered like Kumo's dialogs: what there is to choose from is on a card, and what else the
// menu does is on the layer behind it. Text and icons on both line up.

import { WarningCircle } from "@phosphor-icons/react";
import * as React from "react";

import { cn } from "../lib/utils.js";

export const LAYER_MENU =
	"flex max-h-(--available-height) max-w-(--available-width) flex-col overflow-hidden rounded-xl bg-kumo-elevated p-1 text-kumo-default shadow-lg ring ring-kumo-line outline-none data-[side=top]:max-h-[min(--spacing(82.75),var(--available-height))] data-[side=top]:min-h-[min(var(--tallest),var(--available-height))] forced-colors:border";

/**
 * The menu's ref. A menu above what opened it stays as tall as it has been, and a full list makes
 * room for what comes under it. So the search at its top doesn't move while someone types.
 */
export function keepMenuHeight(menu: HTMLElement | null) {
	if (!menu) return;
	let tallest = 0;
	const observer = new ResizeObserver(() => {
		if (!menu.isConnected) observer.disconnect();
		tallest = Math.max(tallest, menu.offsetHeight);
		menu.style.setProperty("--tallest", `${tallest}px`);
	});
	observer.observe(menu);
}

export const LAYER_MENU_MOTION =
	"origin-(--transform-origin) transition-[scale,opacity] duration-150 ease-emdash data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-97 data-starting-style:opacity-0 motion-reduce:data-starting-style:scale-100";

/** Highlights the row the pointer moves to, for rows that take the focus and then call `highlight`. */
export function onRowMouseMove(highlight: () => void) {
	return ({ movementX, movementY, currentTarget }: React.MouseEvent<HTMLElement>) => {
		// Safari says so too when the list scrolls under a pointer that rests.
		if (movementX === 0 && movementY === 0) return;
		// Enter presses the row with the focus, unless the search has it.
		if (document.activeElement instanceof HTMLInputElement) highlight();
		else currentTarget.focus({ preventScroll: true });
	};
}

/**
 * For a button that can take the focus while Enter is held down, such as a neighbour of what the
 * key removed or the button of a menu it closed. The key would press this one too.
 */
export function ignoreHeldEnter(event: React.KeyboardEvent) {
	if (event.key === "Enter" && event.repeat) event.preventDefault();
}

/** The top of the card, around its search. */
export const LAYER_MENU_SEARCH =
	"relative shrink-0 rounded-t-lg border border-kumo-hairline bg-kumo-base";

/** Added to it when it's the whole card. A menu that keeps its height has room for more. */
export const LAYER_MENU_SEARCH_ALONE = "rounded-b-lg in-data-[side=top]:rounded-b-none";

export const LAYER_MENU_INPUT =
	"h-10 w-full rounded-none bg-transparent px-3 pe-9 text-[13px] leading-5 ring-0 focus:ring-0 pointer-coarse:text-base forced-colors:rounded-lg forced-colors:focus:-outline-offset-6";

/** The rest of the card, around its list or the words in its place. */
export const LAYER_MENU_BODY =
	"flex min-h-0 grow flex-col overflow-hidden rounded-b-lg border border-t-0 border-kumo-hairline bg-kumo-base";

/** Added to it when the search is the whole card, unless there's room for more. */
export const LAYER_MENU_BODY_SPARE = "hidden in-data-[side=top]:flex";

/** In the place of the list. A menu that keeps its height has more room than they need. */
export const LAYER_MENU_WORDS =
	"px-3 py-2.5 text-[13px] leading-5 text-pretty text-kumo-subtle in-data-[side=top]:my-auto in-data-[side=top]:text-center";

export const LAYER_MENU_LIST =
	"emdash-auto-scrollbar emdash-menu-list max-h-70 min-h-0 scroll-py-1 overflow-y-auto overscroll-contain p-1";

// A row with `data-highlighted` is the one that Enter picks.
const ROW =
	"grid min-h-8 grid-cols-[minmax(0,1fr)_16px] items-center gap-2 py-1.5 text-start text-[13px] leading-5 outline-none pointer-coarse:min-h-10 forced-colors:data-highlighted:outline-2 forced-colors:data-highlighted:-outline-offset-2 forced-colors:data-highlighted:outline-[Highlight] forced-colors:data-highlighted:outline-solid";

/** A value on the card, with room for its check mark. */
export const LAYER_MENU_ITEM = `${ROW} mx-0 rounded px-2 data-highlighted:bg-kumo-tint`;

/** Something to do on the layer behind the card, with room for its icon. */
export const LAYER_MENU_ACTION = `${ROW} mt-1 h-auto w-full shrink-0 rounded-lg px-3.25 font-normal data-highlighted:bg-kumo-fill/50`;

export const LAYER_MENU_ACTION_ICON = "size-3.5 justify-self-center text-kumo-subtle";

/** What a row on the card says: a value, and what tells it from the others. */
export function LayerMenuValue({
	label,
	hint,
	slug,
	depth,
	lead,
}: {
	label: string;
	hint?: string;
	slug?: string;
	/** How many levels it's indented. */
	depth?: number;
	/** An avatar before the label. */
	lead?: React.ReactNode;
}) {
	return (
		<span
			title={[label, hint, slug].filter(Boolean).join(" · ")}
			className="flex min-w-0 items-start gap-2"
			style={depth ? { paddingInlineStart: `${depth}rem` } : undefined}
		>
			{lead != null && <span className="flex h-5 shrink-0 items-center">{lead}</span>}
			<span className="min-w-0 wrap-anywhere">
				<span className="line-clamp-2">
					<bdi>{label}</bdi>
					{hint && (
						<span className="text-kumo-subtle">
							{" "}
							<span aria-hidden="true">·</span> <bdi>{hint}</bdi>
						</span>
					)}
				</span>
				{slug && (
					<span className="block text-xs leading-4 text-kumo-subtle">
						<bdi>{slug}</bdi>
					</span>
				)}
			</span>
		</span>
	);
}

/** Something the menu says on the layer behind the card. */
export function LayerMenuNote({
	id,
	tone,
	role,
	children,
}: {
	id?: string;
	tone?: "error";
	role?: "alert" | "status";
	children: React.ReactNode;
}) {
	return (
		<div
			id={id}
			role={role}
			className={cn(
				"mt-1 flex shrink-0 items-center gap-2 px-3.25 py-1.5 text-xs leading-4 text-pretty wrap-anywhere",
				tone === "error" ? "text-kumo-danger" : "text-kumo-subtle",
			)}
		>
			{tone === "error" && <WarningCircle className="size-3.5 shrink-0" aria-hidden="true" />}
			{children}
		</div>
	);
}
