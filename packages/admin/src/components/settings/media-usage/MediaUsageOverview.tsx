import { Button, DropdownMenu, Loader, Switch } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ArrowClockwise, Bug, Check, ExclamationMark, Power } from "@phosphor-icons/react";
import * as React from "react";

import { cn, formatRelativeTime } from "../../../lib/utils.js";
import { RowActionsMenu } from "../../DataTable.js";

export type MediaUsageOverallState = "off" | "setting_up" | "indexing" | "ready" | "attention";

const RING_STROKE: Record<MediaUsageOverallState, string> = {
	off: "stroke-kumo-line",
	setting_up: "stroke-kumo-brand",
	indexing: "stroke-kumo-brand",
	ready: "stroke-kumo-success",
	attention: "stroke-kumo-danger",
};

const RING_SIZE = 44;
const RING_STROKE_WIDTH = 4;

/** A circle that fills clockwise from the top, or counter-clockwise in right-to-left layouts. */
function ProgressRing({
	value,
	state,
	children,
}: {
	value: number;
	state: MediaUsageOverallState;
	children: React.ReactNode;
}) {
	const radius = (RING_SIZE - RING_STROKE_WIDTH) / 2;
	const circumference = 2 * Math.PI * radius;
	const fraction = Math.min(1, Math.max(0, value));
	return (
		<div className="relative shrink-0" style={{ width: RING_SIZE, height: RING_SIZE }}>
			<div className="rtl:-scale-x-100">
				<svg
					width={RING_SIZE}
					height={RING_SIZE}
					viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
					className="-rotate-90"
					aria-hidden="true"
				>
					<circle
						cx={RING_SIZE / 2}
						cy={RING_SIZE / 2}
						r={radius}
						fill="none"
						strokeWidth={RING_STROKE_WIDTH}
						className="stroke-kumo-fill"
					/>
					<circle
						cx={RING_SIZE / 2}
						cy={RING_SIZE / 2}
						r={radius}
						fill="none"
						strokeWidth={RING_STROKE_WIDTH}
						strokeLinecap="round"
						strokeDasharray={circumference}
						strokeDashoffset={circumference * (1 - fraction)}
						className={cn(
							"transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none",
							fraction === 0 ? "opacity-0" : RING_STROKE[state],
						)}
					/>
				</svg>
			</div>
			<div className="absolute inset-0 flex items-center justify-center">{children}</div>
		</div>
	);
}

export interface MediaUsageOverviewProps {
	state: MediaUsageOverallState;
	/** Null until per-collection counts load. */
	indexed: number | null;
	entries: number | null;
	lastCompletedAt: string | null;
	/** What needs attention, such as the collection that couldn't finish. */
	attentionDetail: string | null;
	/** Counts only mean something while tracking is on. */
	showStats: boolean;
	tracking: boolean;
	trackingDisabled: boolean;
	onTrackingChange: (checked: boolean) => void;
	onRetry?: () => void;
	retrying?: boolean;
	onShowDetails?: () => void;
	onRefresh: () => void;
	/** Copies a snapshot of every status the page knows, for a bug report or support. */
	onCopyDebugReport: () => void;
	headingRef?: React.Ref<HTMLHeadingElement>;
}

export function MediaUsageOverview({
	state,
	indexed,
	entries,
	lastCompletedAt,
	attentionDetail,
	showStats,
	tracking,
	trackingDisabled,
	onTrackingChange,
	onRetry,
	retrying = false,
	onShowDetails,
	onRefresh,
	onCopyDebugReport,
	headingRef,
}: MediaUsageOverviewProps) {
	const { t, i18n } = useLingui();
	const headingId = React.useId();
	const fraction =
		state === "ready"
			? 1
			: entries && indexed !== null
				? Math.floor((indexed / entries) * 100) / 100
				: 0;
	const title = {
		off: t`Tracking is off`,
		setting_up: t`Setting up`,
		indexing: t`Indexing`,
		ready: t`Up to date`,
		attention: t`Needs attention`,
	}[state];
	const lastIndexed = lastCompletedAt ? formatRelativeTime(lastCompletedAt, i18n.locale) : null;
	const indexedCount = i18n.number(indexed ?? 0);
	const facts =
		showStats && (state === "ready" || state === "indexing") && entries !== null
			? state === "ready"
				? [
						plural(entries, { one: "# entry", other: "# entries" }),
						...(lastIndexed ? [t`Indexed ${lastIndexed}`] : []),
					]
				: [
						plural(entries, {
							one: `${indexedCount} of # entry`,
							other: `${indexedCount} of # entries`,
						}),
					]
			: null;
	const subtitle =
		state === "off"
			? t`Turn on to see where each file is used.`
			: state === "setting_up"
				? t`Keep editing paused until setup is complete.`
				: state === "attention"
					? attentionDetail
					: null;
	const showActions = state === "attention" && (onShowDetails || onRetry);

	return (
		<section
			aria-labelledby={headingId}
			className="@container rounded-xl border border-kumo-line bg-kumo-base"
		>
			<div className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 p-4 @md:gap-x-4 @md:p-5">
				<div className="row-span-2 self-start">
					<ProgressRing value={state === "off" ? 0 : fraction} state={state}>
						{state === "off" ? (
							<Power className="size-4 text-kumo-subtle" weight="bold" aria-hidden="true" />
						) : state === "setting_up" ? (
							<Loader size="sm" />
						) : state === "ready" ? (
							<Check className="size-4 text-kumo-success" weight="bold" aria-hidden="true" />
						) : state === "attention" ? (
							<ExclamationMark
								className="size-4 text-kumo-danger"
								weight="bold"
								aria-hidden="true"
							/>
						) : (
							<span className="text-[0.6875rem] font-semibold tabular-nums">
								{i18n.number(fraction, { style: "percent", maximumFractionDigits: 0 })}
							</span>
						)}
					</ProgressRing>
				</div>
				<h2
					id={headingId}
					ref={headingRef}
					tabIndex={-1}
					aria-live="polite"
					aria-atomic="true"
					className="self-end text-base font-semibold leading-6 focus:outline-none"
				>
					{title}
				</h2>
				<div className="row-start-1 col-start-3 flex items-center gap-1 self-start @md:gap-2">
					<div className="@max-md:[&>*]:gap-0">
						<Switch
							label={<span className="@max-md:sr-only">{t`Tracking`}</span>}
							controlFirst={false}
							checked={tracking}
							disabled={trackingDisabled}
							transitioning={state === "setting_up"}
							onCheckedChange={onTrackingChange}
						/>
					</div>
					<RowActionsMenu label={t`More tracking actions`}>
						<DropdownMenu.Item
							icon={<ArrowClockwise className="size-4" aria-hidden="true" />}
							onClick={onRefresh}
						>
							{t`Refresh`}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							icon={<Bug className="size-4" aria-hidden="true" />}
							onClick={onCopyDebugReport}
						>
							{t`Copy debug report`}
						</DropdownMenu.Item>
					</RowActionsMenu>
				</div>
				<div className="col-span-2 col-start-2 min-h-5 self-start">
					{facts ? (
						<p className="flex flex-wrap gap-x-1.5 text-sm leading-5 tabular-nums text-kumo-subtle">
							{facts.map((fact, index) => (
								<span key={fact} className="whitespace-nowrap">
									<bdi>{fact}</bdi>
									{index < facts.length - 1 ? (
										<span aria-hidden="true" className="ms-1.5">
											·
										</span>
									) : null}
								</span>
							))}
						</p>
					) : null}
					<div aria-live="polite" aria-atomic="true">
						{!facts && subtitle ? (
							<p className="text-sm leading-5 text-pretty wrap-anywhere text-kumo-subtle">
								{subtitle}
							</p>
						) : null}
					</div>
					{showActions ? (
						<div className="mt-3 flex flex-wrap gap-2">
							{onShowDetails ? (
								<Button variant="secondary" size="sm" onClick={onShowDetails}>
									{t`Details`}
								</Button>
							) : null}
							{onRetry ? (
								<Button variant="secondary" size="sm" loading={retrying} onClick={onRetry}>
									{t`Retry`}
								</Button>
							) : null}
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}
