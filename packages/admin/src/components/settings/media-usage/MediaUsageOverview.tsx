import { Button, Loader, Switch } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { Bug, Check, ExclamationMark, Power } from "@phosphor-icons/react";
import * as React from "react";

import { cn, formatRelativeTime } from "../../../lib/utils.js";

export type MediaUsageOverallState = "off" | "setting_up" | "indexing" | "ready" | "attention";

const RING_STROKE: Record<MediaUsageOverallState, string> = {
	off: "stroke-kumo-line",
	setting_up: "stroke-kumo-brand",
	indexing: "stroke-kumo-brand",
	ready: "stroke-kumo-success",
	attention: "stroke-kumo-danger",
};

const RING_SIZE = 56;
const RING_STROKE_WIDTH = 5;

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
	readyCollections: number;
	totalCollections: number;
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
	/** Copies a snapshot of every status the page knows, for a bug report or support. */
	onCopyDebugReport: () => void;
	headingRef?: React.Ref<HTMLHeadingElement>;
}

export function MediaUsageOverview({
	state,
	indexed,
	entries,
	readyCollections,
	totalCollections,
	lastCompletedAt,
	attentionDetail,
	showStats,
	tracking,
	trackingDisabled,
	onTrackingChange,
	onRetry,
	retrying = false,
	onShowDetails,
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
	const subtitle =
		state === "off"
			? t`Turn on to see where each file is used.`
			: state === "setting_up"
				? t`Keep editing paused until setup is complete.`
				: state === "attention"
					? attentionDetail
					: null;

	return (
		<section
			aria-labelledby={headingId}
			className="overflow-hidden rounded-xl border border-kumo-line bg-kumo-base"
		>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-3 p-5">
				<ProgressRing value={state === "off" ? 0 : fraction} state={state}>
					{state === "off" ? (
						<Power className="size-5 text-kumo-subtle" weight="bold" aria-hidden="true" />
					) : state === "setting_up" ? (
						<Loader size="sm" />
					) : state === "ready" ? (
						<Check className="size-5 text-kumo-success" weight="bold" aria-hidden="true" />
					) : state === "attention" ? (
						<ExclamationMark className="size-5 text-kumo-danger" weight="bold" aria-hidden="true" />
					) : (
						<span className="text-xs font-semibold tabular-nums">
							{i18n.number(fraction, { style: "percent", maximumFractionDigits: 0 })}
						</span>
					)}
				</ProgressRing>
				<div className="min-w-0 flex-1">
					<h2
						id={headingId}
						ref={headingRef}
						tabIndex={-1}
						aria-live="polite"
						aria-atomic="true"
						className="text-base font-semibold leading-6 focus:outline-none"
					>
						{title}
					</h2>
					{subtitle ? (
						<p className="mt-0.5 text-sm leading-5 text-pretty text-kumo-subtle">{subtitle}</p>
					) : null}
				</div>
				<div className="ms-auto flex shrink-0 items-center gap-2">
					{state === "attention" && onShowDetails ? (
						<Button variant="ghost" size="sm" onClick={onShowDetails}>
							{t`Details`}
						</Button>
					) : null}
					{state === "attention" && onRetry ? (
						<Button variant="secondary" size="sm" loading={retrying} onClick={onRetry}>
							{t`Retry`}
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="sm"
						icon={<Bug className="size-4" aria-hidden="true" />}
						onClick={onCopyDebugReport}
					>
						{t`Copy debug report`}
					</Button>
					<div className="ms-2">
						<Switch
							label={t`Tracking`}
							controlFirst={false}
							checked={tracking}
							disabled={trackingDisabled}
							transitioning={state === "setting_up"}
							onCheckedChange={onTrackingChange}
						/>
					</div>
				</div>
			</div>
			{!showStats ? null : (
				<dl className="grid grid-cols-3 divide-x divide-kumo-line border-t border-kumo-line">
					<Stat label={t`Entries indexed`}>
						{entries === null || indexed === null ? (
							"—"
						) : state === "ready" ? (
							i18n.number(entries)
						) : (
							<Fraction value={i18n.number(indexed)} total={i18n.number(entries)} />
						)}
					</Stat>
					<Stat label={t`Collections ready`}>
						<Fraction value={i18n.number(readyCollections)} total={i18n.number(totalCollections)} />
					</Stat>
					<Stat label={t`Last indexed`}>
						{lastCompletedAt ? <bdi>{formatRelativeTime(lastCompletedAt, i18n.locale)}</bdi> : "—"}
					</Stat>
				</dl>
			)}
		</section>
	);
}

function Fraction({ value, total }: { value: string; total: string }) {
	return (
		<span dir="ltr" className="inline-block">
			{value}
			<span className="text-kumo-subtle">{` / ${total}`}</span>
		</span>
	);
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="min-w-0 px-3 py-3.5 sm:px-5">
			<dt className="text-xs leading-4 text-kumo-subtle">{label}</dt>
			<dd className="mt-1 text-sm font-medium leading-5 tabular-nums">{children}</dd>
		</div>
	);
}
