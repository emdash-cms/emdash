import { Button, Combobox, Loader, Tooltip, useKumoToastManager } from "@cloudflare/kumo";
import { Combobox as ComboboxPrimitive } from "@cloudflare/kumo/primitives/combobox";
import { useLingui } from "@lingui/react/macro";
import { CaretRight, Plus } from "@phosphor-icons/react";
import * as React from "react";
import { flushSync } from "react-dom";

import { isConnectionError } from "../../lib/api/client.js";
import { useStableCallback } from "../../lib/hooks.js";
import { rankTermMatches, termExactMatches, termMatches } from "../../lib/taxonomy-match.js";
import { cn } from "../../lib/utils.js";
import {
	LAYER_MENU,
	LAYER_MENU_ACTION,
	LAYER_MENU_ACTION_ICON,
	LAYER_MENU_BODY,
	LAYER_MENU_BODY_SPARE,
	LAYER_MENU_INPUT,
	LAYER_MENU_ITEM,
	LAYER_MENU_LIST,
	LAYER_MENU_MOTION,
	LAYER_MENU_SEARCH,
	LAYER_MENU_SEARCH_ALONE,
	LAYER_MENU_WORDS,
	LayerMenuNote,
	LayerMenuValue,
	ignoreHeldEnter,
	keepMenuHeight,
} from "../LayerMenu.js";
import { type PendingToken, type TokenAddition, useTokenChanges } from "./token-changes.js";
import {
	ADD_BESIDE_CHIP,
	CHIP_ROW,
	CHIP_ROW_INSET,
	type ChipDrag,
	PendingChip,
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
	/** Shown after the label, such as the language of a term from another one. */
	hint?: string;
	/** What it's indented under, shown after the label while the list is filtered. */
	parent?: string;
	/** Shown with the label when nothing else tells the value from another. */
	slug?: string;
}

/** Values the menu lists under a heading, and can show on their own. */
export interface TokenGroup {
	id: string;
	label: string;
}

/** Where a new value goes: a group, by `TokenGroup.id`, when there are any. */
interface TokenPlace {
	id: string;
	/**
	 * What its row does with this query, or null for no row. `options` are the values there are, and
	 * `adding` the names already on their way here.
	 */
	plan: (
		query: string,
		options: readonly TokenOption[],
		adding: readonly string[],
	) => TokenCreatePlan | null;
}

/** Creates a value from its name, while the menu stays open. */
export interface TokenCreate extends TokenPlace {
	/**
	 * Chooses the new value if `wanted` still says so once it exists: Undo can take it back on its
	 * way. Resolves when it's among `tokens`, and rejects with what to tell the person.
	 */
	create: (name: string, wanted: (id: string) => boolean) => Promise<void> | void;
}

/** Creates a value in a form, which the menu closes for. */
export interface TokenForm extends TokenPlace {
	/** Resolves with the new value's id, which is chosen then. */
	openForm: (name: string) => Promise<string>;
}

export interface TokenCreatePlan {
	/** What the row says when that's more than `Create “x”`, with the first of `names`. */
	label?: string;
	/** The names to create, each on its own. */
	names: string[];
	/** Options the query names as well, which are only chosen. */
	ids?: string[];
}

export interface TokenSearch {
	/** Given by an owner that searches as it changes. Otherwise the control keeps it. */
	query?: string;
	onQueryChange?: (query: string) => void;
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
	/** The first one takes a new value while the menu shows every group. */
	create?: readonly (TokenCreate | TokenForm)[];
	/** Replaces local filtering when options come from a server search. */
	search?: TokenSearch;
	/**
	 * Reads the options a name can be among, so Enter pressed before `options` has them still adds
	 * the right one. It's added even once the control is gone, so this has to reject when `onChange`
	 * is about something else by then.
	 */
	find?: (name: string) => Promise<readonly TokenOption[]>;
	sortable?: boolean;
	/** Shown while nothing is chosen, with a note that says why. The first value chosen joins them. */
	automatic?: readonly { id: string; label: string; note: string }[];
	/** An avatar before the label, in chips and rows. */
	renderLead?: (option: TokenOption) => React.ReactNode;
	variant?: TokenVariant;
	readOnly?: boolean;
	/** Somewhere to go from the menu, which closes. */
	link?: { label: string; onClick: () => void };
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
	groups,
	automatic = NO_VALUES,
	renderLead,
	variant = "tag",
}: TokenFieldProps) {
	if (tokens.length === 0 && automatic.length === 0) {
		return emptyLabel ? (
			<span className="text-[13px] leading-6 text-kumo-placeholder">{emptyLabel}</span>
		) : null;
	}
	const details = tellApart(tokens, groups);
	return (
		<div
			role="group"
			aria-label={label}
			className={cn("flex min-w-0 flex-wrap items-center", CHIP_ROW[variant])}
		>
			{automatic.map(({ note, ...option }) => (
				<PlainChip
					key={option.id}
					option={option}
					note={note}
					lead={renderLead?.(option)}
					variant={variant}
				/>
			))}
			{tokens.map((option) => (
				<PlainChip
					key={option.id}
					option={option}
					note={details.get(option.id)}
					lead={renderLead?.(option)}
					variant={variant}
				/>
			))}
		</div>
	);
}

/** How many matches a list shows before it asks for a narrower query. */
const MAX_ROWS = 100;
const NOTHING: string[] = [];
const NO_VALUES: NonNullable<TokenFieldProps["automatic"]> = [];
const PASTED_LINES = /\s*[\r\n]+\s*/g;
/** The id of the row, and of its group, that creates what was typed. No value or group has it. */
const CREATE = ":create";
/** How tall the menu's list is before it has any rows to measure: five of them. */
const LOADING_HEIGHT = 168;
/** The space between [+] and the menu, and the least there is around the menu, in px. */
const MENU_GAP = 6;
const VIEWPORT_MARGIN = 5;

function inGroup(options: readonly TokenOption[], id: string | null): readonly TokenOption[] {
	return id === null ? options : options.filter(({ group }) => group === id);
}

/** Whether a value can be in both of these groups. Null is any group. */
function groupsMeet(one: string | null, other: string | null): boolean {
	return one === null || other === null || one === other;
}

/** What a row looks like in the list. Rows that share one need their slugs. */
function rowName({ group, parent, label }: TokenOption): string {
	return JSON.stringify([group, parent, label]);
}

/** What to call chips with the same label apart by: their groups, or their slugs within one. */
function tellApart(
	tokens: readonly TokenOption[],
	groups: readonly TokenGroup[] = [],
): ReadonlyMap<string, string> {
	const details = new Map<string, string>();
	for (const token of tokens) {
		const twins = tokens.filter((other) => other !== token && other.label === token.label);
		if (twins.length === 0) continue;
		const group = twins.every((other) => other.group !== token.group)
			? groups.find(({ id }) => id === token.group)?.label
			: undefined;
		const detail = group ?? token.slug;
		if (detail) details.set(token.id, detail);
	}
	return details;
}

/** The first of `options` a list has room for, shared out so that every group shows. */
function firstRows(options: readonly TokenOption[]): readonly TokenOption[] {
	if (options.length <= MAX_ROWS) return options;
	const sizes = new Map<string | undefined, number>();
	for (const { group } of options) sizes.set(group, (sizes.get(group) ?? 0) + 1);
	const room = new Map<string | undefined, number>();
	let free = MAX_ROWS;
	let waiting = sizes.size;
	for (const [group, size] of [...sizes].toSorted((a, b) => a[1] - b[1])) {
		const share = Math.min(size, Math.floor(free / waiting--));
		room.set(group, share);
		free -= share;
	}
	return options.filter(({ group }) => {
		const left = room.get(group) ?? 0;
		room.set(group, left - 1);
		return left > 0;
	});
}

type Direction = "ltr" | "rtl";

interface RowGroup {
	id: string;
	label: string | null;
	/** Row ids: an option's own, or `CREATE`. */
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
			// An on-screen keyboard can cover [+]. The menu then ends where the keyboard starts.
			const view = window.visualViewport;
			const visible = view ? view.offsetTop + view.height : window.innerHeight;
			const y = Math.min(now.top + block, visible - VIEWPORT_MARGIN + MENU_GAP);
			return new DOMRect(x, y, width, height);
		},
		dir,
	};
}

/** What a key press asks of the control's own history, on keyboards without a Latin Z too. */
function historyKey(event: React.KeyboardEvent): "undo" | "redo" | null {
	if (event.altKey || !(event.metaKey || event.ctrlKey)) return null;
	const pressed = (letter: string) =>
		event.key.toLowerCase() === letter ||
		(event.code === `Key${letter.toUpperCase()}` && event.key.charCodeAt(0) > 0x7f);
	if (pressed("z")) return event.shiftKey ? "redo" : "undo";
	return event.ctrlKey && !event.shiftKey && pressed("y") ? "redo" : null;
}

/** What the create row does. */
interface Creation {
	place: TokenCreate | TokenForm;
	plan: TokenCreatePlan;
}

interface AddFailure extends PendingToken {
	title: string;
	detail: string;
	/** Its name is back in the search. */
	returned: boolean;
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
	find,
	sortable = false,
	automatic = NO_VALUES,
	renderLead,
	variant = "tag",
	link,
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
	/** The only group the menu shows, or null for all of them. */
	const [shownGroup, setShownGroup] = React.useState<string | null>(null);
	const [failures, setFailures] = React.useState<readonly AddFailure[]>([]);
	/** Shows no rows for a moment nobody sees, which is what makes Base UI let go of its highlight. */
	const [resetting, setResetting] = React.useState(false);
	/** The row to highlight once the rows are back, if any. */
	const startRef = React.useRef<"first" | "create" | null>(null);
	React.useLayoutEffect(() => {
		if (resetting) {
			setResetting(false);
			return;
		}
		if (startRef.current) {
			highlight(startRef.current);
			enterRef.current = "add";
		}
		// The first match is only where Enter starts, so another one can take its place.
		if (startRef.current === "first") chosenRowRef.current = undefined;
		startRef.current = null;
	}, [resetting]);
	const [message, setMessage] = React.useState("");
	/** The chip that holds the control's Tab stop, or null for [+]. */
	const [focusedId, setFocusedId] = React.useState<string | null>(null);
	const [drag, setDrag] = React.useState<ChipDrag | null>(null);
	const highlightedRef = React.useRef<string | undefined>(undefined);
	/** The row the arrow keys or the pointer chose. Typing gives the highlight back to the first match. */
	const chosenRowRef = React.useRef<string | undefined>(undefined);
	/** What Enter does: adds the match, toggles the row that the arrow keys are on, or closes after a click. */
	const enterRef = React.useRef<"add" | "toggle" | "close">("add");
	/** Presses an arrow key, since nothing else moves Base UI's highlight. */
	const highlight = (row: "first" | "create") => {
		// The create row is the last one.
		const key = row === "create" && creation ? "ArrowUp" : "ArrowDown";
		inputRef.current?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
	};
	const resetRows = () => {
		chosenRowRef.current = undefined;
		if (enterRef.current === "toggle") enterRef.current = "add";
		setResetting(true);
	};
	/**
	 * Base UI highlights a position, so rows that arrive or leave would put another value under
	 * Enter. This moves the highlight back to the chosen row, or takes it away with the row.
	 */
	const keepChosenRow = () => {
		const chosen = chosenRowRef.current;
		if (chosen === undefined || !openRef.current) return;
		const menu = inputRef.current?.closest("[data-emdash-token-menu]");
		const rows = menu?.querySelectorAll<HTMLElement>("[data-token-row]") ?? [];
		const row = [...rows].find((element) => element.dataset.tokenRow === chosen);
		if (!row) {
			resetRows();
			// What it would have created is among the matches by now, unless the search is out.
			if (chosen === CREATE && settled) startRef.current = "first";
			return;
		}
		const enter = enterRef.current;
		// Safari's pointer has to move for Base UI to follow it.
		row.dispatchEvent(new MouseEvent("mousemove", { movementX: 1, bubbles: true }));
		enterRef.current = enter;
		if (enter === "toggle") row.scrollIntoView({ block: "nearest" });
	};
	const focusReturnedRef = React.useRef(false);
	const openRef = React.useRef(open);
	openRef.current = open;
	// A name that can't be added once the control is gone says so in a toast, as with a closed menu.
	React.useLayoutEffect(
		() => () => {
			openRef.current = false;
		},
		[],
	);
	const formRef = React.useRef<(() => Promise<void>) | null>(null);
	React.useEffect(() => {
		const showForm = formRef.current;
		if (mounted || !showForm) return;
		formRef.current = null;
		// The closed menu gives the focus back to [+] first, so it doesn't take it from the form.
		queueMicrotask(() => void showForm());
	}, [mounted]);

	const list = (names: readonly string[]) =>
		new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(names);
	/** Stops saying that these couldn't be added, now that they're asked for again or here. */
	const forgetFailures = (again: readonly Pick<PendingToken, "name" | "group">[]) =>
		setFailures((shown) => {
			const left = shown.filter(
				(failure) =>
					!again.some(
						({ name, group }) =>
							termExactMatches({ label: failure.name }, name) && groupsMeet(failure.group, group),
					),
			);
			return left.length === shown.length ? shown : left;
		});
	const { ids, pending, change, add, undo, redo } = useTokenChanges({
		tokens,
		automatic: automatic.map(({ id }) => id),
		onChange,
		lookUp: async ({ name, group }, wanted) => {
			const found = (await find?.(name)) ?? options;
			return wanted() ? additionFor(name, inGroup(found, group), group) : {};
		},
		onChanged: ({ added, removed }) => {
			const names = list(added.length > 0 ? added.map((token) => token.label) : removed);
			setMessage(added.length > 0 ? t`Added ${names}` : t`Removed ${names}`);
			forgetFailures(added.map((token) => ({ name: token.label, group: token.group ?? null })));
		},
		onChangedElsewhere: () => setMessage(""),
		onMoved: (id, order) => {
			const name = tokens.find((token) => token.id === id)?.label ?? "";
			const position = order.indexOf(id) + 1;
			const total = order.length;
			setMessage(t`Moved ${name} to position ${position} of ${total}`);
		},
		onAdding: (entries) => {
			const names = list(entries.map(({ name }) => name));
			setMessage(t`Adding ${names}`);
			forgetFailures(entries);
		},
		onAddFailed: ({ key, name, place, group }, error) => {
			let detail = error instanceof Error ? error.message : "";
			if (isConnectionError(error)) detail = t`Check your connection.`;
			const where = groups?.find(({ id }) => id === group)?.label;
			const title = where ? t`Couldn’t add “${name}” to ${where}` : t`Couldn’t add “${name}”`;
			const input = openRef.current ? inputRef.current : null;
			if (!input) {
				toasts.add({ title, description: detail || undefined, variant: "error" });
				return;
			}
			const returned = input.value === "";
			if (returned && !place) {
				// The list shows why, with the first match highlighted as it is after typing.
				setShownGroup(group);
				input.focus();
				document.execCommand("insertText", false, name);
				setMessage(title);
				return;
			}
			measureList();
			setFailures((shown) => [...shown, { key, name, place, group, title, detail, returned }]);
			if (!returned) return;
			if (place && placeIn(shownGroup)?.id !== place.id) setShownGroup(place.id);
			setQuery(name);
			resetRows();
			startRef.current = "create";
		},
	});

	const query = search?.query ?? localQuery;
	const setQuery = search?.onQueryChange ?? setLocalQuery;
	const needle = query.trim();

	const answered = search?.status === "idle";
	const matches = React.useMemo(() => {
		const shown = inGroup(options, shownGroup);
		if (!needle) return shown;
		const ranked = rankTermMatches(shown, needle);
		// Until a server search answers, what's already here answers for it. Its answer can also
		// match on something the label doesn't show.
		return answered ? [...ranked, ...shown.filter((option) => !ranked.includes(option))] : ranked;
	}, [answered, needle, options, shownGroup]);
	const optionById = React.useMemo(
		() => new Map(firstRows(matches).map((option) => [option.id, option])),
		[matches],
	);
	const sharedNames = React.useMemo(() => {
		const seen = new Set<string>();
		const shared = new Set<string>();
		for (const option of options) {
			const name = rowName(option);
			(seen.has(name) ? shared : seen).add(name);
		}
		return shared;
	}, [options]);
	const searching = search?.status === "loading";
	const waiting = loading || searching;
	const settled = !waiting && search?.status !== "error";
	/** The query is on its way already, to the group shown if there's only one. */
	const isBeingAdded = pending.some(
		({ name, group }) => termExactMatches({ label: name }, needle) && groupsMeet(group, shownGroup),
	);
	const placeIn = (group: string | null) =>
		group === null ? create?.[0] : create?.find(({ id }) => id === group);
	const creationOf = (
		name: string,
		known: readonly TokenOption[],
		group: string | null,
	): Creation | null => {
		const place = placeIn(group);
		if (!place) return null;
		const adding = pending.filter((entry) => entry.place?.id === place.id);
		const plan = place.plan(
			name,
			known,
			adding.map((entry) => entry.name),
		);
		return plan && { place, plan };
	};
	const creation =
		needle && settled && !isBeingAdded ? creationOf(needle, options, shownGroup) : null;
	const creates = creation !== null;
	const createLabel = creation
		? (creation.plan.label ?? t`Create “${creation.plan.names[0]!}”`)
		: undefined;
	const rowGroups = React.useMemo(() => {
		if (resetting) return [];
		const byGroup = new Map<string, RowGroup>();
		const headings = groups && groups.length > 1 && shownGroup === null ? groups : [];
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
		if (creates) shown.push({ id: CREATE, label: null, items: [CREATE] });
		return shown;
	}, [creates, groups, needle, optionById, resetting, shownGroup]);
	const optionGroups = rowGroups.filter((group) => group.id !== CREATE);
	const createGroup = rowGroups.find((group) => group.id === CREATE);
	const hasHeadings = optionGroups.some((group) => group.label !== null);
	const saysEmpty = rowGroups.length === 0 && (waiting || settled);
	/** Something shows on the card under the search. */
	const cardOpen = optionGroups.length > 0 || saysEmpty;

	/** The list's last height, which the loading state keeps so the menu doesn't collapse and regrow. */
	const listRef = React.useRef<HTMLDivElement>(null);
	const [listHeight, setListHeight] = React.useState(LOADING_HEIGHT);
	React.useLayoutEffect(() => {
		if (listRef.current) listRef.current.scrollTop = 0;
	}, [query, shownGroup]);
	/** Called just before the rows change, while the menu still shows the old ones. */
	const measureList = () => {
		if (listRef.current?.offsetHeight) setListHeight(listRef.current.offsetHeight);
	};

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

	const showGroup = (group: string | null) => {
		if (group === shownGroup) return;
		measureList();
		setShownGroup(group);
		resetRows();
		startRef.current = needle && enterRef.current !== "close" ? "first" : null;
	};
	/** Shows the group before or after this one. Returns whether the key asks for that. */
	const stepGroup = (event: React.KeyboardEvent): boolean => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (!groups || !step) return false;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
		event.preventDefault();
		const order = [null, ...groups.map(({ id }) => id)];
		const next = order[order.indexOf(shownGroup) + (anchor?.dir === "rtl" ? -step : step)];
		if (next === undefined) return true;
		showGroup(next);
		// On the filter itself, the choice that takes the focus says so.
		if (event.target === inputRef.current) {
			const name = groups.find(({ id }) => id === next)?.label;
			setMessage(name === undefined ? t`Showing all` : t`Showing ${name}`);
		}
		return true;
	};
	const onFilterKeyDown = (event: React.KeyboardEvent) => {
		if (stepGroup(event) || event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			inputRef.current?.focus();
			// With something typed, the first match is highlighted already.
			if (highlightedRef.current === undefined) highlight("first");
		} else if (event.key.length === 1 && event.key !== " ") {
			// The search has the focus by the time the character is put in.
			inputRef.current?.focus();
			// After a click, it starts a new search.
			if (enterRef.current === "close") inputRef.current?.select();
		}
	};

	/** Starts a new search, with nothing highlighted that another Enter would pick. */
	const clearSearch = () => {
		measureList();
		setQuery("");
		resetRows();
	};

	/** Closes the menu, then opens the form for a new value and chooses what it creates. */
	const openForm = (place: TokenForm, name: string) => {
		formRef.current = async () => add({ ids: [await place.openForm(name)] });
		setOpen(false);
	};
	const runCreate = ({ place, plan }: Creation) => {
		if ("openForm" in place) {
			openForm(place, plan.names[0] ?? needle);
			return;
		}
		clearSearch();
		add({ ids: plan.ids, names: plan.names, place });
	};

	const sayAlreadyAdded = (name: string) => setMessage(t`${name} is already added`);

	/** What a name typed before the options were read adds, now that `found` are the ones there are. */
	const additionFor = useStableCallback(
		(name: string, found: readonly TokenOption[], group: string | null): TokenAddition => {
			const alike = found.filter((option) => termMatches(option, name));
			const [match, ...others] = alike.filter((option) => termExactMatches(option, name));
			if (match && others.length === 0) {
				if (ids.includes(match.id)) sayAlreadyAdded(match.label);
				return { ids: [match.id] };
			}
			const row = alike.length === 0 ? creationOf(name, found, group) : null;
			if (row && !("openForm" in row.place)) {
				return { ids: row.plan.ids, names: row.plan.names, place: row.place };
			}
			if (row && openRef.current && inputRef.current?.value === "") {
				runCreate(row);
				return {};
			}
			throw new Error(
				alike.length > 0 || row ? t`Search for it again to choose what to add.` : t`No matches`,
			);
		},
	);

	/** Whether the last press was on the create row, whose place another row has taken by now. */
	const pressedCreateRef = React.useRef(false);
	const pick = (next: string[], details: { event: Event; cancel: () => void }) => {
		const { event } = details;
		const pointed = byPointer(event);
		if (pressedCreateRef.current && event instanceof MouseEvent && event.detail > 1) {
			details.cancel();
			return;
		}
		if (pointed) enterRef.current = "close";
		const created = next.includes(CREATE) ? creation : null;
		pressedCreateRef.current = created !== null && pointed;
		if (created) {
			details.cancel();
			runCreate(created);
			return;
		}
		const removed = optionById.get(ids.find((id) => !next.includes(id)) ?? "");
		if (removed && event instanceof KeyboardEvent && enterRef.current === "add") {
			// Typing asks for a value. Only a click or a row the arrow keys chose takes one back.
			details.cancel();
			if (termExactMatches(removed, needle)) clearSearch();
			else inputRef.current?.select();
			sayAlreadyAdded(removed.label);
			return;
		}
		if (needle && !pointed) {
			details.cancel();
			clearSearch();
		}
		// After a click the matches stay, so the next one lands on what it aims at.
		change(next);
	};

	const changeOpen = (next: boolean, details: { event: Event }) => {
		setAnimated(byPointer(details.event));
		if (next && rowRef.current && triggerRef.current) {
			setAnchor(menuAnchor(rowRef.current, triggerRef.current, CHIP_ROW_INSET[variant]));
			setQuery("");
			setShownGroup(null);
			setFailures([]);
			setMounted(true);
			enterRef.current = "add";
			chosenRowRef.current = undefined;
			onOpen?.();
		}
		focusReturnedRef.current = !next;
		setOpen(next);
	};

	const changeQuery = (next: string, details: { reason: string; cancel: () => void }) => {
		// The end of a composition reports its text even if nothing was typed since.
		if (details.reason === "input-change" && next !== query) {
			enterRef.current = "add";
			chosenRowRef.current = undefined;
			setFailures((shown) =>
				shown.some(({ returned }) => returned) ? shown.filter(({ returned }) => !returned) : shown,
			);
		} else if (enterRef.current === "close" && openRef.current) {
			details.cancel();
			// Typing again starts a new search.
			if (document.activeElement === inputRef.current) inputRef.current?.select();
			return;
		}
		measureList();
		setQuery(next);
	};

	/** For a row the pointer leaves: Enter still picks it, if what was typed hasn't had an answer. */
	const keepHighlight = (event: { preventBaseUIHandler: () => void }) => {
		if (needle && enterRef.current !== "close") event.preventBaseUIHandler();
	};

	const onInputKeyDown = (
		event: React.KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler: () => void },
	) => {
		if (event.keyCode === 229) return;
		// `query` gets a composed word once it's done, and until then the key is the input method's.
		// On Android, where keyboards compose every word, `query` has it as it's typed.
		if (event.nativeEvent.isComposing && event.currentTarget.value !== query) {
			event.preventBaseUIHandler();
			return;
		}
		// With nothing typed, the arrow keys have no caret to move.
		if (query === "" && stepGroup(event)) return;
		if (event.key === "Enter" && event.repeat) {
			// Held down, the key would take back what it just picked.
			event.preventDefault();
			event.preventBaseUIHandler();
		} else if (event.key === "Enter" && enterRef.current === "close") {
			// A phone calls the key Done, and after a click it is.
			event.preventDefault();
			event.preventBaseUIHandler();
			changeOpen(false, { event: event.nativeEvent });
		} else if (event.key === "Enter" && highlightedRef.current === undefined) {
			// With nothing highlighted, Base UI would close the menu.
			event.preventDefault();
			event.preventBaseUIHandler();
			if (isBeingAdded) clearSearch();
			else if (needle && waiting && find) {
				clearSearch();
				add({ names: [needle], group: shownGroup });
			}
		} else if (event.key === "Backspace" && query === "" && !event.repeat && pending.length === 0) {
			const last = ids.at(-1);
			if (last !== undefined) change(ids.filter((id) => id !== last));
		}
	};

	const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
		ignoreHeldEnter(event);
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
		if (!open) {
			// On a closed menu, Space presses the button.
			if (event.key === " ") return;
			flushSync(() => changeOpen(true, { event: event.nativeEvent }));
		}
		// The search has the focus by the time the character is put in. Base UI gives it a frame later,
		// and the Enter of someone who types fast would close the menu.
		inputRef.current?.focus({ preventScroll: true });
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
		const step = historyKey(event);
		if (step) {
			// The browser's undo is the page's: it would take back typing in another field.
			if (event.target instanceof HTMLInputElement && event.target.value !== "") return;
			event.preventDefault();
			event.stopPropagation();
			if (!drag) (step === "undo" ? undo : redo)();
			return;
		}
		if (!row || drag || event.altKey || event.ctrlKey || event.metaKey) return;
		// React also sends the keys pressed in the menu's portal here.
		if (!(event.target instanceof HTMLElement) || !row.contains(event.target)) return;
		if ((event.key === "Delete" || event.key === "Backspace") && focusedId !== null) {
			event.preventDefault();
			// Held down, the key would go on to the neighbour that takes the focus.
			if (!event.repeat && ids.includes(focusedId)) removeToken(focusedId);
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
	const chipDetails = tellApart(tokens, groups);
	const nameOf = ({ id, label: name }: TokenOption) => {
		const detail = chipDetails.get(id);
		return detail ? t`${name} (${detail})` : name;
	};
	const empty = tokens.length === 0 && automatic.length === 0 && pending.length === 0;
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
			{automatic.map(({ note, ...option }, index) => (
				<PlainChip
					key={option.id}
					option={option}
					note={note}
					lead={leadOf(option)}
					variant={variant}
					beforeAdd={tokens.length === 0 && pending.length === 0 && index === automatic.length - 1}
					tabStop={focusedId === option.id}
				/>
			))}
			{sortable ? (
				<SortableChips
					tokens={tokens}
					variant={variant}
					leadOf={leadOf}
					nameOf={nameOf}
					focusedId={focusedId}
					rowRef={rowRef}
					onDragChange={setDrag}
					announce={setMessage}
					onRemove={removeToken}
					onChange={change}
					beforeAdd={pending.length === 0}
				/>
			) : (
				tokens.map((option, index) => (
					<RemovableChip
						key={option.id}
						option={option}
						name={nameOf(option)}
						lead={leadOf(option)}
						variant={variant}
						beforeAdd={pending.length === 0 && index === tokens.length - 1}
						tabStop={focusedId === option.id}
						onRemove={removeToken}
					/>
				))
			)}
			{pending.map(({ key, name }, index) => (
				<PendingChip
					key={`pending:${key}`}
					label={name}
					variant={variant}
					beforeAdd={index === pending.length - 1}
				/>
			))}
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
					if (reason === "none") {
						// The rows take their new places once Base UI is done with this.
						if (id !== chosenRowRef.current) queueMicrotask(keepChosenRow);
						return;
					}
					chosenRowRef.current = id;
					if (reason === "keyboard") enterRef.current = "toggle";
					else if (enterRef.current === "toggle") enterRef.current = "add";
				}}
				open={open}
				onOpenChange={changeOpen}
				onOpenChangeComplete={(isOpen) => {
					if (!isOpen) setMounted(false);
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
									dir="auto"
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
						sideOffset={MENU_GAP}
						collisionPadding={VIEWPORT_MARGIN}
						className="z-[100]"
					>
						<ComboboxPrimitive.Popup
							ref={keepMenuHeight}
							aria-label={label}
							data-emdash-token-menu=""
							className={cn(LAYER_MENU, "w-80", animated && LAYER_MENU_MOTION)}
						>
							{groups && (
								<GroupFilter
									label={t`Filter ${label}`}
									groups={groups}
									shown={shownGroup}
									onShow={showGroup}
									onKeyDown={onFilterKeyDown}
								/>
							)}
							<div className={cn(LAYER_MENU_SEARCH, !cardOpen && LAYER_MENU_SEARCH_ALONE)}>
								<Combobox.Input
									ref={inputRef}
									aria-label={addLabel}
									placeholder={create?.length ? t`Search or create…` : t`Search…`}
									enterKeyHint="done"
									className={cn(LAYER_MENU_INPUT, "mt-0 first:mb-0")}
									onKeyDown={onInputKeyDown}
									onPaste={onPaste}
								/>
								{waiting && (
									<span className="pointer-events-none absolute end-3 top-0 flex h-10 items-center">
										<Loader size={14} aria-hidden="true" />
									</span>
								)}
							</div>
							{!cardOpen && (
								<div className={cn(LAYER_MENU_BODY, LAYER_MENU_BODY_SPARE)}>
									<p className={LAYER_MENU_WORDS}>{settled && t`No matches`}</p>
								</div>
							)}
							<ComboboxPrimitive.Empty className={cn(LAYER_MENU_BODY, "shrink-0 empty:hidden")}>
								{saysEmpty && (
									<p
										className={LAYER_MENU_WORDS}
										style={waiting ? { minHeight: listHeight } : undefined}
									>
										<bdi>
											{waiting
												? t`Loading…`
												: isBeingAdded
													? t`Adding…`
													: needle
														? t`No matches`
														: create?.length
															? t`Type a name to create one`
															: t`Nothing to choose from yet`}
										</bdi>
									</p>
								)}
							</ComboboxPrimitive.Empty>
							<ComboboxPrimitive.List
								aria-label={label}
								className={cn(
									"flex min-h-0 flex-col outline-none data-empty:hidden",
									cardOpen && "grow",
								)}
							>
								{optionGroups.length > 0 && (
									<div className={LAYER_MENU_BODY}>
										<div
											ref={listRef}
											// Browsers make a scrolling box a Tab stop, which would keep Tab from what follows it.
											tabIndex={-1}
											className={cn(LAYER_MENU_LIST, hasHeadings && "scroll-pt-8 pt-0")}
										>
											{optionGroups.map((group) => (
												<ComboboxPrimitive.Group key={group.id} items={group.items}>
													{group.label !== null && (
														<Combobox.GroupLabel className="sticky top-0 z-10 mx-0 flex h-8 items-end bg-kumo-base px-2 py-0 pb-1 text-xs leading-4 font-medium">
															<bdi className="truncate">{group.label}</bdi>
														</Combobox.GroupLabel>
													)}
													<Combobox.Collection>
														{(id: string) => {
															const option = optionById.get(id);
															if (!option) return null;
															const hint = option.hint ?? (needle ? option.parent : undefined);
															const slug = sharedNames.has(rowName(option))
																? option.slug
																: undefined;
															return (
																<Combobox.Item
																	key={id}
																	value={id}
																	data-token-row={id}
																	className={LAYER_MENU_ITEM}
																	onPointerLeave={keepHighlight}
																>
																	<LayerMenuValue
																		label={option.label}
																		hint={hint}
																		slug={slug}
																		depth={needle ? 0 : option.depth}
																		lead={leadOf(option)}
																	/>
																</Combobox.Item>
															);
														}}
													</Combobox.Collection>
												</ComboboxPrimitive.Group>
											))}
										</div>
									</div>
								)}
								{createGroup && creation && (
									<ComboboxPrimitive.Group items={createGroup.items} className="shrink-0">
										<ComboboxPrimitive.Item
											value={CREATE}
											data-token-row={CREATE}
											title={createLabel}
											className={cn(LAYER_MENU_ACTION, "cursor-pointer select-none")}
											onPointerLeave={keepHighlight}
										>
											<span className="line-clamp-2 min-w-0 wrap-anywhere">
												<bdi>{createLabel}</bdi>
											</span>
											<Plus className={LAYER_MENU_ACTION_ICON} aria-hidden="true" />
										</ComboboxPrimitive.Item>
									</ComboboxPrimitive.Group>
								)}
							</ComboboxPrimitive.List>
							{failures.length > 0 && (
								<LayerMenuNote role="alert" tone="error">
									<span
										tabIndex={-1}
										className="flex max-h-24 min-w-0 flex-1 flex-col gap-1 overflow-y-auto"
									>
										{failures.map(({ key, title, detail }) => (
											<span key={key}>
												<bdi>{title}</bdi>
												{detail && (
													<span className="block text-kumo-subtle">
														<bdi>{detail}</bdi>
													</span>
												)}
											</span>
										))}
									</span>
								</LayerMenuNote>
							)}
							{search?.status === "error" && (
								<LayerMenuNote role="alert" tone="error">
									<span className="flex-1">{t`Couldn’t search`}</span>
									<Button size="xs" variant="secondary" onClick={search.onRetry}>
										{t`Retry`}
									</Button>
								</LayerMenuNote>
							)}
							{truncated && (
								<LayerMenuNote>
									{needle ? t`Keep typing to narrow the list` : t`Type to find more`}
								</LayerMenuNote>
							)}
							{link && (
								<Button
									variant="ghost"
									className={cn(LAYER_MENU_ACTION, "hover:bg-kumo-fill/50")}
									onClick={() => {
										link.onClick();
										setOpen(false);
									}}
								>
									<span className="truncate">{link.label}</span>
									<CaretRight
										// The menu can read the other way from the page around it.
										className={cn(LAYER_MENU_ACTION_ICON, "[&:dir(rtl)]:-scale-x-100")}
										aria-hidden="true"
									/>
								</Button>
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

/** Shows every group or one of them. The arrow keys move along it and show what they reach. */
function GroupFilter({
	label,
	groups,
	shown,
	onShow,
	onKeyDown,
}: {
	label: string;
	groups: readonly TokenGroup[];
	shown: string | null;
	onShow: (group: string | null) => void;
	onKeyDown: (event: React.KeyboardEvent) => void;
}) {
	const { t } = useLingui();
	const rowRef = React.useRef<HTMLDivElement>(null);
	React.useLayoutEffect(() => {
		const row = rowRef.current;
		const current = row?.querySelector<HTMLElement>('[aria-checked="true"]');
		if (row?.contains(document.activeElement)) current?.focus();
		current?.scrollIntoView({ block: "nearest", inline: "center" });
	}, [shown]);
	return (
		<div
			ref={rowRef}
			role="radiogroup"
			aria-label={label}
			className="emdash-menu-groups flex shrink-0 gap-0.5 overflow-x-auto overscroll-contain px-1.25 pt-0.5 pb-1.5"
			onKeyDown={onKeyDown}
		>
			{[{ id: null, label: t`All` }, ...groups].map((group) => {
				const checked = group.id === shown;
				return (
					<Button
						key={group.id ?? ""}
						role="radio"
						aria-checked={checked}
						tabIndex={checked ? 0 : -1}
						variant="ghost"
						size="xs"
						className={cn(
							"h-6 max-w-40 shrink-0 rounded-md px-2 text-xs font-medium pointer-coarse:h-9",
							checked
								? "bg-kumo-fill text-kumo-default hover:bg-kumo-fill forced-colors:underline"
								: "text-kumo-subtle hover:bg-kumo-fill/50 hover:text-kumo-default",
						)}
						// The search keeps the focus, and with it a phone's keyboard.
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => onShow(group.id)}
					>
						<bdi title={group.label} className="truncate">
							{group.label}
						</bdi>
					</Button>
				);
			})}
		</div>
	);
}
