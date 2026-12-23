import { Button, Combobox, Loader, Tooltip, useKumoToastManager } from "@cloudflare/kumo";
import { Combobox as ComboboxPrimitive } from "@cloudflare/kumo/primitives/combobox";
import { useLingui } from "@lingui/react/macro";
import { Plus, WarningCircle } from "@phosphor-icons/react";
import * as React from "react";

import { useStableCallback } from "../../lib/hooks.js";
import { rankTermMatches } from "../../lib/taxonomy-match.js";
import { cn } from "../../lib/utils.js";
import {
	ADD_BESIDE_CHIP,
	CHIP_ROW,
	CHIP_ROW_INSET,
	type ChipDrag,
	PlainChip,
	RemovableChip,
	SortableChips,
	TOKEN_STOP,
	type TokenVariant,
} from "./TokenChips.js";

export interface TokenOption {
	id: string;
	label: string;
	/** The group its row sits under, by `TokenGroup.id`. */
	group?: string;
	/** Indents the row under its parent while the list isn't filtered. */
	depth?: number;
	/** Shown after the label while filtering, such as a parent term. */
	hint?: string;
}

export interface TokenGroup {
	id: string;
	label: string;
}

export interface TokenCreate {
	/** One per place a new value can go. */
	id: string;
	/** `Create “x”`. Null hides the row for this query. */
	label: (query: string) => string | null;
	/** Where the new value goes, such as "Audiences", when there is more than one place. */
	hint?: string;
	/** Resolves once created; rejects to keep the query and show the error. */
	create: (query: string) => Promise<void> | void;
	/** Closes the menu before `create` runs, because it opens a dialog. */
	inDialog?: boolean;
}

export interface TokenSearch {
	query: string;
	onQueryChange: (query: string) => void;
	/** `loading` from the first keystroke, before a debounced request goes out. */
	status: "idle" | "loading" | "error";
	onRetry: () => void;
	/** More matches exist than `options` holds. */
	truncated?: boolean;
}

export interface TokenFieldProps {
	/** Names the chips and the menu, such as "Tags". */
	label: string;
	/** Names [+], and is its text while nothing is chosen, such as "Add tag". */
	addLabel: string;
	/** What the empty trigger shows instead of `+ addLabel`, such as a property row's "Empty". */
	emptyLabel?: string;
	/** Chosen values in order. */
	tokens: readonly TokenOption[];
	options: readonly TokenOption[];
	groups?: readonly TokenGroup[];
	onChange: (ids: string[]) => void;
	create?: readonly TokenCreate[];
	/** Replaces local filtering when options come from a server search. */
	search?: TokenSearch;
	sortable?: boolean;
	/** Chosen values that can't be removed, such as an automatic byline. */
	locked?: readonly { id: string; label: string; note: string }[];
	/** An avatar before the label, in chips and rows. */
	renderLead?: (option: TokenOption) => React.ReactNode;
	variant?: TokenVariant;
	readOnly?: boolean;
	/** Shown under the list. Pressing something in it closes the menu. */
	footer?: React.ReactNode;
	/** The options are still loading for the first time. */
	loading?: boolean;
	/** Called each time the menu opens, so a full option list can load on first use. */
	onOpen?: () => void;
}

/**
 * Chosen values as chips, then a [+] that opens a menu to search, toggle and create them. The
 * chips and [+] are one Tab stop: the arrow keys move between them, and Delete or Backspace
 * removes the focused one.
 */
export const TokenField = React.memo(function TokenField({
	readOnly = false,
	...props
}: TokenFieldProps): React.ReactElement | null {
	return readOnly ? <ReadOnlyTokens {...props} /> : <EditableTokens {...props} />;
});

function ReadOnlyTokens({
	label,
	emptyLabel,
	tokens,
	locked = [],
	renderLead,
	variant = "tag",
}: TokenFieldProps) {
	if (tokens.length === 0 && locked.length === 0) {
		return emptyLabel ? (
			<span className="text-[13px] leading-6 text-kumo-placeholder">{emptyLabel}</span>
		) : null;
	}
	return (
		<div
			role="group"
			aria-label={label}
			className={cn("flex min-w-0 flex-wrap items-center", CHIP_ROW[variant])}
		>
			{locked.map(({ note, ...option }) => (
				<PlainChip
					key={option.id}
					option={option}
					note={note}
					lead={renderLead?.(option)}
					variant={variant}
				/>
			))}
			{tokens.map((option) => (
				<PlainChip key={option.id} option={option} lead={renderLead?.(option)} variant={variant} />
			))}
		</div>
	);
}

/** How many matches a list shows before it asks for a narrower query. */
const MAX_ROWS = 100;
const NOTHING: string[] = [];
const PASTED_LINES = /\s*[\r\n]+\s*/g;
const CREATE_ROWS = "create";
/** How tall the menu's list is before it has any rows to measure: five of them. */
const LOADING_HEIGHT = 168;

type Direction = "ltr" | "rtl";

interface RowGroup {
	id: string;
	label: string | null;
	/** Row ids: an option's own, or `create:` and the id of the place it creates in. */
	items: string[];
}

/**
 * What the menu lines up with: where [+] is as the menu opens, measured from the corner of the
 * chips. [+] moves along as values are added, and the menu must not follow it. `inset` is how
 * far the row starts before the header's edge, which the menu never does.
 */
interface MenuAnchor {
	contextElement: HTMLElement;
	getBoundingClientRect: () => DOMRect;
	dir: Direction;
}

function menuAnchor(row: HTMLElement, trigger: HTMLElement, inset: number): MenuAnchor {
	const dir = getComputedStyle(row).direction === "rtl" ? "rtl" : "ltr";
	const from = row.getBoundingClientRect();
	const { left, right, top, width, height } = trigger.getBoundingClientRect();
	const inline = Math.max(inset, dir === "rtl" ? from.right - right : left - from.left);
	const block = top - from.top;
	return {
		contextElement: row,
		getBoundingClientRect: () => {
			const now = row.getBoundingClientRect();
			const x = dir === "rtl" ? now.right - inline - width : now.left + inline;
			return new DOMRect(x, now.top + block, width, height);
		},
		dir,
	};
}

function byPointer(event: Event): boolean {
	return event instanceof MouseEvent && (event.type !== "click" || event.detail > 0);
}

function EditableTokens({
	label,
	addLabel,
	emptyLabel,
	tokens,
	options,
	groups,
	onChange,
	create,
	search,
	sortable = false,
	locked = [],
	renderLead,
	variant = "tag",
	footer,
	loading = false,
	onOpen,
}: TokenFieldProps) {
	const { t, i18n } = useLingui();
	const toasts = useKumoToastManager();
	const labelId = React.useId();
	const rowRef = React.useRef<HTMLDivElement>(null);
	const triggerRef = React.useRef<HTMLButtonElement>(null);
	const inputRef = React.useRef<HTMLInputElement>(null);
	const [open, setOpen] = React.useState(false);
	/** From opening until the closing animation ends. */
	const [mounted, setMounted] = React.useState(false);
	const [animated, setAnimated] = React.useState(false);
	const [anchor, setAnchor] = React.useState<MenuAnchor | null>(null);
	const [localQuery, setLocalQuery] = React.useState("");
	const [creating, setCreating] = React.useState(false);
	const [createError, setCreateError] = React.useState<string | null>(null);
	const [message, setMessage] = React.useState("");
	/** The chip that holds the control's Tab stop, or null for [+]. */
	const [focusedId, setFocusedId] = React.useState<string | null>(null);
	const [drag, setDrag] = React.useState<ChipDrag | null>(null);
	const highlightedRef = React.useRef<string | undefined>(undefined);
	/**
	 * After Enter picks a match, the highlight stays on its row in the whole list. Another Enter
	 * would take it away again, so the highlight counts only once it moves.
	 */
	const [spent, setSpent] = React.useState(false);
	const keepQueryRef = React.useRef(false);
	const focusReturnedRef = React.useRef(false);
	const openRef = React.useRef(open);
	openRef.current = open;
	const dialogCreateRef = React.useRef<(() => void) | null>(null);

	const ids = React.useMemo(() => tokens.map((token) => token.id), [tokens]);
	const query = search?.query ?? localQuery;
	const setQuery = search?.onQueryChange ?? setLocalQuery;
	const needle = query.trim();

	const answered = search?.status === "idle";
	const matches = React.useMemo(() => {
		if (!needle) return options;
		const ranked = rankTermMatches(options, needle);
		// Until a server search answers, what's already here answers for it. Its answer can also
		// match on something the label doesn't show.
		return answered ? [...ranked, ...options.filter((option) => !ranked.includes(option))] : ranked;
	}, [answered, needle, options]);
	const optionById = React.useMemo(
		() => new Map(matches.slice(0, MAX_ROWS).map((option) => [option.id, option])),
		[matches],
	);
	const searching = search?.status === "loading";
	const waiting = loading || searching || creating;
	const settled = !waiting && search?.status !== "error";
	const createRows = new Map<string, TokenOption & { place: TokenCreate }>();
	if (needle && settled) {
		for (const place of create ?? []) {
			const id = `${CREATE_ROWS}:${place.id}`;
			const rowLabel = place.label(needle);
			if (rowLabel !== null) createRows.set(id, { id, label: rowLabel, hint: place.hint, place });
		}
	}
	const createKey = [...createRows.keys()].join("\n");
	const rowGroups = React.useMemo(() => {
		// An empty list drops the highlight, so it doesn't land on another row afterwards.
		if (creating) return [];
		const byGroup = new Map<string, RowGroup>();
		const headings = groups && groups.length > 1 ? groups : [];
		// Unfiltered, the groups keep their own order. Filtered, the group with the best match leads.
		if (!needle) {
			for (const group of headings) byGroup.set(group.id, { ...group, items: [] });
		}
		for (const option of optionById.values()) {
			const heading = headings.find((group) => group.id === option.group);
			const id = heading?.id ?? "";
			const group = byGroup.get(id) ?? { id, label: heading?.label ?? null, items: [] };
			group.items.push(option.id);
			byGroup.set(id, group);
		}
		const shown = [...byGroup.values()].filter((group) => group.items.length > 0);
		if (createKey) shown.push({ id: CREATE_ROWS, label: null, items: createKey.split("\n") });
		return shown;
	}, [createKey, creating, groups, needle, optionById]);

	/** The list's last height, which the loading state keeps so the menu doesn't collapse and regrow. */
	const listRef = React.useRef<HTMLDivElement>(null);
	const [listHeight, setListHeight] = React.useState(LOADING_HEIGHT);
	const popupRef = React.useRef<HTMLDivElement>(null);
	/** The menu's tallest since it opened. A menu above [+] stays that tall, so the search at its
	 * top doesn't move while the list gets shorter. */
	const [tallest, setTallest] = React.useState(0);
	/** Called just before the rows change, while the menu still shows the old ones. */
	const measureMenu = () => {
		if (listRef.current?.offsetHeight) setListHeight(listRef.current.offsetHeight);
		setTallest((current) => Math.max(current, popupRef.current?.offsetHeight ?? 0));
	};

	/** Set by a change made here, so other people's changes stay quiet. */
	const announceRef = React.useRef(false);
	const announcedRef = React.useRef(tokens);
	React.useEffect(() => {
		const before = announcedRef.current;
		announcedRef.current = tokens;
		if (!announceRef.current || before === tokens) return;
		const had = new Set(before.map((token) => token.id));
		const has = new Set(ids);
		const list = (labels: readonly string[]) =>
			new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(labels);
		const added = tokens.filter((token) => !had.has(token.id)).map((token) => token.label);
		const removed = before.filter((token) => !has.has(token.id)).map((token) => token.label);
		if (added.length > 0) {
			const names = list(added);
			setMessage(t`Added ${names}`);
		} else if (removed.length > 0) {
			const names = list(removed);
			setMessage(t`Removed ${names}`);
		} else return;
		announceRef.current = false;
	}, [i18n.locale, ids, t, tokens]);

	const change = useStableCallback((next: string[]) => {
		announceRef.current = true;
		onChange(next);
	});

	/** Where the focus goes once a removed chip is gone, by its place among the chips. */
	const refocusRef = React.useRef<number | null>(null);
	const removeToken = useStableCallback((id: string) => {
		refocusRef.current = ids.indexOf(id);
		change(ids.filter((other) => other !== id));
	});
	const orderRef = React.useRef(ids);
	React.useLayoutEffect(() => {
		const before = orderRef.current;
		orderRef.current = ids;
		const row = rowRef.current;
		if (before === ids || !row) return;
		const lost = focusedId !== null && !row.contains(document.activeElement);
		const gone = focusedId !== null && !ids.includes(focusedId);
		const place = refocusRef.current ?? (gone ? before.indexOf(focusedId) : null);
		refocusRef.current = null;
		if (place === null && !lost) return;
		const next = place === null ? focusedId : (ids[place] ?? ids.at(-1));
		const chip = [...row.querySelectorAll<HTMLElement>("[data-token-id]")].find(
			(element) => element.dataset.tokenId === next,
		);
		const stop = chip?.querySelector<HTMLElement>("[data-token-stop]") ?? triggerRef.current;
		stop?.focus();
		if (stop === triggerRef.current) setFocusedId(null);
	}, [focusedId, ids]);

	const runCreate = async (place: TokenCreate) => {
		if (creating) return;
		announceRef.current = true;
		if (place.inDialog) {
			dialogCreateRef.current = () => void place.create(needle);
			setOpen(false);
			return;
		}
		const submitted = query;
		measureMenu();
		setCreateError(null);
		setCreating(true);
		try {
			await place.create(needle);
			if (inputRef.current?.value === submitted) setQuery("");
		} catch (error) {
			const title = t`Couldn’t create “${needle}”`;
			const detail = error instanceof Error ? error.message : "";
			if (openRef.current) setCreateError(detail || title);
			else toasts.add({ title, description: detail, variant: "error" });
		} finally {
			setCreating(false);
		}
	};

	const pick = (next: string[], details: { event: Event; cancel: () => void }) => {
		const createId = next.find((id) => createRows.has(id));
		if (createId !== undefined) {
			details.cancel();
			const row = createRows.get(createId);
			if (row) void runCreate(row.place);
			return;
		}
		// The row under the pointer stays there, so the next click lands on what it aims at.
		keepQueryRef.current = byPointer(details.event);
		setSpent(!keepQueryRef.current && needle !== "");
		change(next);
	};

	const changeOpen = (next: boolean, details: { event: Event }) => {
		setAnimated(byPointer(details.event));
		if (next && rowRef.current && triggerRef.current) {
			setAnchor(menuAnchor(rowRef.current, triggerRef.current, CHIP_ROW_INSET[variant]));
			setQuery("");
			setCreateError(null);
			setSpent(false);
			setTallest(0);
			setMounted(true);
			onOpen?.();
		}
		focusReturnedRef.current = !next;
		setOpen(next);
	};

	const changeQuery = (next: string, details: { reason: string; cancel: () => void }) => {
		if (details.reason === "input-change") {
			keepQueryRef.current = false;
			setCreateError(null);
			setSpent(false);
		} else if (keepQueryRef.current && openRef.current) {
			keepQueryRef.current = false;
			details.cancel();
			// Typing again starts a new search.
			if (document.activeElement === inputRef.current) inputRef.current?.select();
			return;
		}
		measureMenu();
		setQuery(next);
	};

	const onInputKeyDown = (
		event: React.KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler: () => void },
	) => {
		if (event.nativeEvent.isComposing || event.which === 229) return;
		if (event.key === "Enter" && (highlightedRef.current === undefined || spent)) {
			// With nothing highlighted, Base UI would close the menu.
			event.preventDefault();
			event.preventBaseUIHandler();
			// A create that failed comes back without its highlight.
			const [row] = createRows.values();
			if (createError !== null && row) void runCreate(row.place);
		} else if (event.key === "Backspace" && query === "" && !event.repeat) {
			const last = ids.at(-1);
			if (last !== undefined) change(ids.filter((id) => id !== last));
		}
	};

	/** What was typed on [+], until the menu it opened gives the search the focus. */
	const typedRef = React.useRef("");
	const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
		// On a closed menu, Space presses the button.
		if (!open && event.key === " ") return;
		event.preventDefault();
		if (!open) changeOpen(true, { event: event.nativeEvent });
		typedRef.current += event.key;
	};
	const onSearchFocus = () => {
		const typed = typedRef.current;
		typedRef.current = "";
		if (typed) document.execCommand("insertText", false, typed);
	};

	const onPaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
		const text = event.clipboardData.getData("text").trim();
		if (!create?.length || text.search(PASTED_LINES) === -1) return;
		// The input would drop the line breaks and join the values. Inserted as typing, the text can
		// be undone and highlights the row it matches.
		event.preventDefault();
		document.execCommand("insertText", false, text.replace(PASTED_LINES, ", "));
	};

	const onRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const row = rowRef.current;
		if (!row || drag || event.altKey || event.ctrlKey || event.metaKey) return;
		// React also sends the keys pressed in the menu's portal here.
		if (!(event.target instanceof HTMLElement) || !row.contains(event.target)) return;
		if ((event.key === "Delete" || event.key === "Backspace") && focusedId !== null) {
			event.preventDefault();
			if (ids.includes(focusedId)) removeToken(focusedId);
			return;
		}
		const rtl = getComputedStyle(row).direction === "rtl";
		const stops = [...row.querySelectorAll<HTMLElement>("[data-token-stop]")];
		const at = stops.indexOf(event.target);
		let to: number;
		if (event.key === (rtl ? "ArrowRight" : "ArrowLeft")) to = Math.max(0, at - 1);
		else if (event.key === (rtl ? "ArrowLeft" : "ArrowRight")) to = at + 1;
		else if (event.key === "Home") to = 0;
		else if (event.key === "End") to = stops.length - 1;
		else return;
		event.preventDefault();
		stops[to]?.focus();
	};

	const leadOf = (option: TokenOption) => renderLead?.(option);
	const empty = tokens.length === 0 && locked.length === 0;
	const dir = anchor?.dir;
	const truncated = search ? search.truncated === true && settled : matches.length > MAX_ROWS;

	return (
		<div
			ref={rowRef}
			role="toolbar"
			aria-label={label}
			className={cn("relative flex min-w-0 flex-wrap items-center", CHIP_ROW[variant])}
			style={{ paddingBottom: drag?.growth || undefined }}
			onKeyDown={onRowKeyDown}
			onFocus={(event) => {
				if (!event.currentTarget.contains(event.target)) return;
				const chip = event.target.closest<HTMLElement>("[data-token-id]");
				setFocusedId(chip?.dataset.tokenId ?? null);
			}}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
			}}
		>
			{locked.map(({ note, ...option }, index) => (
				<PlainChip
					key={option.id}
					option={option}
					note={note}
					lead={leadOf(option)}
					variant={variant}
					beforeAdd={tokens.length === 0 && index === locked.length - 1}
					tabStop={focusedId === option.id}
				/>
			))}
			{sortable ? (
				<SortableChips
					tokens={tokens}
					variant={variant}
					leadOf={leadOf}
					focusedId={focusedId}
					rowRef={rowRef}
					onDragChange={setDrag}
					announce={setMessage}
					onRemove={removeToken}
					onChange={onChange}
				/>
			) : (
				tokens.map((option, index) => (
					<RemovableChip
						key={option.id}
						option={option}
						lead={leadOf(option)}
						variant={variant}
						beforeAdd={index === tokens.length - 1}
						tabStop={focusedId === option.id}
						onRemove={removeToken}
					/>
				))
			)}
			<Combobox<string, true>
				multiple
				autoHighlight
				items={rowGroups}
				filter={null}
				// Base UI opens a list scrolled to its first chosen row. It looks for one while closed.
				value={mounted ? ids : NOTHING}
				onValueChange={pick}
				inputValue={query}
				onInputValueChange={changeQuery}
				onItemHighlighted={(id, { reason }) => {
					highlightedRef.current = id;
					if (reason !== "none") setSpent(false);
				}}
				open={open}
				onOpenChange={changeOpen}
				onOpenChangeComplete={(isOpen) => {
					if (isOpen) return;
					setMounted(false);
					dialogCreateRef.current?.();
					dialogCreateRef.current = null;
				}}
			>
				<Tooltip
					content={addLabel}
					disabled={open || empty}
					onOpenChange={(next, details) => {
						// The focus the closing menu gives back asks for no explanation.
						if (next && details.reason === "trigger-focus" && focusReturnedRef.current) {
							details.cancel();
						}
						focusReturnedRef.current = false;
					}}
					render={
						<Combobox.Trigger
							ref={triggerRef}
							tabIndex={focusedId === null ? 0 : -1}
							onKeyDown={onTriggerKeyDown}
							// A combobox takes no name from its text. The visible word comes first, so
							// voice control finds it.
							{...(empty && emptyLabel
								? { "aria-labelledby": `${labelId}-empty ${labelId}-add` }
								: { "aria-label": addLabel })}
							render={
								<Button
									variant="ghost"
									size="xs"
									className={cn(
										"h-6 rounded-md text-kumo-subtle hover:text-kumo-default data-popup-open:bg-kumo-tint data-popup-open:text-kumo-default pointer-coarse:h-8",
										empty
											? "-ms-1.5 w-auto max-w-[calc(100%+0.375rem)] min-w-0 shrink gap-1 px-1.5 font-normal"
											: cn("w-6 justify-center p-0 pointer-coarse:w-8", ADD_BESIDE_CHIP),
										empty && variant === "person" && "ms-0 h-7 max-w-full px-1",
										empty && emptyLabel && "text-kumo-placeholder",
										// The chips make room for the dragged one without it.
										drag && "invisible",
									)}
								/>
							}
							{...TOKEN_STOP}
						>
							{(!empty || !emptyLabel) && <Plus className="size-3.5 shrink-0" aria-hidden="true" />}
							{empty && (
								<span
									id={emptyLabel ? `${labelId}-empty` : undefined}
									className={cn(
										"min-w-0 truncate",
										variant === "person" ? "text-base" : "text-[13px]",
										"leading-5",
									)}
								>
									{emptyLabel ?? addLabel}
								</span>
							)}
							{empty && emptyLabel && (
								<span id={`${labelId}-add`} className="sr-only">
									{addLabel}
								</span>
							)}
						</Combobox.Trigger>
					}
				/>
				<ComboboxPrimitive.Portal>
					<ComboboxPrimitive.Positioner
						dir={dir}
						anchor={anchor}
						align="start"
						sideOffset={6}
						className="z-[100]"
					>
						<ComboboxPrimitive.Popup
							ref={popupRef}
							aria-label={label}
							style={{ "--tallest": `${tallest}px` } as React.CSSProperties}
							className={cn(
								"flex max-h-(--available-height) data-[side=top]:min-h-[min(var(--tallest),var(--available-height))] w-72 max-w-(--available-width) flex-col overflow-hidden rounded-lg bg-kumo-base text-kumo-default shadow-lg ring ring-kumo-line outline-none",
								animated &&
									"origin-(--transform-origin) transition-[scale,opacity] duration-150 ease-emdash data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-97 data-starting-style:opacity-0 motion-reduce:data-starting-style:scale-100",
							)}
						>
							<div className="relative shrink-0 border-b border-kumo-hairline">
								<Combobox.Input
									ref={inputRef}
									aria-label={addLabel}
									placeholder={create?.length ? t`Search or create…` : t`Search…`}
									enterKeyHint="done"
									className="mt-0 h-10 rounded-none bg-transparent px-3 pe-9 text-[13px] leading-5 ring-0 first:mb-0 focus:ring-0 pointer-coarse:text-base"
									onKeyDown={onInputKeyDown}
									onFocus={onSearchFocus}
									onPaste={onPaste}
								/>
								{waiting && (
									<span className="pointer-events-none absolute inset-y-0 end-3 flex items-center">
										<Loader size={14} aria-hidden="true" />
									</span>
								)}
							</div>
							<div className="flex min-h-0 grow flex-col">
								<ComboboxPrimitive.Empty className="empty:hidden">
									{(waiting || settled) && (
										<p
											className="px-3 py-2.5 text-[13px] leading-5 text-pretty text-kumo-subtle"
											style={waiting ? { minHeight: listHeight } : undefined}
										>
											{creating
												? t`Creating…`
												: waiting
													? t`Loading…`
													: needle
														? t`No matches`
														: create?.length
															? t`Type a name to create one`
															: t`Nothing to choose from yet`}
										</p>
									)}
								</ComboboxPrimitive.Empty>
								<Combobox.List
									ref={listRef}
									className="emdash-auto-scrollbar max-h-70 scroll-py-1 p-1 data-empty:hidden"
								>
									{(group: RowGroup) => (
										<ComboboxPrimitive.Group
											key={group.id}
											items={group.items}
											className={cn(
												group.id === CREATE_ROWS &&
													"-mx-1 mt-1 border-t border-kumo-hairline px-1 pt-1 first:mt-0 first:border-t-0 first:pt-0",
											)}
										>
											{group.label !== null && (
												<Combobox.GroupLabel className="mx-0 flex h-7 items-end px-2 py-0 pb-1 text-xs leading-4 font-medium">
													<bdi className="truncate">{group.label}</bdi>
												</Combobox.GroupLabel>
											)}
											<Combobox.Collection>
												{(id: string) => {
													const createRow = createRows.get(id);
													const option = createRow ?? optionById.get(id);
													if (!option) return null;
													return (
														<Combobox.Item
															key={id}
															value={id}
															title={[option.label, option.hint].filter(Boolean).join(" · ")}
															className={cn(
																"mx-0 min-h-8 grid-cols-[minmax(0,1fr)_16px] items-center rounded px-2 py-1.5 text-[13px] leading-5 pointer-coarse:min-h-10",
																// It never has a check mark, so its text takes that column too.
																createRow && "grid-cols-[minmax(0,1fr)]",
																spent && "data-highlighted:bg-transparent",
															)}
														>
															{createRow ? (
																<CreateRow option={option} />
															) : (
																<OptionRow
																	option={option}
																	lead={leadOf(option)}
																	filtered={needle !== ""}
																/>
															)}
														</Combobox.Item>
													);
												}}
											</Combobox.Collection>
										</ComboboxPrimitive.Group>
									)}
								</Combobox.List>
							</div>
							{createError !== null && (
								<MenuNote role="alert" tone="error">
									{createError}
								</MenuNote>
							)}
							{search?.status === "error" && (
								<MenuNote role="alert" tone="error">
									<span className="flex-1">{t`Couldn’t search`}</span>
									<Button size="xs" variant="secondary" onClick={search.onRetry}>
										{t`Retry`}
									</Button>
								</MenuNote>
							)}
							{truncated && <MenuNote>{t`Keep typing to narrow the list`}</MenuNote>}
							{footer != null && (
								<div
									className="shrink-0 border-t border-kumo-hairline p-1"
									onClick={() => setOpen(false)}
								>
									{footer}
								</div>
							)}
						</ComboboxPrimitive.Popup>
					</ComboboxPrimitive.Positioner>
				</ComboboxPrimitive.Portal>
			</Combobox>
			<span role="status" className="sr-only">
				{message}
			</span>
		</div>
	);
}

function OptionRow({
	option,
	lead,
	filtered,
}: {
	option: TokenOption;
	lead: React.ReactNode;
	filtered: boolean;
}) {
	return (
		<span
			className="flex min-w-0 items-start gap-2"
			style={filtered || !option.depth ? undefined : { paddingInlineStart: `${option.depth}rem` }}
		>
			{lead != null && <span className="flex h-5 shrink-0 items-center">{lead}</span>}
			<span className="line-clamp-2 min-w-0 wrap-anywhere">
				<bdi>{option.label}</bdi>
				{filtered && option.hint && (
					<span className="text-kumo-subtle">
						<span aria-hidden="true"> · </span>
						<bdi>{option.hint}</bdi>
					</span>
				)}
			</span>
		</span>
	);
}

/** One line, where the typed name gives way before the place it goes: the search shows the name. */
function CreateRow({ option }: { option: TokenOption }) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			<Plus className="size-3.5 shrink-0" aria-hidden="true" />
			<span dir="auto" className="min-w-0 truncate">
				{option.label}
			</span>
			{option.hint && (
				<span className="-ms-1 flex max-w-[45%] shrink-0 gap-1 text-kumo-subtle">
					<span aria-hidden="true">·</span>
					<span dir="auto" className="min-w-0 truncate">
						{option.hint}
					</span>
				</span>
			)}
		</span>
	);
}

function MenuNote({
	tone,
	role,
	children,
}: {
	tone?: "error";
	role?: "alert";
	children: React.ReactNode;
}) {
	return (
		<div
			role={role}
			className={cn(
				"flex shrink-0 items-center gap-2 border-t border-kumo-hairline px-3 py-2 text-xs leading-4 text-pretty wrap-anywhere",
				tone === "error" ? "text-kumo-danger" : "text-kumo-subtle",
			)}
		>
			{tone === "error" && <WarningCircle className="size-3.5 shrink-0" aria-hidden="true" />}
			{children}
		</div>
	);
}
