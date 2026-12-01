import { Button, ClipboardText } from "@cloudflare/kumo";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	ArrowCounterClockwise,
	Copy,
	MagnifyingGlass,
	PauseCircle,
	Trash,
	type Icon,
} from "@phosphor-icons/react";

import type { MediaUsageCollectionError } from "../../../lib/api/media-usage-activation.js";
import { formatDate, formatRelativeTime } from "../../../lib/utils.js";
import { ConfirmDialog } from "../../ConfirmDialog.js";

const ERROR_MESSAGES: Record<string, MessageDescriptor> = {
	MEDIA_USAGE_RESOURCE_LIMIT: msg`Ran into a server limit`,
	MEDIA_USAGE_LEASE_EXPIRED: msg`Kept stopping before it could finish`,
	MEDIA_USAGE_SNAPSHOT_FAILED: msg`An entry’s draft couldn’t be read`,
	MEDIA_USAGE_GENERATION_CONFLICT: msg`An entry changed while it was being indexed`,
	MEDIA_USAGE_RECONCILIATION_ENTRY_FAILED: msg`An entry couldn’t be checked`,
	MEDIA_USAGE_RECONCILIATION_INVALID_SOURCE: msg`An entry’s content couldn’t be read`,
	MEDIA_USAGE_CAPTURE_INACTIVE: msg`Saves to this collection aren’t being tracked`,
	MEDIA_USAGE_COLLECTION_DELETION_FAILED: msg`Its usage records couldn’t be removed`,
	MEDIA_USAGE_PROGRESS_ADVANCE_ERROR: msg`The server couldn’t continue`,
	MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR: msg`The server couldn’t continue`,
	MEDIA_USAGE_ACTIVATION_FAILED: msg`Setup couldn’t finish`,
	MEDIA_USAGE_SCHEDULED_STEP_FAILED: msg`The scheduled run couldn’t continue`,
};
const FALLBACK_ERROR_MESSAGE = msg`Indexing stopped`;

export function mediaUsageErrorMessage(code: string): MessageDescriptor {
	return Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code]! : FALLBACK_ERROR_MESSAGE;
}

function FactList({ facts }: { facts: readonly { icon: Icon; label: string }[] }) {
	return (
		<ul className="grid gap-2">
			{facts.map(({ icon: FactIcon, label }) => (
				<li key={label} className="flex items-center gap-3 text-sm leading-5">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-kumo-tint text-kumo-subtle">
						<FactIcon className="size-4" aria-hidden="true" />
					</span>
					{label}
				</li>
			))}
		</ul>
	);
}

export type TrackingDialogMode = "on" | "retry" | "off";

export function TrackingDialog({
	mode,
	open,
	pending,
	error,
	onClose,
	onConfirm,
}: {
	mode: TrackingDialogMode;
	open: boolean;
	pending: boolean;
	error: unknown;
	onClose: () => void;
	onConfirm: () => void;
}) {
	const { t } = useLingui();
	if (mode === "off") {
		return (
			<ConfirmDialog
				open={open}
				onClose={onClose}
				role="alertdialog"
				title={t`Turn off media usage tracking?`}
				description={t`Used in lists will be incomplete.`}
				confirmLabel={t`Turn off`}
				pendingLabel={t`Turning off…`}
				variant="destructive"
				isPending={pending}
				error={error}
				onConfirm={onConfirm}
			>
				<FactList
					facts={[
						{ icon: Trash, label: t`Deletes the usage records` },
						{ icon: ArrowCounterClockwise, label: t`You can turn it back on any time` },
					]}
				/>
			</ConfirmDialog>
		);
	}
	return (
		<ConfirmDialog
			open={open}
			onClose={onClose}
			title={mode === "retry" ? t`Retry setup?` : t`Turn on media usage tracking?`}
			description={
				mode === "retry"
					? t`Setup continues where it stopped.`
					: t`See where every file is used before you change or delete it.`
			}
			confirmLabel={mode === "retry" ? t`Retry setup` : t`Turn on`}
			pendingLabel={mode === "retry" ? t`Retrying…` : t`Turning on…`}
			variant="primary"
			isPending={pending}
			error={error}
			undoable
			onConfirm={onConfirm}
		>
			<FactList
				facts={[
					{ icon: MagnifyingGlass, label: t`Indexes existing content in the background` },
					{ icon: PauseCircle, label: t`Pauses saves for about 30 seconds` },
					{ icon: ArrowCounterClockwise, label: t`You can turn it off any time` },
				]}
			/>
		</ConfirmDialog>
	);
}

/** A stored error, with the ID logged alongside it when there is one. */
export interface MediaUsageDisplayError extends MediaUsageCollectionError {
	errorId: string | null;
	/** The page tries again by itself, so no retry time is stored. */
	retriesAutomatically?: boolean;
}

export interface MediaUsageErrorDetails {
	title: string;
	error: MediaUsageDisplayError;
	/** Plain text for support, copied as one block. */
	report: string;
}

export function ErrorDetailsDialog({
	details,
	retryPending,
	onClose,
	onRetry,
	onCopyReport,
}: {
	details: MediaUsageErrorDetails | null;
	retryPending: boolean;
	onClose: () => void;
	onRetry: () => void;
	onCopyReport: (report: string) => void;
}) {
	const { t, i18n } = useLingui();
	const error = details?.error;
	return (
		<ConfirmDialog
			open={details !== null}
			onClose={onClose}
			title={details?.title ?? ""}
			description={error ? t(mediaUsageErrorMessage(error.code)) : ""}
			confirmLabel={t`Retry now`}
			cancelLabel={t`Close`}
			pendingLabel={t`Retrying…`}
			variant="primary"
			isPending={retryPending}
			error={null}
			undoable
			onConfirm={onRetry}
		>
			{error && details ? (
				<div className="grid gap-4">
					<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm leading-5">
						<dt className="text-kumo-subtle">{t`When`}</dt>
						<dd>
							<bdi>{formatRelativeTime(error.occurredAt, i18n.locale)}</bdi>
						</dd>
						<dt className="text-kumo-subtle">{t`Next retry`}</dt>
						<dd>
							{error.retryAt ? (
								<bdi>
									{formatDate(error.retryAt, i18n.locale, { hour: "numeric", minute: "2-digit" })}
								</bdi>
							) : error.retriesAutomatically ? (
								t`Within a minute`
							) : (
								t`When you retry`
							)}
						</dd>
						<dt className="text-kumo-subtle">{t`Code`}</dt>
						<dd className="font-mono text-xs leading-5 wrap-anywhere">{error.code}</dd>
						{error.errorId ? (
							<>
								<dt className="self-center text-kumo-subtle">{t`Error ID`}</dt>
								<dd className="min-w-0">
									<ClipboardText
										text={error.errorId}
										size="sm"
										className="w-full max-w-none"
										labels={{ copyAction: t`Copy error ID` }}
									/>
								</dd>
							</>
						) : null}
					</dl>
					<div>
						<Button
							variant="secondary"
							size="sm"
							icon={<Copy className="size-4" aria-hidden="true" />}
							onClick={() => onCopyReport(details.report)}
						>
							{t`Copy details for support`}
						</Button>
					</div>
				</div>
			) : null}
		</ConfirmDialog>
	);
}
