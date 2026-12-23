import {
	Badge,
	Button,
	Checkbox,
	DatePicker,
	DropdownMenu,
	Loader,
	Popover,
	Select,
	Tabs,
} from "@cloudflare/kumo";
import type { DateRange } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	Plus,
	Pencil,
	Trash,
	ArrowCounterClockwise,
	ArrowSquareOut,
	ArrowsDownUp,
	Calendar,
	Copy,
	CaretUp,
	CaretDown,
	CaretUpDown,
	CircleDashed,
	Tag,
	Upload,
	X,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import * as React from "react";

import type {
	AdminManifest,
	ContentAuthor,
	ContentDateField,
	ContentItem,
	TrashedContentItem,
} from "../lib/api.js";
import { getDraftStatus } from "../lib/api.js";
import {
	ContentListColumnBoundary,
	resolveContentListColumns,
	type ResolvedContentListColumn,
} from "../lib/content-list-columns.js";
import { toDatetimeLocalInputValue } from "../lib/datetime-local.js";
import { useConfirmedRequest } from "../lib/dialog-form.js";
import { getEntryTitle } from "../lib/entryTitle.js";
import { useDebouncedValue } from "../lib/hooks.js";
import { inlineLabel } from "../lib/inline-label.js";
import { usePluginAdmins } from "../lib/plugin-context.js";
import { contentUrl } from "../lib/url.js";
import { rangeSelectionCellProps, useRangeSelection } from "../lib/use-range-selection.js";
import { cn, formatDate, parseTimestamp } from "../lib/utils.js";
import { getLocaleDir } from "../locales/config.js";
import { useDateLocale } from "../locales/date-locale.js";
import { CaretNext, CaretPrev } from "./ArrowIcons.js";
import { BulkTagDialog, type BulkTagTaxonomy, type SelectedBulkTagPost } from "./BulkTagDialog.js";
import {
	BylineFilter,
	EMPTY_BYLINE_FILTER,
	isBylineFilterActive,
	type BylineFilterState,
} from "./BylineFilter.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { bylineAvatarSlots, ContentBylineNames, ContentBylines } from "./ContentBylines.js";
import {
	ContentStatusBadge,
	ContentStatusLabel,
	isContentStatusState,
} from "./ContentStatusBadge.js";
import {
	DataTable,
	DataTableBulkBar,
	DataTableMessage,
	RowActionsMenu,
	RowMeta,
	rowTitleClassName,
	tertiaryColumn,
} from "./DataTable.js";
import { ListPaginationFooter, type ListPagination } from "./ListPaginationFooter.js";
import { LocaleSwitcher } from "./LocaleSwitcher";
import { RouterLinkButton } from "./RouterLinkButton.js";
import { declaredLabelTranslator } from "./Sidebar.js";
import { TableToolbar, TableToolbarSearch } from "./TableToolbar.js";

/**
 * Sortable content list columns. The named values map to the server's system
 * order fields; a collection's configured titleField/dateField slug is also
 * accepted, which the server validates against the collection.
 */
export type ContentListSortField = "title" | "status" | "locale" | ContentDateField | (string & {});
export interface ContentListSort {
	field: ContentListSortField;
	direction: "asc" | "desc";
}

export interface ContentListColumn {
	slug: string;
	label: string;
	kind: string;
	options?: Array<{ value: string; label: string }>;
}

/** Status filter values. `"all"` clears the status filter. */
export type ContentStatusFilter = "all" | "published" | "draft" | "scheduled" | "archived";

/**
 * Date-range filter state. `from`/`to` are raw `YYYY-MM-DD` values from the
 * date inputs (empty string = unset); the parent converts them to UTC day
 * boundaries before calling the API.
 */
export interface ContentDateFilter {
	field: ContentDateField;
	from: string;
	to: string;
}

/** An empty (inactive) date filter, defaulting to the created-at column. */
export const EMPTY_DATE_FILTER: ContentDateFilter = { field: "createdAt", from: "", to: "" };

type RowRequest = (id: string) => Promise<unknown> | void;
type RowToggle = (id: string, checked: boolean, event: Event) => void;

export interface ContentListProps {
	collection: string;
	collectionLabel: string;
	items: ContentItem[];
	/** Validated custom-field columns from the collection manifest. */
	listColumns?: ContentListColumn[];
	trashedItems?: TrashedContentItem[];
	isLoading?: boolean;
	isTrashedLoading?: boolean;
	/** Return the request's promise to keep the confirmation open until it lands. */
	onDelete?: RowRequest;
	onDuplicate?: (id: string) => void;
	/** Whether to offer Duplicate on an entry's row. Offered on every row when omitted. */
	canDuplicate?: (item: ContentItem) => boolean;
	onRestore?: RowRequest;
	/** Return the request's promise to keep the confirmation open until it lands. */
	onPermanentDelete?: RowRequest;
	onLoadMore?: () => void;
	onLoadMoreTrashed?: () => void;
	hasMore?: boolean;
	hasMoreTrashed?: boolean;
	trashedCount?: number;
	/** i18n config — present when multiple locales are configured */
	i18n?: { defaultLocale: string; locales: string[]; prefixDefaultLocale?: boolean };
	/** Astro's `base` without its trailing slash, for links into the public site */
	basePath?: string;
	/** Currently active locale filter */
	activeLocale?: string;
	/** Callback when locale filter changes */
	onLocaleChange?: (locale: string) => void;
	/** URL pattern for published content links (e.g. `/blog/{slug}`) */
	urlPattern?: string;
	/** Collection field slug powering the Title column (falls back to the title chain). */
	titleField?: string;
	/** Collection field slug (datetime) powering the Date column (falls back to updated date). */
	dateField?: string;
	/** Site timezone used to display datetime fields. */
	timezone?: string;
	/**
	 * Controlled sort state. When `onSortChange` is also provided, the column
	 * headers become sort controls that invoke it. Uncontrolled sort keeps
	 * the backward-compatible "static headers, server-default ordering"
	 * behavior for callers that haven't opted in yet.
	 */
	sort?: ContentListSort;
	onSortChange?: (sort: ContentListSort) => void;
	/**
	 * Total rows matching the current filters (ignoring pagination). When
	 * set, the pagination denominator reflects this stable count instead of
	 * growing as more API pages are fetched.
	 */
	total?: number;
	/**
	 * When provided, search is performed server-side: the (debounced) query is
	 * reported here so the caller can refetch, and `items`/`total` are assumed
	 * to already reflect the filter. Without it, the list falls back to
	 * filtering the loaded page client-side (legacy behavior).
	 */
	onSearchChange?: (q: string) => void;
	/**
	 * Filter controls. The whole bar is opt-in: it only renders when
	 * `onStatusFilterChange` is provided, keeping the component
	 * backward-compatible for callers that haven't wired filters yet. Each
	 * control renders independently based on the presence of its callback.
	 */
	statusFilter?: ContentStatusFilter;
	onStatusFilterChange?: (status: ContentStatusFilter) => void;
	/** Authors who have content in this collection; the filter is disabled until non-empty. */
	authors?: ContentAuthor[];
	/** Selected author id; empty string means "all authors". */
	authorFilter?: string;
	onAuthorFilterChange?: (authorId: string) => void;
	/** Controlled date-range filter state. */
	dateFilter?: ContentDateFilter;
	onDateFilterChange?: (filter: ContentDateFilter) => void;
	/** Controlled byline filter state. */
	bylineFilter?: BylineFilterState;
	onBylineFilterChange?: (filter: BylineFilterState) => void;
	/**
	 * Bulk actions. Each is opt-in: the selection checkboxes only appear when at
	 * least one bulk handler is provided, and each toolbar button renders only
	 * when its handler is present. Handlers receive the selected entry ids and
	 * resolve with the ids that failed (empty array on full success); those
	 * rows stay selected so a partial failure can be retried.
	 */
	onBulkPublish?: BulkActionHandler;
	onBulkUnpublish?: BulkActionHandler;
	onBulkDelete?: BulkActionHandler;
	/**
	 * Trash bulk actions. The Trash tab's selection checkboxes appear when either is provided.
	 * Like the other bulk handlers, they resolve with the ids that failed.
	 */
	onBulkRestore?: BulkActionHandler;
	onBulkPermanentDelete?: BulkActionHandler;
	/**
	 * Permanently deletes everything in the trash for the active locale, reporting progress as it
	 * goes. Offers "Empty trash" while the trash has entries.
	 */
	onEmptyTrash?: (onProgress: (progress: EmptyTrashProgress) => void) => Promise<unknown>;
	/** Taxonomies editors can bulk-assign terms from; empty disables the action. */
	bulkTagTaxonomies?: BulkTagTaxonomy[];
	/** Current role used only for contributed-column visibility, not authorization. */
	userRole?: number;
	/** Manifest state used to omit disabled or stale trusted-plugin contributions. */
	pluginStates?: AdminManifest["plugins"];
	/**
	 * Server-side numbered pages for the All tab. `items` is then exactly the
	 * current page, search is expected to be server-side (`onSearchChange`), and
	 * `total`, `hasMore`, and `onLoadMore` are ignored. Selections persist across
	 * pages and clear when the search, filters, locale, or collection change.
	 */
	pagination?: ListPagination;
	/**
	 * Server-side numbered pages for the Trash tab. `trashedItems` is then
	 * exactly the current page; `hasMoreTrashed` and `onLoadMoreTrashed` are
	 * ignored.
	 */
	trashPagination?: ListPagination;
}

type BulkActionHandler = (ids: string[]) => Promise<string[]>;

export interface EmptyTrashProgress {
	deleted: number;
	remaining: number;
}

function runBulkHandler(
	fn: BulkActionHandler,
	ids: string[],
	setSelected: (ids: Set<string>) => void,
	setBusy: (busy: boolean) => void,
) {
	setBusy(true);
	void (async () => {
		try {
			// Clear only after the batch settles, keeping the failed ids
			// selected — a partial failure stays retryable instead of the
			// selection vanishing while requests are still in flight.
			const failedIds = await fn(ids);
			setSelected(new Set(failedIds));
		} catch {
			// Unexpected (non-per-item) error: keep the selection for a retry.
			// The parent's mutation surfaces the error toast.
		} finally {
			setBusy(false);
		}
	})();
}

type ViewTab = "all" | "trash";

const PAGE_SIZE = 20;

/** Page sizes offered with `pagination`; the first is the default. */
export const CONTENT_LIST_PAGE_SIZES = [20, 50, 100];

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** UTC surrogate for the site's calendar date, unaffected by browser-local DST gaps. */
function parseListDatetime(value: unknown, timezone: string): Date | null {
	const wallClock = toDatetimeLocalInputValue(value, timezone);
	if (!wallClock) return null;
	const parsed = new Date(`${wallClock.slice(0, 10)}T00:00:00Z`);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseDateOnly(value: string): Date | undefined {
	if (!DATE_ONLY_RE.test(value)) return undefined;
	const [year, month, day] = value.split("-").map(Number);
	if (year === undefined || month === undefined || day === undefined) return undefined;
	const date = new Date(year, month - 1, day);
	return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
		? date
		: undefined;
}

function formatDateOnly(date: Date | undefined): string {
	if (!date) return "";
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/**
 * Content list view with table display and trash tab
 */
export function ContentList({
	collection,
	collectionLabel,
	items,
	listColumns = [],
	trashedItems = [],
	isLoading,
	isTrashedLoading,
	onDelete,
	onDuplicate,
	canDuplicate,
	onRestore,
	onPermanentDelete,
	onLoadMore,
	onLoadMoreTrashed,
	hasMore,
	hasMoreTrashed,
	trashedCount = 0,
	i18n,
	basePath,
	activeLocale,
	onLocaleChange,
	urlPattern,
	titleField,
	dateField,
	timezone = "UTC",
	sort,
	onSortChange,
	total,
	onSearchChange,
	statusFilter = "all",
	onStatusFilterChange,
	authors,
	authorFilter = "",
	onAuthorFilterChange,
	dateFilter = EMPTY_DATE_FILTER,
	onDateFilterChange,
	bylineFilter = EMPTY_BYLINE_FILTER,
	onBylineFilterChange,
	onBulkPublish,
	onBulkUnpublish,
	onBulkDelete,
	onBulkRestore,
	onBulkPermanentDelete,
	onEmptyTrash,
	bulkTagTaxonomies = [],
	userRole = 0,
	pluginStates,
	pagination,
	trashPagination,
}: ContentListProps) {
	const { t, i18n: lingui } = useLingui();
	const pluginAdmins = usePluginAdmins();
	const [activeTab, setActiveTab] = React.useState<ViewTab>("all");
	const [searchQuery, setSearchQuery] = React.useState("");
	const [page, setPage] = React.useState(0);
	const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set());
	const [bulkTagSelection, setBulkTagSelection] = React.useState<SelectedBulkTagPost[] | null>(
		null,
	);
	const [bulkTagOpen, setBulkTagOpen] = React.useState(false);
	const bulkTagEnabled = bulkTagTaxonomies.length > 0;
	const soleBulkTagTaxonomy = bulkTagTaxonomies.length === 1 ? bulkTagTaxonomies[0] : undefined;

	// Bulk selection is opt-in: the checkbox column + toolbar only render when
	// the parent wired at least one bulk handler.
	const bulkEnabled = !!(onBulkPublish || onBulkUnpublish || onBulkDelete || bulkTagEnabled);

	// Server-side search mode: the caller refetches based on the (debounced)
	// query, so `items`/`total` already reflect the filter and we must not
	// re-filter client-side (that would re-introduce the "only matches the
	// loaded page" bug for non-title columns).
	const serverSearch = !!onSearchChange;
	const debouncedSearch = useDebouncedValue(searchQuery, 300);
	React.useEffect(() => {
		if (onSearchChange) onSearchChange(debouncedSearch.trim());
	}, [debouncedSearch, onSearchChange]);

	// Reset page when search changes
	const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		setSearchQuery(e.target.value);
		setPage(0);
	};

	const filteredItems = React.useMemo(() => {
		if (serverSearch || !searchQuery) return items;
		const query = searchQuery.toLowerCase();
		return items.filter((item) => getEntryTitle(item, titleField).toLowerCase().includes(query));
	}, [items, searchQuery, serverSearch, titleField]);

	// The query the current `items` reflect: server-side filtering lags behind
	// typing by the debounce, so the empty-state message must use the debounced
	// term; client-side filtering is immediate, so it uses the live query.
	const activeSearch = serverSearch ? debouncedSearch.trim() : searchQuery;

	// When the server reports a total, it's the source of truth for the
	// denominator. In server-search mode that total already reflects the query,
	// so we use it even while searching; in client mode an active query falls
	// back to the filtered client count.
	const effectiveTotal =
		typeof total === "number" && (serverSearch || !searchQuery) ? total : filteredItems.length;
	const totalPages = Math.max(1, Math.ceil(effectiveTotal / PAGE_SIZE));

	// Clamp the current page in case filters collapse the count (user was on
	// page 5 of 10, then typed a query narrowing to 1 page). Without clamping
	// we'd render an empty table until the next refetch.
	const clampedPage = Math.min(page, totalPages - 1);
	const paged = !!pagination;
	const paginatedItems = paged
		? filteredItems
		: filteredItems.slice(clampedPage * PAGE_SIZE, (clampedPage + 1) * PAGE_SIZE);
	const bylineSlots = bylineAvatarSlots(paginatedItems);

	// Auto-fetch the next API page when the user is on a client page whose
	// items haven't been loaded yet. Skip during client-side search because
	// filtering can collapse `filteredItems` below the loaded count and
	// trigger a spurious fetch.
	//
	// Safety: relies on `onLoadMore` being deduped against concurrent calls.
	// The router wires this to TanStack Query's `fetchNextPage`, which is
	// idempotent while a fetch is in flight.
	React.useEffect(() => {
		// In client-search mode we skip auto-fetch while a query is active
		// (filtering can collapse the list). In server-search mode the loaded
		// items already are the matches, so paging forward should keep fetching.
		if (paged || !hasMore || !onLoadMore || (!serverSearch && searchQuery)) return;
		const loadedPages = Math.ceil(filteredItems.length / PAGE_SIZE);
		if (clampedPage >= loadedPages - 1) {
			onLoadMore();
		}
	}, [clampedPage, filteredItems.length, hasMore, onLoadMore, paged, searchQuery, serverSearch]);

	// Drop selections for rows that left the current result set (filter/locale
	// change, deletion) so a bulk action never targets a now-hidden id.
	React.useEffect(() => {
		if (paged) return;
		setSelectedIds((prev) => {
			if (prev.size === 0) return prev;
			const present = new Set(items.map((i) => i.id));
			let changed = false;
			const next = new Set<string>();
			for (const id of prev) {
				if (present.has(id)) next.add(id);
				else changed = true;
			}
			return changed ? next : prev;
		});
	}, [items, paged]);

	// With server pages `items` holds one page, so selections on other pages
	// can't be checked against it. Clear them when the result set changes.
	const selectionScope = JSON.stringify([
		collection,
		activeLocale ?? null,
		activeSearch,
		statusFilter,
		authorFilter,
		dateFilter.from || dateFilter.to ? dateFilter : null,
		isBylineFilterActive(bylineFilter) ? bylineFilter : null,
	]);
	const selectedRowsRef = React.useRef(new Map<string, ContentItem>());
	React.useEffect(() => {
		if (!paged) return;
		setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
		selectedRowsRef.current.clear();
	}, [paged, selectionScope]);

	const clearSelection = React.useCallback(() => setSelectedIds(new Set()), []);
	const rememberRows = (rows: readonly ContentItem[]) => {
		if (!paged) return;
		for (const row of rows) selectedRowsRef.current.set(row.id, row);
	};
	const pageIds = paginatedItems.map((i) => i.id);
	const toggleOne = useRangeSelection({
		ids: pageIds,
		selected: selectedIds,
		onChange: (next, changed) => {
			rememberRows(paginatedItems.filter((item) => changed.includes(item.id)));
			setSelectedIds(next);
		},
	});
	const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
	const togglePage = () => {
		rememberRows(paginatedItems);
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (allPageSelected) for (const id of pageIds) next.delete(id);
			else for (const id of pageIds) next.add(id);
			return next;
		});
	};
	const deleteRow = onDelete
		? (id: string) =>
				Promise.resolve(onDelete(id)).then(() =>
					setSelectedIds((prev) => {
						if (!prev.has(id)) return prev;
						const next = new Set(prev);
						next.delete(id);
						return next;
					}),
				)
		: undefined;
	const selectedCount = selectedIds.size;
	const extensionColumns = React.useMemo(
		() => resolveContentListColumns(pluginAdmins, collection, userRole, pluginStates),
		[collection, pluginAdmins, pluginStates, userRole],
	);
	const [bulkBusy, setBulkBusy] = React.useState(false);
	const [bulkTrashOpen, setBulkTrashOpen] = React.useState(false);
	const [bulkPublishOpen, setBulkPublishOpen] = React.useState(false);
	const [bulkUnpublishOpen, setBulkUnpublishOpen] = React.useState(false);
	const selectionHasSchedule = [...selectedIds].some(
		(id) =>
			!!(items.find((item) => item.id === id) ?? selectedRowsRef.current.get(id))?.scheduledAt,
	);
	const runBulk = (fn?: BulkActionHandler) => {
		if (!fn || selectedCount === 0 || bulkBusy) return;
		runBulkHandler(fn, [...selectedIds], setSelectedIds, setBulkBusy);
	};

	const trashBulkEnabled = !!(onBulkRestore || onBulkPermanentDelete);
	const [trashSelectedIds, setTrashSelectedIds] = React.useState<Set<string>>(() => new Set());
	const [trashBulkBusy, setTrashBulkBusy] = React.useState(false);
	const [bulkPermanentDeleteOpen, setBulkPermanentDeleteOpen] = React.useState(false);
	// The dialog lives in the bulk bar, which unmounts once nothing is
	// selected; closing it here stops it reopening with the next selection.
	if (bulkPermanentDeleteOpen && trashSelectedIds.size === 0) setBulkPermanentDeleteOpen(false);
	const trashEmpty = trashedCount === 0;
	React.useEffect(() => {
		setTrashSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
	}, [collection, activeLocale, trashEmpty]);
	const trashPageIds = trashedItems.map((item) => item.id);
	const allTrashPageSelected =
		trashPageIds.length > 0 && trashPageIds.every((id) => trashSelectedIds.has(id));
	const toggleTrashRow = useRangeSelection({
		ids: trashPageIds,
		selected: trashSelectedIds,
		onChange: setTrashSelectedIds,
	});
	const toggleTrashPage = () => {
		setTrashSelectedIds((prev) => {
			const next = new Set(prev);
			for (const id of trashPageIds) {
				if (allTrashPageSelected) next.delete(id);
				else next.add(id);
			}
			return next;
		});
	};
	const dropTrashSelection = (id: string) =>
		setTrashSelectedIds((prev) => {
			if (!prev.has(id)) return prev;
			const next = new Set(prev);
			next.delete(id);
			return next;
		});
	const restoreRow = onRestore
		? (id: string) =>
				void Promise.resolve(onRestore(id)).then(
					() => dropTrashSelection(id),
					() => {},
				)
		: undefined;
	const permanentDeleteRow = onPermanentDelete
		? (id: string) => Promise.resolve(onPermanentDelete(id)).then(() => dropTrashSelection(id))
		: undefined;
	const runTrashBulk = (fn?: BulkActionHandler) => {
		if (!fn || trashSelectedIds.size === 0 || trashBulkBusy) return;
		runBulkHandler(fn, [...trashSelectedIds], setTrashSelectedIds, setTrashBulkBusy);
	};

	const [emptyTrashOpen, setEmptyTrashOpen] = React.useState(false);
	const [emptyTrashProgress, setEmptyTrashProgress] = React.useState<EmptyTrashProgress | null>(
		null,
	);
	const [emptyTrashError, setEmptyTrashError] = React.useState<unknown>(null);
	const emptyTrash = async () => {
		if (!onEmptyTrash) return;
		setEmptyTrashError(null);
		setEmptyTrashProgress({ deleted: 0, remaining: trashedCount });
		try {
			await onEmptyTrash(setEmptyTrashProgress);
			setEmptyTrashOpen(false);
		} catch (error) {
			setEmptyTrashError(error);
		} finally {
			setEmptyTrashProgress(null);
			setTrashSelectedIds(new Set());
		}
	};
	const emptyTrashDeleted = emptyTrashProgress?.deleted ?? 0;
	const emptyTrashTotal = emptyTrashProgress
		? emptyTrashProgress.deleted + emptyTrashProgress.remaining
		: trashedCount;
	const emptyTrashProgressLabel = t`Deleting ${emptyTrashDeleted} of ${emptyTrashTotal}…`;
	const emptyTrashLocale = i18n && activeLocale ? activeLocale.toUpperCase() : undefined;
	const colSpan =
		(i18n ? 6 : 5) + listColumns.length + extensionColumns.length + (bulkEnabled ? 1 : 0);
	const trashColSpan = (i18n ? 4 : 3) + (trashBulkEnabled ? 1 : 0);
	const titleSortField = titleField ?? "title";
	const dateSortField = dateField ?? "updatedAt";
	const sortFields: SortFieldOption[] = [
		{ field: titleSortField, label: t`Title` },
		{ field: "status", label: t`Status` },
		...(i18n ? [{ field: "locale", label: t`Locale` }] : []),
		{ field: dateSortField, label: t`Date` },
	];
	const tabPagination = activeTab === "all" ? pagination : trashPagination;
	const showPaginationFooter = !!tabPagination && tabPagination.totalCount > 0;

	return (
		<div
			className={
				showPaginationFooter
					? "flex min-h-full flex-col gap-4 [&_tbody_*]:scroll-mb-48"
					: "space-y-4"
			}
		>
			{/* Header */}
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
				<div className="flex min-w-0 items-center gap-4">
					<h1 className="text-2xl font-semibold leading-tight">{collectionLabel}</h1>
					{i18n && activeLocale && onLocaleChange && (
						<LocaleSwitcher
							locales={i18n.locales}
							defaultLocale={i18n.defaultLocale}
							value={activeLocale}
							onChange={onLocaleChange}
							size="sm"
						/>
					)}
				</div>
				<RouterLinkButton
					to="/content/$collection/new"
					params={{ collection }}
					search={{ locale: activeLocale }}
					icon={<Plus />}
				>
					{t`Add New`}
				</RouterLinkButton>
			</div>

			<div className="flex">
				<Tabs
					variant="underline"
					className="min-w-0 flex-1"
					value={activeTab}
					onValueChange={(v) => {
						if (v === "all" || v === "trash") setActiveTab(v);
					}}
					tabs={[
						{ value: "all", label: t`All` },
						{
							value: "trash",
							label: (
								<span className="flex items-center gap-2">
									<Trash className="h-4 w-4" aria-hidden="true" />
									{t`Trash`}
									{trashedCount > 0 && <Badge variant="secondary">{trashedCount}</Badge>}
								</span>
							),
						},
					]}
				/>
				{activeTab === "trash" && onEmptyTrash && (trashedCount > 0 || emptyTrashOpen) && (
					<div className="flex items-start border-b border-kumo-hairline ps-4">
						<ConfirmDialog
							open={emptyTrashOpen}
							onClose={() => setEmptyTrashOpen(false)}
							trigger={
								<Button
									size="sm"
									variant="secondary-destructive"
									icon={<Trash />}
									disabled={trashBulkBusy || trashPagination?.isPending}
									onClick={() => {
										setEmptyTrashError(null);
										setEmptyTrashOpen(true);
									}}
								>
									{t`Empty trash`}
								</Button>
							}
							title={t`Empty trash?`}
							description={
								<>
									{emptyTrashLocale
										? plural(trashedCount, {
												one: `Permanently delete the # ${emptyTrashLocale} item in the trash? This cannot be undone.`,
												other: `Permanently delete all # ${emptyTrashLocale} items in the trash? This cannot be undone.`,
											})
										: plural(trashedCount, {
												one: "Permanently delete the # item in the trash? This cannot be undone.",
												other:
													"Permanently delete all # items in the trash? This cannot be undone.",
											})}
									<span role="status" className="sr-only">
										{emptyTrashProgress ? emptyTrashProgressLabel : ""}
									</span>
								</>
							}
							confirmLabel={t`Empty trash`}
							pendingLabel={emptyTrashProgressLabel}
							isPending={!!emptyTrashProgress}
							error={emptyTrashError}
							onConfirm={() => void emptyTrash()}
						/>
					</div>
				)}
			</div>

			{/* Content based on active tab */}
			{activeTab === "all" ? (
				<>
					{(serverSearch || items.length > 0 || onStatusFilterChange) && (
						<TableToolbar>
							{(serverSearch || items.length > 0) && (
								<TableToolbarSearch
									placeholder={t`Search ${inlineLabel(collectionLabel, lingui.locale)}...`}
									aria-label={t`Search ${inlineLabel(collectionLabel, lingui.locale)}`}
									value={searchQuery}
									onChange={handleSearchChange}
								/>
							)}
							{onStatusFilterChange && (
								<FilterBar
									statusFilter={statusFilter}
									onStatusFilterChange={onStatusFilterChange}
									authors={authors}
									authorFilter={authorFilter}
									onAuthorFilterChange={onAuthorFilterChange}
									dateFilter={dateFilter}
									onDateFilterChange={onDateFilterChange}
									bylineFilter={bylineFilter}
									onBylineFilterChange={onBylineFilterChange}
									locale={activeLocale ?? undefined}
								/>
							)}
						</TableToolbar>
					)}

					{/* Bulk action toolbar — appears once one or more rows are selected */}
					{bulkEnabled && selectedCount > 0 && (
						<DataTableBulkBar
							selectedCount={selectedCount}
							busy={bulkBusy}
							onClear={clearSelection}
						>
							{onBulkPublish && (
								<ConfirmDialog
									open={bulkPublishOpen}
									onClose={() => setBulkPublishOpen(false)}
									trigger={
										<Button
											size="sm"
											variant="secondary"
											disabled={bulkBusy}
											onClick={() => setBulkPublishOpen(true)}
											icon={<Upload />}
										>
											{t`Publish`}
										</Button>
									}
									variant="primary"
									undoable={!selectionHasSchedule}
									title={plural(selectedCount, {
										one: "Publish # item?",
										other: "Publish # items?",
									})}
									description={
										selectionHasSchedule
											? plural(selectedCount, {
													one: "This removes its schedule and publishes it immediately.",
													other: "This removes their schedules and publishes them immediately.",
												})
											: plural(selectedCount, {
													one: "Visitors will see it immediately.",
													other: "Visitors will see them immediately.",
												})
									}
									confirmLabel={t`Publish`}
									pendingLabel={t`Publish`}
									isPending={false}
									error={null}
									onConfirm={() => {
										setBulkPublishOpen(false);
										runBulk(onBulkPublish);
									}}
								/>
							)}
							{onBulkUnpublish && (
								<ConfirmDialog
									open={bulkUnpublishOpen}
									onClose={() => setBulkUnpublishOpen(false)}
									trigger={
										<Button
											size="sm"
											variant="secondary"
											disabled={bulkBusy}
											onClick={() => setBulkUnpublishOpen(true)}
											icon={<CircleDashed aria-hidden="true" />}
										>
											{t`Set to draft`}
										</Button>
									}
									undoable={!selectionHasSchedule}
									title={plural(selectedCount, {
										one: "Set # item to draft?",
										other: "Set # items to draft?",
									})}
									description={
										selectionHasSchedule
											? plural(selectedCount, {
													one: "This removes its schedule. Visitors won't see it until you publish it again.",
													other:
														"This removes their schedules. Visitors won't see them until you publish them again.",
												})
											: plural(selectedCount, {
													one: "Visitors won't see it until you publish it again.",
													other: "Visitors won't see them until you publish them again.",
												})
									}
									confirmLabel={t`Set to draft`}
									pendingLabel={t`Set to draft`}
									isPending={false}
									error={null}
									onConfirm={() => {
										setBulkUnpublishOpen(false);
										runBulk(onBulkUnpublish);
									}}
								/>
							)}
							{bulkTagEnabled && (
								<Button
									size="sm"
									variant="secondary"
									disabled={bulkBusy || selectedCount > 50}
									icon={<Tag aria-hidden="true" />}
									onClick={() => {
										setBulkTagSelection(
											Array.from(selectedIds, (id) => {
												const item =
													items.find((candidate) => candidate.id === id) ??
													selectedRowsRef.current.get(id);
												return {
													collection,
													id,
													title: item ? getEntryTitle(item, titleField) : id,
													locale: item?.locale,
												};
											}),
										);
										setBulkTagOpen(true);
									}}
								>
									{soleBulkTagTaxonomy
										? t`Add ${inlineLabel(soleBulkTagTaxonomy.labelSingular || soleBulkTagTaxonomy.label, lingui.locale)}`
										: t`Add term`}
								</Button>
							)}
							{bulkTagEnabled && selectedCount > 50 && (
								<span role="status" className="text-sm text-kumo-danger">
									{t`Select up to 50 posts at a time.`}
								</span>
							)}
							{onBulkDelete && (
								<ConfirmDialog
									open={bulkTrashOpen}
									onClose={() => setBulkTrashOpen(false)}
									trigger={
										<Button
											size="sm"
											variant="destructive"
											icon={<Trash />}
											disabled={bulkBusy}
											onClick={() => setBulkTrashOpen(true)}
										>
											{t`Move to trash`}
										</Button>
									}
									undoable
									title={t`Move to Trash?`}
									description={plural(selectedCount, {
										one: "Move # item to trash? You can restore it later.",
										other: "Move # items to trash? You can restore them later.",
									})}
									confirmLabel={t`Move to Trash`}
									pendingLabel={t`Move to Trash`}
									isPending={false}
									error={null}
									onConfirm={() => {
										setBulkTrashOpen(false);
										runBulk(onBulkDelete);
									}}
								/>
							)}
						</DataTableBulkBar>
					)}
					<BulkTagDialog
						taxonomies={bulkTagTaxonomies}
						open={bulkTagOpen}
						selected={bulkTagSelection ?? undefined}
						activeLocale={activeLocale}
						defaultLocale={i18n?.defaultLocale}
						onClose={() => setBulkTagOpen(false)}
						onClosed={() => setBulkTagSelection(null)}
						onApplied={(results) => {
							setSelectedIds(
								new Set(
									results.flatMap((result) =>
										(result.status === "failed" || result.status === "unmatched") &&
										"id" in result.input
											? [result.input.id]
											: [],
									),
								),
							);
						}}
					/>

					{/* Table */}
					<DataTable aria-busy={pagination?.isPending || undefined}>
						<thead>
							<tr>
								{bulkEnabled && (
									<th scope="col" className="w-10" inert={pagination?.isPending || undefined}>
										<Checkbox
											checked={allPageSelected}
											onCheckedChange={togglePage}
											aria-label={t`Select all on this page`}
										/>
									</th>
								)}
								{/* The Title/Date columns sort by the collection's configured
								    titleField/dateField when set */}
								<SortableTh
									field={titleSortField}
									sort={sort}
									onSortChange={onSortChange}
									label={t`Title`}
								/>
								{listColumns.map((column) => (
									<th key={column.slug} scope="col" {...tertiaryColumn}>
										{column.label}
									</th>
								))}
								<th scope="col" {...tertiaryColumn}>
									{t`Bylines`}
								</th>
								<SortableTh
									field="status"
									sort={sort}
									onSortChange={onSortChange}
									label={t`Status`}
									{...tertiaryColumn}
								/>
								{i18n && (
									<SortableTh
										field="locale"
										sort={sort}
										onSortChange={onSortChange}
										label={t`Locale`}
										{...tertiaryColumn}
									/>
								)}
								<SortableTh
									field={dateSortField}
									sort={sort}
									onSortChange={onSortChange}
									label={t`Date`}
									{...tertiaryColumn}
								/>
								{extensionColumns.map((column) => (
									<ExtensionColumnHeader
										key={`${column.pluginId}:${column.extension.id}`}
										column={column}
										collection={collection}
										locale={activeLocale}
										{...tertiaryColumn}
									/>
								))}
								<th scope="col" className="w-0" aria-label={t`Actions`}>
									{onSortChange && (
										// The negative margin keeps the header row as tall as a line of header text.
										<div className="-my-0.75 @2xl:hidden">
											<SortMenu
												fields={sortFields}
												sort={sort}
												onSortChange={onSortChange}
												defaultField={dateSortField}
											/>
										</div>
									)}
								</th>
							</tr>
						</thead>
						<tbody inert={pagination?.isPending || undefined}>
							{items.length === 0 && (isLoading || pagination?.isPending) ? (
								<DataTableMessage colSpan={colSpan}>
									<span className="inline-flex items-center gap-2">
										<Loader size="sm" />
										{t`Loading...`}
									</span>
								</DataTableMessage>
							) : items.length === 0 ? (
								<DataTableMessage colSpan={colSpan}>
									{activeSearch ? (
										t`No results for "${activeSearch}"`
									) : (
										<>
											{t`No ${inlineLabel(collectionLabel, lingui.locale)} yet.`}{" "}
											<Link
												to="/content/$collection/new"
												params={{ collection }}
												search={{ locale: activeLocale }}
												className="text-kumo-link underline"
											>
												{t`Create your first one`}
											</Link>
										</>
									)}
								</DataTableMessage>
							) : paginatedItems.length === 0 ? (
								<DataTableMessage colSpan={colSpan}>
									{t`No results for "${activeSearch}"`}
								</DataTableMessage>
							) : (
								paginatedItems.map((item) => (
									<ContentListItem
										key={item.id}
										item={item}
										visibleItems={paginatedItems}
										bylineSlots={bylineSlots}
										collection={collection}
										onDelete={deleteRow}
										onDuplicate={!canDuplicate || canDuplicate(item) ? onDuplicate : undefined}
										showLocale={!!i18n}
										i18n={i18n}
										basePath={basePath}
										urlPattern={urlPattern}
										titleField={titleField}
										dateField={dateField}
										timezone={timezone}
										listColumns={listColumns}
										selectable={bulkEnabled}
										selected={selectedIds.has(item.id)}
										onToggleSelect={toggleOne}
										extensionColumns={extensionColumns}
									/>
								))
							)}
						</tbody>
					</DataTable>

					{/* Pagination */}
					{!pagination && totalPages > 1 && (
						<div className="flex items-center justify-between">
							<span className="text-sm text-kumo-subtle">
								{renderItemCount({
									searchQuery: activeSearch,
									filteredCount: filteredItems.length,
									total,
									hasMore,
									serverSearch,
								})}
							</span>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									shape="square"
									disabled={clampedPage === 0}
									onClick={() => setPage(clampedPage - 1)}
									aria-label={t`Previous page`}
								>
									<CaretPrev className="h-4 w-4" aria-hidden="true" />
								</Button>
								<span className="text-sm">
									{clampedPage + 1} / {totalPages}
								</span>
								<Button
									variant="outline"
									shape="square"
									disabled={clampedPage >= totalPages - 1}
									onClick={() => setPage(clampedPage + 1)}
									aria-label={t`Next page`}
								>
									<CaretNext className="h-4 w-4" aria-hidden="true" />
								</Button>
							</div>
						</div>
					)}

					{/* Load more */}
					{!pagination && hasMore && (
						<div className="flex justify-center">
							<Button variant="outline" onClick={onLoadMore} disabled={isLoading}>
								{isLoading ? t`Loading...` : t`Load More`}
							</Button>
						</div>
					)}

					{pagination && pagination.totalCount > 0 && (
						<ListPaginationFooter
							key="all"
							pagination={pagination}
							pageSizes={CONTENT_LIST_PAGE_SIZES}
							label={t`${collectionLabel} pagination`}
						/>
					)}
				</>
			) : (
				<>
					{trashBulkEnabled && trashSelectedIds.size > 0 && (
						<DataTableBulkBar
							selectedCount={trashSelectedIds.size}
							busy={trashBulkBusy}
							onClear={() => setTrashSelectedIds(new Set())}
						>
							{onBulkRestore && (
								<Button
									size="sm"
									variant="secondary"
									icon={<ArrowCounterClockwise aria-hidden="true" />}
									disabled={trashBulkBusy}
									onClick={() => runTrashBulk(onBulkRestore)}
								>
									{t`Restore`}
								</Button>
							)}
							{onBulkPermanentDelete && (
								<ConfirmDialog
									open={bulkPermanentDeleteOpen}
									onClose={() => setBulkPermanentDeleteOpen(false)}
									trigger={
										<Button
											size="sm"
											variant="destructive"
											icon={<Trash />}
											disabled={trashBulkBusy}
											onClick={() => setBulkPermanentDeleteOpen(true)}
										>
											{t`Delete permanently`}
										</Button>
									}
									title={t`Delete Permanently?`}
									description={plural(trashSelectedIds.size, {
										one: "Permanently delete # item? This cannot be undone.",
										other: "Permanently delete # items? This cannot be undone.",
									})}
									confirmLabel={t`Delete Permanently`}
									pendingLabel={t`Delete Permanently`}
									isPending={false}
									error={null}
									onConfirm={() => {
										setBulkPermanentDeleteOpen(false);
										runTrashBulk(onBulkPermanentDelete);
									}}
								/>
							)}
						</DataTableBulkBar>
					)}

					{/* Trash Table */}
					<DataTable aria-busy={trashPagination?.isPending || undefined}>
						<thead>
							<tr>
								{trashBulkEnabled && (
									<th scope="col" className="w-10" inert={trashPagination?.isPending || undefined}>
										<Checkbox
											checked={allTrashPageSelected}
											onCheckedChange={toggleTrashPage}
											aria-label={t`Select all on this page`}
										/>
									</th>
								)}
								<th scope="col">{t`Title`}</th>
								{i18n && (
									<th scope="col" {...tertiaryColumn}>
										{t`Locale`}
									</th>
								)}
								<th scope="col" {...tertiaryColumn}>
									{t`Deleted`}
								</th>
								<th scope="col" className="w-0">
									<span className="sr-only">{t`Actions`}</span>
								</th>
							</tr>
						</thead>
						<tbody inert={trashPagination?.isPending || undefined}>
							{trashedItems.length === 0 && (isTrashedLoading || trashPagination?.isPending) ? (
								<DataTableMessage colSpan={trashColSpan}>
									<span className="inline-flex items-center gap-2">
										<Loader size="sm" />
										{t`Loading...`}
									</span>
								</DataTableMessage>
							) : trashedItems.length === 0 ? (
								<DataTableMessage colSpan={trashColSpan}>{t`Trash is empty`}</DataTableMessage>
							) : (
								trashedItems.map((item) => (
									<TrashedListItem
										key={item.id}
										item={item}
										titleField={titleField}
										showLocale={!!i18n}
										onRestore={restoreRow}
										onPermanentDelete={permanentDeleteRow}
										selectable={trashBulkEnabled}
										selected={trashSelectedIds.has(item.id)}
										onToggleSelect={toggleTrashRow}
									/>
								))
							)}
						</tbody>
					</DataTable>

					{/* Load more trashed */}
					{!trashPagination && hasMoreTrashed && (
						<div className="flex justify-center">
							<Button variant="outline" onClick={onLoadMoreTrashed} disabled={isTrashedLoading}>
								{isTrashedLoading ? t`Loading...` : t`Load More`}
							</Button>
						</div>
					)}

					{trashPagination && trashPagination.totalCount > 0 && (
						<ListPaginationFooter
							key="trash"
							pagination={trashPagination}
							pageSizes={CONTENT_LIST_PAGE_SIZES}
							label={t`Trash pagination`}
						/>
					)}
				</>
			)}
		</div>
	);
}

/** The author Select's value for "All authors"; an empty value would show as a placeholder. */
const ALL_AUTHORS = "__all__";

interface FilterBarProps {
	statusFilter: ContentStatusFilter;
	onStatusFilterChange: (status: ContentStatusFilter) => void;
	authors?: ContentAuthor[];
	authorFilter: string;
	onAuthorFilterChange?: (authorId: string) => void;
	dateFilter: ContentDateFilter;
	onDateFilterChange?: (filter: ContentDateFilter) => void;
	bylineFilter: BylineFilterState;
	onBylineFilterChange?: (filter: BylineFilterState) => void;
	/** Locale the list is showing, so the byline picker offers matching rows. */
	locale?: string;
}

/**
 * Filter controls for the content list: status, author, byline, and a date
 * range over a chosen timestamp column. All controls report changes to
 * the parent, which owns the state and refetches. Filtering happens
 * server-side, so it works across the whole collection rather than the loaded
 * page.
 */
function FilterBar({
	statusFilter,
	onStatusFilterChange,
	authors,
	authorFilter,
	onAuthorFilterChange,
	dateFilter,
	onDateFilterChange,
	bylineFilter,
	onBylineFilterChange,
	locale,
}: FilterBarProps) {
	const { t } = useLingui();

	const showAuthorFilter = !!onAuthorFilterChange;
	const showDateFilter = !!onDateFilterChange;

	const statusItems: Record<ContentStatusFilter, string> = {
		all: t`All statuses`,
		published: t`Published`,
		draft: t`Draft`,
		scheduled: t`Scheduled`,
		archived: t`Archived`,
	};
	const renderStatusLabel = (value: ContentStatusFilter) =>
		value === "all" ? statusItems.all : <ContentStatusLabel state={value} />;

	const dateFieldItems: Record<string, string> = {
		createdAt: t`Created`,
		updatedAt: t`Updated`,
		publishedAt: t`Published`,
	};

	const hasActiveFilter =
		statusFilter !== "all" ||
		authorFilter !== "" ||
		!!dateFilter.from ||
		!!dateFilter.to ||
		isBylineFilterActive(bylineFilter);

	const handleClear = () => {
		onStatusFilterChange("all");
		onAuthorFilterChange?.("");
		onDateFilterChange?.(EMPTY_DATE_FILTER);
		// Clearing drops the selection but keeps the inferred-byline
		// preference, which is a display choice rather than an active filter.
		onBylineFilterChange?.({
			...EMPTY_BYLINE_FILTER,
			includeInferred: bylineFilter.includeInferred,
		});
	};

	return (
		<>
			<Select
				size="sm"
				className="emdash-status-filter-trigger min-w-32 ps-3.5"
				aria-label={t`Filter by status`}
				value={statusFilter}
				onValueChange={(v) => onStatusFilterChange((v as ContentStatusFilter) ?? "all")}
				renderValue={(v) =>
					renderStatusLabel(typeof v === "string" && Object.hasOwn(statusItems, v) ? v : "all")
				}
				items={statusItems}
			>
				{Object.entries(statusItems).map(([value]) => (
					<Select.Option key={value} value={value} className="emdash-compact-select-option text-xs">
						{renderStatusLabel(value as ContentStatusFilter)}
					</Select.Option>
				))}
			</Select>

			{showAuthorFilter && (
				<Select
					size="sm"
					className="emdash-author-filter-trigger min-w-32 ps-3.5"
					aria-label={t`Filter by author`}
					disabled={!authors?.length}
					value={authorFilter || ALL_AUTHORS}
					onValueChange={(v) =>
						onAuthorFilterChange?.(typeof v === "string" && v !== ALL_AUTHORS ? v : "")
					}
					items={{
						[ALL_AUTHORS]: t`All authors`,
						...Object.fromEntries(
							(authors ?? []).map((a) => [a.id, a.name || a.email || t`Unnamed user`]),
						),
					}}
				>
					<Select.Option value={ALL_AUTHORS} className="emdash-compact-select-option text-xs">
						{t`All authors`}
					</Select.Option>
					{authors?.map((a) => (
						<Select.Option key={a.id} value={a.id} className="emdash-compact-select-option text-xs">
							{a.name || a.email || t`Unnamed user`}
						</Select.Option>
					))}
				</Select>
			)}

			{onBylineFilterChange && (
				<BylineFilter value={bylineFilter} onChange={onBylineFilterChange} locale={locale} />
			)}

			{showDateFilter && (
				<>
					<Select
						size="sm"
						className="emdash-date-field-filter-trigger min-w-28 ps-3.5"
						aria-label={t`Date field to filter on`}
						value={dateFilter.field}
						onValueChange={(v) =>
							onDateFilterChange?.({ ...dateFilter, field: (v as ContentDateField) ?? "createdAt" })
						}
						items={dateFieldItems}
					>
						{Object.entries(dateFieldItems).map(([value, label]) => (
							<Select.Option
								key={value}
								value={value}
								className="emdash-compact-select-option text-xs"
							>
								{label}
							</Select.Option>
						))}
					</Select>
					<DateRangeFilter value={dateFilter} onChange={onDateFilterChange} />
				</>
			)}

			{hasActiveFilter && (
				<Button variant="ghost" size="sm" onClick={handleClear} icon={<X />}>
					{t`Clear filters`}
				</Button>
			)}
		</>
	);
}

function DateRangeFilter({
	value,
	onChange,
}: {
	value: ContentDateFilter;
	onChange: (filter: ContentDateFilter) => void;
}) {
	const { i18n, t } = useLingui();
	const from = parseDateOnly(value.from);
	const to = parseDateOnly(value.to);
	const formatter = React.useMemo(
		() => new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" }),
		[i18n.locale],
	);
	const rangeLabel = from
		? to
			? formatter.formatRange(from, to)
			: t`From ${formatter.format(from)}`
		: to
			? t`Until ${formatter.format(to)}`
			: t`Date range`;
	const selected: DateRange | undefined = from ? { from, to } : to ? { from: to, to } : undefined;
	const dayPickerLocale = useDateLocale();
	const direction = getLocaleDir(i18n.locale);
	const isUpperBoundOnly = !from && !!to;
	const canUseAsEndDate = !!from && (!to || value.from === value.to);

	const handleChange = (range: DateRange | undefined, triggerDate?: Date) => {
		if (isUpperBoundOnly && triggerDate) {
			onChange({
				...value,
				from: "",
				to: formatDateOnly(triggerDate),
			});
			return;
		}
		onChange({
			...value,
			from: formatDateOnly(range?.from),
			to: formatDateOnly(range?.to),
		});
	};
	const handleUseAsEndDate = () => {
		if (!from || !canUseAsEndDate) return;
		onChange({
			...value,
			from: "",
			to: formatDateOnly(from),
		});
	};

	return (
		<Popover>
			<Popover.Trigger
				render={
					<Button
						variant="secondary"
						size="sm"
						icon={
							<span
								className="emdash-date-range-icon flex size-3 shrink-0 items-center justify-center"
								aria-hidden="true"
							>
								<Calendar className="size-3" />
							</span>
						}
						aria-label={t`Filter by date range: ${rangeLabel}`}
						className="emdash-date-range-trigger px-3.5 font-normal"
					/>
				}
			>
				<span className="emdash-date-range-label">{rangeLabel}</span>
			</Popover.Trigger>
			<Popover.Content align="start" className="w-auto px-3 py-2.5">
				<Popover.Title className="text-sm font-medium">{t`Choose a date range`}</Popover.Title>
				<DatePicker
					mode="range"
					selected={selected}
					defaultMonth={from ?? to}
					onChange={handleChange}
					aria-label={t`Choose a date range`}
					className="mt-1"
					locale={dayPickerLocale}
					dir={direction}
				/>
				<div className="mt-1 flex flex-wrap items-center justify-end gap-2 border-t border-kumo-line pt-2">
					{(from || to) && (
						<Button size="sm" variant="ghost" onClick={() => handleChange(undefined)}>
							{t`Clear`}
						</Button>
					)}
					{canUseAsEndDate && (
						<Button size="sm" variant="ghost" onClick={handleUseAsEndDate}>
							{t`Use as end date`}
						</Button>
					)}
					<Popover.Close render={<Button size="sm" variant="secondary" />}>{t`Done`}</Popover.Close>
				</div>
			</Popover.Content>
		</Popover>
	);
}

interface SortableThProps extends React.ComponentProps<"th"> {
	field: ContentListSortField;
	sort: ContentListSort | undefined;
	onSortChange: ((sort: ContentListSort) => void) | undefined;
	label: string;
}

/**
 * Table header that doubles as a sort control when the parent opted in by
 * passing `onSortChange`. When no callback is provided we fall back to a
 * plain `<th>` so legacy callers (and screen readers) see exactly the same
 * markup as before this change.
 *
 * The button's accessible name is just the column label — the sort state
 * is conveyed via `aria-sort` on the <th>, which screen readers announce
 * automatically. Adding a verbose aria-label would make each header re-read
 * the sort instruction on every focus, which is noisy.
 */
function SortableTh({ field, sort, onSortChange, label, ...props }: SortableThProps) {
	const isActive = sort?.field === field;
	const direction = isActive ? sort?.direction : undefined;

	if (!onSortChange) {
		return (
			<th scope="col" {...props}>
				{label}
			</th>
		);
	}

	const ariaSort: "ascending" | "descending" | "none" = isActive
		? direction === "asc"
			? "ascending"
			: "descending"
		: "none";

	const handleClick = () => {
		// Default to descending for a new column; toggle direction when
		// clicking the already-active one.
		if (isActive) {
			onSortChange({ field, direction: direction === "asc" ? "desc" : "asc" });
		} else {
			onSortChange({ field, direction: "desc" });
		}
	};

	const Icon = isActive ? (direction === "asc" ? CaretUp : CaretDown) : CaretUpDown;

	return (
		<th scope="col" aria-sort={ariaSort} {...props}>
			<button
				type="button"
				onClick={handleClick}
				className={cn(
					"inline-flex items-center gap-1.5 rounded hover:text-kumo-default",
					"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kumo-brand",
				)}
			>
				<span>{label}</span>
				<Icon className={cn("size-3.5", !isActive && "opacity-50")} aria-hidden="true" />
			</button>
		</th>
	);
}

interface SortFieldOption {
	field: ContentListSortField;
	label: string;
}

/** Offers the sort headers' choices while the table is too narrow to show those headers. */
function SortMenu({
	fields,
	sort,
	onSortChange,
	defaultField,
}: {
	fields: SortFieldOption[];
	sort: ContentListSort | undefined;
	onSortChange: (sort: ContentListSort) => void;
	defaultField: ContentListSortField;
}) {
	const { t } = useLingui();
	const label = fields.find((option) => option.field === sort?.field)?.label;
	const triggerLabel =
		!sort || label === undefined
			? t`Sort`
			: sort.direction === "asc"
				? t`Sort by ${label}, ascending`
				: t`Sort by ${label}, descending`;

	return (
		<DropdownMenu>
			<DropdownMenu.Trigger
				render={
					<Button variant="ghost" size="sm" shape="square" aria-label={triggerLabel}>
						<ArrowsDownUp size={16} aria-hidden="true" />
					</Button>
				}
			/>
			<DropdownMenu.Content align="end">
				<DropdownMenu.RadioGroup
					value={sort?.field ?? null}
					onValueChange={(field: ContentListSortField) => {
						if (field !== sort?.field) onSortChange({ field, direction: "desc" });
					}}
				>
					<DropdownMenu.Label className="text-xs text-kumo-subtle">{t`Sort by`}</DropdownMenu.Label>
					{fields.map((option) => (
						<DropdownMenu.RadioItem key={option.field} value={option.field}>
							{option.label}
							<SortMenuIndicator />
						</DropdownMenu.RadioItem>
					))}
				</DropdownMenu.RadioGroup>
				<DropdownMenu.Separator />
				<DropdownMenu.RadioGroup
					value={sort?.direction ?? null}
					onValueChange={(direction: ContentListSort["direction"]) => {
						if (direction !== sort?.direction) {
							onSortChange({ field: sort?.field ?? defaultField, direction });
						}
					}}
				>
					<DropdownMenu.Label className="text-xs text-kumo-subtle">{t`Order`}</DropdownMenu.Label>
					<DropdownMenu.RadioItem value="asc">
						{t`Ascending`}
						<SortMenuIndicator />
					</DropdownMenu.RadioItem>
					<DropdownMenu.RadioItem value="desc">
						{t`Descending`}
						<SortMenuIndicator />
					</DropdownMenu.RadioItem>
				</DropdownMenu.RadioGroup>
			</DropdownMenu.Content>
		</DropdownMenu>
	);
}

function SortMenuIndicator() {
	// m-0 drops Kumo's physical ml-auto, which would leave the check beside the label in
	// right-to-left locales. Staying mounted keeps the open menu's width as the choice moves.
	return (
		<DropdownMenu.RadioItemIndicator
			keepMounted
			className="m-0 ms-auto ps-4 data-unchecked:invisible"
		/>
	);
}

interface ExtensionColumnHeaderProps extends React.ComponentProps<"th"> {
	column: ResolvedContentListColumn;
	collection: string;
	locale?: string;
}

function ExtensionColumnHeader({
	column,
	collection,
	locale,
	...props
}: ExtensionColumnHeaderProps) {
	const { i18n } = useLingui();
	const { pluginId, extension } = column;
	const Header = extension.header;
	const label = declaredLabelTranslator(i18n, (id) => i18n._(id))(extension.label);

	return (
		<th
			scope="col"
			aria-label={label}
			className={extension.align === "end" ? "text-end" : "text-start"}
			{...props}
		>
			<ContentListColumnBoundary
				key={`${collection}:${locale ?? ""}:${pluginId}:${extension.id}`}
				pluginId={pluginId}
				columnId={extension.id}
				fallback={label}
			>
				{Header ? <Header collection={collection} locale={locale} /> : label}
			</ContentListColumnBoundary>
		</th>
	);
}

/**
 * Render the row-count line above pagination. The rules are:
 * - A search query always wins — say how many matches there are. In
 *   server-search mode the server reports the full match count via `total`;
 *   `filteredCount` is only the loaded page, so it would undercount.
 * - When the server reported a total, use it (no `+` suffix needed —
 *   we know the count).
 * - Otherwise fall back to the pre-refactor behavior: loaded count,
 *   with `+` when there are more pages the user hasn't fetched yet.
 */
function renderItemCount({
	searchQuery,
	filteredCount,
	total,
	hasMore,
	serverSearch,
}: {
	searchQuery: string;
	filteredCount: number;
	total: number | undefined;
	hasMore: boolean | undefined;
	serverSearch: boolean;
}): string {
	if (searchQuery) {
		const matchCount = serverSearch && typeof total === "number" ? total : filteredCount;
		return plural(matchCount, {
			one: `# item matching "${searchQuery}"`,
			other: `# items matching "${searchQuery}"`,
		});
	}
	if (typeof total === "number") {
		return plural(total, {
			one: `# item`,
			other: `# items`,
		});
	}
	return plural(filteredCount, {
		one: `#${hasMore ? "+" : ""} item`,
		other: `#${hasMore ? "+" : ""} items`,
	});
}

interface ContentListItemProps {
	item: ContentItem;
	visibleItems: readonly ContentItem[];
	bylineSlots: number;
	collection: string;
	onDelete?: RowRequest;
	onDuplicate?: (id: string) => void;
	showLocale?: boolean;
	i18n?: { defaultLocale: string; locales: string[]; prefixDefaultLocale?: boolean };
	basePath?: string;
	urlPattern?: string;
	titleField?: string;
	dateField?: string;
	timezone: string;
	listColumns: ContentListColumn[];
	selectable?: boolean;
	selected?: boolean;
	onToggleSelect?: RowToggle;
	extensionColumns?: ResolvedContentListColumn[];
}

function ContentListItem({
	item,
	visibleItems,
	bylineSlots,
	collection,
	onDelete,
	onDuplicate,
	showLocale,
	i18n,
	basePath,
	urlPattern,
	titleField,
	dateField,
	timezone,
	listColumns,
	selectable,
	selected,
	onToggleSelect,
	extensionColumns,
}: ContentListItemProps) {
	const { t, i18n: lingui } = useLingui();
	const title = getEntryTitle(item, titleField);
	// A configured dateField drives the Date column; fall back to the
	// last-updated / created date when it's unset, empty, or unparseable.
	let configuredDate: Date | null = null;
	let dateTimezone: string | undefined;
	if (dateField === "publishedAt" || dateField === "createdAt" || dateField === "updatedAt") {
		const value = item[dateField];
		if (value) {
			const parsed = parseTimestamp(value);
			if (!Number.isNaN(parsed.getTime())) configuredDate = parsed;
		}
	} else if (dateField) {
		configuredDate = parseListDatetime(item.data[dateField], timezone);
		if (configuredDate) dateTimezone = "UTC";
	}
	const date = configuredDate ?? parseTimestamp(item.updatedAt || item.createdAt);
	const trash = useConfirmedRequest(onDelete && (() => onDelete(item.id)));
	const statusBadge = (
		<StatusBadge
			status={item.status}
			hasPendingChanges={getDraftStatus(item) === "published_with_changes"}
		/>
	);
	const localeChip = showLocale && <LocaleChip locale={item.locale} />;
	const formattedDate = <bdi>{formatDate(date, lingui.locale, { timeZone: dateTimezone })}</bdi>;
	const credits = item.bylines ?? [];

	return (
		<tr data-selected={selected || undefined}>
			{selectable && (
				<td {...rangeSelectionCellProps}>
					<Checkbox
						checked={!!selected}
						onCheckedChange={(checked, details) =>
							onToggleSelect?.(item.id, checked, details.event)
						}
						aria-label={t`Select ${title}`}
					/>
				</td>
			)}
			<td>
				<Link
					to="/content/$collection/$id"
					params={{ collection, id: item.id }}
					search={{ locale: item.locale }}
					className={rowTitleClassName}
				>
					{title}
				</Link>
				<RowMeta priority="tertiary">
					{statusBadge}
					{localeChip}
					{formattedDate}
					<ContentBylineNames credits={credits} />
				</RowMeta>
			</td>
			{listColumns.map((column) => (
				<ContentListCustomCell
					key={column.slug}
					column={column}
					value={item.data[column.slug]}
					timezone={timezone}
				/>
			))}
			<td className="max-w-56" {...tertiaryColumn}>
				<ContentBylines credits={credits} slots={bylineSlots} />
			</td>
			<td {...tertiaryColumn}>{statusBadge}</td>
			{showLocale && <td {...tertiaryColumn}>{localeChip}</td>}
			<td
				data-testid="content-updated"
				className="whitespace-nowrap text-kumo-subtle"
				{...tertiaryColumn}
			>
				{formattedDate}
			</td>
			{extensionColumns?.map(({ pluginId, extension }) => {
				const Cell = extension.cell;
				return (
					<td
						key={`${pluginId}:${extension.id}`}
						className={extension.align === "end" ? "text-end" : "text-start"}
						{...tertiaryColumn}
					>
						<ContentListColumnBoundary
							key={`${collection}:${item.locale}:${item.id}:${pluginId}:${extension.id}`}
							pluginId={pluginId}
							columnId={extension.id}
							resetKey={item.updatedAt}
						>
							<Cell
								collection={collection}
								item={item}
								locale={item.locale}
								visibleItems={visibleItems}
							/>
						</ContentListColumnBoundary>
					</td>
				);
			})}
			<td className="text-end">
				<RowActionsMenu label={t`Actions for ${title}`}>
					<DropdownMenu.LinkItem
						closeOnClick
						icon={<Pencil className="size-4" aria-hidden="true" />}
						render={
							<Link
								to="/content/$collection/$id"
								params={{ collection, id: item.id }}
								search={{ locale: item.locale }}
							/>
						}
					>
						{t`Edit`}
					</DropdownMenu.LinkItem>
					{item.status === "published" && item.slug && (
						<DropdownMenu.LinkItem
							closeOnClick
							icon={<ArrowSquareOut className="size-4" aria-hidden="true" />}
							href={contentUrl(collection, item.slug, urlPattern, {
								locale: item.locale,
								i18n,
								id: item.id,
								date: item.publishedAt,
								basePath,
							})}
							target="_blank"
							rel="noreferrer"
						>
							{t`View published`}
						</DropdownMenu.LinkItem>
					)}
					{onDuplicate && (
						<DropdownMenu.Item
							icon={<Copy className="size-4" aria-hidden="true" />}
							onClick={() => onDuplicate(item.id)}
						>
							{t`Duplicate`}
						</DropdownMenu.Item>
					)}
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						variant="danger"
						icon={<Trash className="size-4" aria-hidden="true" />}
						onClick={trash.show}
					>
						{t`Move to trash`}
					</DropdownMenu.Item>
				</RowActionsMenu>
				<ConfirmDialog
					{...trash.dialog}
					undoable
					title={t`Move to Trash?`}
					description={t`Move "${title}" to trash? You can restore it later.`}
					confirmLabel={t`Move to Trash`}
					pendingLabel={t`Moving to trash...`}
				/>
			</td>
		</tr>
	);
}

function ContentListCustomCell({
	column,
	value,
	timezone,
}: {
	column: ContentListColumn;
	value: unknown;
	timezone: string;
}): React.ReactNode {
	const { i18n, t } = useLingui();
	const text = formatListColumnValue(column, value, {
		emptyLabel: t`Not set`,
		falseLabel: t`No`,
		locale: i18n.locale,
		timezone,
		trueLabel: t`Yes`,
	});
	return (
		<td className="max-w-48" {...tertiaryColumn}>
			<span className="block truncate" title={text}>
				{text}
			</span>
		</td>
	);
}

interface ListColumnFormatOptions {
	emptyLabel: string;
	falseLabel: string;
	locale: string;
	timezone: string;
	trueLabel: string;
}

function formatListColumnValue(
	column: ContentListColumn,
	value: unknown,
	{ emptyLabel, falseLabel, locale, timezone, trueLabel }: ListColumnFormatOptions,
): string {
	if (value === null || value === undefined || value === "") return emptyLabel;

	const optionLabel = (optionValue: unknown): string => {
		const text = scalarListColumnValue(optionValue);
		if (text === undefined) return emptyLabel;
		return column.options?.find((option) => option.value === text)?.label ?? text;
	};

	switch (column.kind) {
		case "select":
			return optionLabel(value);
		case "multiSelect": {
			let values: unknown[];
			if (Array.isArray(value)) {
				values = value;
			} else if (typeof value === "string") {
				try {
					const parsed: unknown = JSON.parse(value);
					values = Array.isArray(parsed) ? parsed : [value];
				} catch {
					values = [value];
				}
			} else {
				values = [value];
			}
			return values.length > 0
				? new Intl.ListFormat(locale, { style: "short", type: "unit" }).format(
						values.map(optionLabel),
					)
				: emptyLabel;
		}
		case "boolean":
			return value === true || value === 1 || value === "1" || value === "true"
				? trueLabel
				: falseLabel;
		case "datetime": {
			const text = scalarListColumnValue(value);
			if (text === undefined) return emptyLabel;
			const date = parseListDatetime(text, timezone);
			return date ? formatDate(date, locale, { timeZone: "UTC" }) : text;
		}
		case "number": {
			if (typeof value === "number" || typeof value === "bigint") {
				return new Intl.NumberFormat(locale).format(value);
			}
			return scalarListColumnValue(value) ?? emptyLabel;
		}
		case "string":
		default:
			return scalarListColumnValue(value) ?? emptyLabel;
	}
}

function scalarListColumnValue(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
		return String(value);
	}
	return undefined;
}

interface TrashedListItemProps {
	item: TrashedContentItem;
	titleField?: string;
	showLocale?: boolean;
	onRestore?: (id: string) => void;
	onPermanentDelete?: RowRequest;
	selectable?: boolean;
	selected?: boolean;
	onToggleSelect?: RowToggle;
}

function TrashedListItem({
	item,
	titleField,
	showLocale,
	onRestore,
	onPermanentDelete,
	selectable,
	selected,
	onToggleSelect,
}: TrashedListItemProps) {
	const { t, i18n } = useLingui();
	const title = getEntryTitle(item, titleField);
	const deletedDate = parseTimestamp(item.deletedAt);
	const permanentDelete = useConfirmedRequest(
		onPermanentDelete && (() => onPermanentDelete(item.id)),
	);
	const localeChip = showLocale && <LocaleChip locale={item.locale} />;
	const formattedDeletedDate = <bdi>{formatDate(deletedDate, i18n.locale)}</bdi>;

	return (
		<tr data-selected={selected || undefined}>
			{selectable && (
				<td {...rangeSelectionCellProps}>
					<Checkbox
						checked={!!selected}
						onCheckedChange={(checked, details) =>
							onToggleSelect?.(item.id, checked, details.event)
						}
						aria-label={t`Select ${title}`}
					/>
				</td>
			)}
			<td>
				<span className="font-medium text-kumo-subtle @max-2xl:wrap-anywhere">{title}</span>
				<RowMeta priority="tertiary">
					{localeChip}
					{formattedDeletedDate}
				</RowMeta>
			</td>
			{showLocale && <td {...tertiaryColumn}>{localeChip}</td>}
			<td className="whitespace-nowrap text-kumo-subtle" {...tertiaryColumn}>
				{formattedDeletedDate}
			</td>
			<td className="text-end">
				<RowActionsMenu label={t`Actions for ${title}`}>
					<DropdownMenu.Item
						icon={<ArrowCounterClockwise className="size-4" aria-hidden="true" />}
						onClick={() => onRestore?.(item.id)}
					>
						{t`Restore`}
					</DropdownMenu.Item>
					{onPermanentDelete && (
						<>
							<DropdownMenu.Separator />
							<DropdownMenu.Item
								variant="danger"
								icon={<Trash className="size-4" aria-hidden="true" />}
								onClick={permanentDelete.show}
							>
								{t`Delete permanently`}
							</DropdownMenu.Item>
						</>
					)}
				</RowActionsMenu>
				{onPermanentDelete && (
					<ConfirmDialog
						{...permanentDelete.dialog}
						title={t`Delete Permanently?`}
						description={t`Permanently delete "${title}"? This cannot be undone.`}
						confirmLabel={t`Delete Permanently`}
						pendingLabel={t`Deleting...`}
					/>
				)}
			</td>
		</tr>
	);
}

function LocaleChip({ locale }: { locale: string }) {
	return (
		<span className="bg-kumo-tint rounded px-1.5 py-0.5 text-xs font-semibold uppercase">
			{locale}
		</span>
	);
}

function StatusBadge({
	status,
	hasPendingChanges,
}: {
	status: string;
	hasPendingChanges?: boolean;
}) {
	const state = isContentStatusState(status) ? status : undefined;

	return (
		<span className="inline-flex flex-wrap items-center gap-1.5">
			{state ? <ContentStatusBadge state={state} /> : <Badge variant="neutral">{status}</Badge>}
			{hasPendingChanges && <ContentStatusBadge state="pendingChanges" />}
		</span>
	);
}
