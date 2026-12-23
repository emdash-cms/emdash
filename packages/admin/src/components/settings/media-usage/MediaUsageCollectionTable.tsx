import { Badge, DropdownMenu, Loader } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	ArrowClockwise,
	CheckCircle,
	Clock,
	Copy,
	Info,
	Trash,
	WarningCircle,
} from "@phosphor-icons/react";
import * as React from "react";

import type {
	MediaUsageCollectionState,
	MediaUsageCollectionStatus,
	MediaUsageDeletedCollectionStatus,
} from "../../../lib/api/media-usage-activation.js";
import { cn } from "../../../lib/utils.js";
import { ADMIN_NAV_ICONS } from "../../admin-navigation-icons.js";
import {
	DataTable,
	DataTableMessage,
	RowActionsMenu,
	RowMeta,
	tertiaryColumn,
} from "../../DataTable.js";

export interface MediaUsageCollectionRow {
	status: MediaUsageCollectionStatus;
	label: string;
	icon: React.ElementType;
}

const BAR_TONE: Record<MediaUsageCollectionState, string> = {
	ready: "bg-kumo-success",
	indexing: "bg-kumo-brand",
	waiting: "bg-kumo-brand",
	failed: "bg-kumo-danger",
};

const COLUMN_COUNT = 5;
const MENU_ICON = "size-4";

export function collectionFraction(status: MediaUsageCollectionStatus): number {
	if (status.state === "ready") return 1;
	if (status.entries === 0) return 0;
	return Math.floor((status.indexed / status.entries) * 100) / 100;
}

export function MediaUsageCollectionTable({
	rows,
	deletedRows,
	loading,
	loadFailed,
	onReindex,
	onShowError,
	onCopyDetails,
	onShowDeletionError,
	onRetryDeletion,
	onCopyDeletionDetails,
}: {
	rows: readonly MediaUsageCollectionRow[];
	deletedRows: readonly MediaUsageDeletedCollectionStatus[];
	loading: boolean;
	loadFailed: boolean;
	onReindex: (row: MediaUsageCollectionRow) => void;
	onShowError: (row: MediaUsageCollectionRow) => void;
	onCopyDetails: (row: MediaUsageCollectionRow) => void;
	onShowDeletionError: (row: MediaUsageDeletedCollectionStatus) => void;
	onRetryDeletion: (row: MediaUsageDeletedCollectionStatus) => void;
	onCopyDeletionDetails: (row: MediaUsageDeletedCollectionStatus) => void;
}) {
	const { t } = useLingui();
	const headingId = React.useId();
	return (
		<section aria-labelledby={headingId} className="mt-8">
			<h2 id={headingId} className="text-lg font-semibold leading-6">
				{t`Collections`}
			</h2>
			<div className="mt-3">
				<DataTable
					aria-labelledby={headingId}
					className="@max-2xl:[&_thead]:sr-only @max-2xl:[&_tbody_tr:first-child_td]:border-t-0"
				>
					<thead>
						<tr>
							<th scope="col">{t`Collection`}</th>
							<th scope="col" {...tertiaryColumn} className="w-64">
								{t`Progress`}
							</th>
							<th scope="col" {...tertiaryColumn} className="w-24 text-end">
								{t`Entries`}
							</th>
							<th scope="col" {...tertiaryColumn} className="w-32">
								{t`Status`}
							</th>
							<th scope="col" className="w-0">
								<span className="sr-only">{t`Actions`}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{loading ? (
							<DataTableMessage colSpan={COLUMN_COUNT}>
								<span className="inline-flex items-center gap-2">
									<Loader size="sm" />
									{t`Loading collections…`}
								</span>
							</DataTableMessage>
						) : loadFailed ? (
							<DataTableMessage
								colSpan={COLUMN_COUNT}
							>{t`Couldn’t load collections.`}</DataTableMessage>
						) : rows.length === 0 && deletedRows.length === 0 ? (
							<DataTableMessage colSpan={COLUMN_COUNT}>{t`No collections yet.`}</DataTableMessage>
						) : (
							<>
								{rows.map((row) => (
									<CollectionRow
										key={row.status.slug}
										row={row}
										onReindex={onReindex}
										onShowError={onShowError}
										onCopyDetails={onCopyDetails}
									/>
								))}
								{deletedRows.map((row) => (
									<DeletedCollectionRow
										key={row.collectionId}
										row={row}
										onShowError={onShowDeletionError}
										onRetry={onRetryDeletion}
										onCopyDetails={onCopyDeletionDetails}
									/>
								))}
							</>
						)}
					</tbody>
				</DataTable>
			</div>
		</section>
	);
}

function CollectionRow({
	row,
	onReindex,
	onShowError,
	onCopyDetails,
}: {
	row: MediaUsageCollectionRow;
	onReindex: (row: MediaUsageCollectionRow) => void;
	onShowError: (row: MediaUsageCollectionRow) => void;
	onCopyDetails: (row: MediaUsageCollectionRow) => void;
}) {
	const { t, i18n } = useLingui();
	const { status, label, icon } = row;
	const fraction = collectionFraction(status);
	const canReindex = status.state === "ready" || status.state === "failed";
	return (
		<tr>
			<td>
				<div className="flex items-center gap-3">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-kumo-tint text-kumo-subtle">
						<CollectionIcon icon={icon} />
					</span>
					<div className="min-w-0 flex-1">
						<span className="font-medium wrap-anywhere">{label}</span>
						<RowMeta priority="tertiary">
							<CollectionState
								state={status.state}
								name={label}
								onShowError={() => onShowError(row)}
							/>
							<span aria-hidden="true">·</span>
							<span className="tabular-nums">
								{plural(status.entries, { one: "# entry", other: "# entries" })}
							</span>
						</RowMeta>
						{status.state === "ready" ? null : (
							<div className="mt-2 @2xl:hidden">
								<ProgressBar fraction={fraction} state={status.state} label={label} />
							</div>
						)}
					</div>
				</div>
			</td>
			<td {...tertiaryColumn}>
				<ProgressBar fraction={fraction} state={status.state} label={label} />
			</td>
			<td {...tertiaryColumn} className="text-end tabular-nums text-kumo-subtle">
				{i18n.number(status.entries)}
			</td>
			<td {...tertiaryColumn}>
				<CollectionState state={status.state} name={label} onShowError={() => onShowError(row)} />
			</td>
			<td className="text-end">
				<RowActionsMenu label={t`Actions for ${label}`}>
					{status.state === "failed" ? (
						<DropdownMenu.Item
							icon={<Info className={MENU_ICON} aria-hidden="true" />}
							onClick={() => onShowError(row)}
						>
							{t`View error`}
						</DropdownMenu.Item>
					) : null}
					<DropdownMenu.Item
						icon={<ArrowClockwise className={MENU_ICON} aria-hidden="true" />}
						disabled={!canReindex}
						onClick={() => onReindex(row)}
					>
						{t`Re-index`}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						icon={<Copy className={MENU_ICON} aria-hidden="true" />}
						onClick={() => onCopyDetails(row)}
					>
						{t`Copy details`}
					</DropdownMenu.Item>
				</RowActionsMenu>
			</td>
		</tr>
	);
}

/** A collection deleted while tracking was on, whose usage records are still being removed. */
function DeletedCollectionRow({
	row,
	onShowError,
	onRetry,
	onCopyDetails,
}: {
	row: MediaUsageDeletedCollectionStatus;
	onShowError: (row: MediaUsageDeletedCollectionStatus) => void;
	onRetry: (row: MediaUsageDeletedCollectionStatus) => void;
	onCopyDetails: (row: MediaUsageDeletedCollectionStatus) => void;
}) {
	const { t } = useLingui();
	const state =
		row.state === "failed" ? (
			<CollectionState state="failed" name={row.slug} onShowError={() => onShowError(row)} />
		) : (
			<span className="inline-flex items-center gap-1.5 whitespace-nowrap">
				<Loader size="sm" />
				{t`Cleaning up`}
			</span>
		);
	return (
		<tr>
			<td>
				<div className="flex items-center gap-3">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-kumo-tint text-kumo-subtle">
						<Trash className="size-4" aria-hidden="true" />
					</span>
					<div className="min-w-0 flex-1">
						<span className="inline-flex flex-wrap items-center gap-2">
							<span className="font-medium text-kumo-subtle wrap-anywhere">{row.slug}</span>
							<Badge variant="secondary">{t`Deleted`}</Badge>
						</span>
						<RowMeta priority="tertiary">{state}</RowMeta>
					</div>
				</div>
			</td>
			<td {...tertiaryColumn} className="text-kumo-subtle">
				—
			</td>
			<td {...tertiaryColumn} className="text-end text-kumo-subtle">
				—
			</td>
			<td {...tertiaryColumn}>{state}</td>
			<td className="text-end">
				<RowActionsMenu label={t`Actions for ${row.slug}`}>
					{row.state === "failed" ? (
						<>
							<DropdownMenu.Item
								icon={<Info className={MENU_ICON} aria-hidden="true" />}
								onClick={() => onShowError(row)}
							>
								{t`View error`}
							</DropdownMenu.Item>
							<DropdownMenu.Item
								icon={<ArrowClockwise className={MENU_ICON} aria-hidden="true" />}
								onClick={() => onRetry(row)}
							>
								{t`Retry cleanup`}
							</DropdownMenu.Item>
						</>
					) : null}
					<DropdownMenu.Item
						icon={<Copy className={MENU_ICON} aria-hidden="true" />}
						onClick={() => onCopyDetails(row)}
					>
						{t`Copy details`}
					</DropdownMenu.Item>
				</RowActionsMenu>
			</td>
		</tr>
	);
}

/** Collection icons can load lazily, like the sidebar's. */
function CollectionIcon({ icon: Icon }: { icon: React.ElementType }) {
	return (
		<React.Suspense fallback={<ADMIN_NAV_ICONS.collection className="size-4" aria-hidden="true" />}>
			<Icon className="size-4" aria-hidden="true" />
		</React.Suspense>
	);
}

function ProgressBar({
	fraction,
	state,
	label,
}: {
	fraction: number;
	state: MediaUsageCollectionState;
	label: string;
}) {
	const { t, i18n } = useLingui();
	const percent = i18n.number(fraction, { style: "percent", maximumFractionDigits: 0 });
	return (
		<div className="flex w-full max-w-56 items-center gap-3">
			<div
				role="progressbar"
				aria-label={t`${label} indexed`}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={Math.round(fraction * 100)}
				aria-valuetext={percent}
				className="h-1.5 min-w-20 flex-1 overflow-hidden rounded-full bg-kumo-fill"
			>
				<div
					className={cn(
						"h-full rounded-full transition-[width] duration-700 ease-out motion-reduce:transition-none",
						BAR_TONE[state],
					)}
					style={{ width: `${fraction * 100}%` }}
				/>
			</div>
			<span className="w-10 shrink-0 text-end text-xs tabular-nums text-kumo-subtle">
				{percent}
			</span>
		</div>
	);
}

function CollectionState({
	state,
	name,
	onShowError,
}: {
	state: MediaUsageCollectionState;
	name: string;
	onShowError: () => void;
}) {
	const { t } = useLingui();
	if (state === "failed") {
		return (
			<button
				type="button"
				aria-label={t`Failed, view error for ${name}`}
				onClick={onShowError}
				className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-sm text-kumo-danger hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
			>
				<WarningCircle className="size-4" weight="fill" aria-hidden="true" />
				{t`Failed`}
			</button>
		);
	}
	return (
		<span
			className={cn(
				"inline-flex items-center gap-1.5 whitespace-nowrap",
				state === "waiting" && "text-kumo-subtle",
			)}
		>
			{state === "ready" ? (
				<CheckCircle className="size-4 text-kumo-success" weight="fill" aria-hidden="true" />
			) : state === "indexing" ? (
				<Loader size="sm" />
			) : (
				<Clock className="size-4" aria-hidden="true" />
			)}
			{state === "ready" ? t`Ready` : state === "indexing" ? t`Indexing` : t`Waiting`}
		</span>
	);
}
