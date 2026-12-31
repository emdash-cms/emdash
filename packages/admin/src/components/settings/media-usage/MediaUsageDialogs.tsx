import { Button, Checkbox, ClipboardText } from "@cloudflare/kumo";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Copy } from "@phosphor-icons/react";
import * as React from "react";

import type { MediaUsageCollectionError } from "../../../lib/api/media-usage-activation.js";
import { formatDate, formatRelativeTime } from "../../../lib/utils.js";
import { ConfirmDialog } from "../../ConfirmDialog.js";

const ERROR_MESSAGES: Record<string, MessageDescriptor> = {
	MEDIA_USAGE_RESOURCE_LIMIT: msg`Ran into a server limit`,
	MEDIA_USAGE_SNAPSHOT_FAILED: msg`An entry’s draft couldn’t be read`,
	MEDIA_USAGE_GENERATION_CONFLICT: msg`An entry changed while it was being indexed`,
	MEDIA_USAGE_RECONCILIATION_ENTRY_FAILED: msg`An entry couldn’t be checked`,
	MEDIA_USAGE_RECONCILIATION_INVALID_SOURCE: msg`An entry’s content couldn’t be read`,
	MEDIA_USAGE_CAPTURE_INACTIVE: msg`Saves to this collection aren’t being tracked`,
	MEDIA_USAGE_COLLECTION_DELETION_FAILED: msg`Its usage records couldn’t be removed`,
	MEDIA_USAGE_PROGRESS_ADVANCE_ERROR: msg`The server couldn’t continue`,
	MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR: msg`The server couldn’t continue`,
	MEDIA_USAGE_ACTIVATION_FAILED: msg`Setup couldn’t finish`,
};
const FALLBACK_ERROR_MESSAGE = msg`Indexing stopped`;

export function mediaUsageErrorMessage(code: string): MessageDescriptor {
	return Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code]! : FALLBACK_ERROR_MESSAGE;
}

export type TrackingDialogMode = "on" | "retry";

export function TrackingDialog({
	mode,
	open,
	pending,
	onClose,
	onConfirm,
}: {
	mode: TrackingDialogMode;
	open: boolean;
	pending: boolean;
	onClose: () => void;
	onConfirm: () => void;
}) {
	const { t } = useLingui();
	const retry = mode === "retry";
	const [drainAcknowledged, setDrainAcknowledged] = React.useState(false);
	React.useEffect(() => {
		if (!open) setDrainAcknowledged(false);
	}, [open]);
	const confirm = () => {
		if (!drainAcknowledged || pending) return;
		onConfirm();
	};
	return (
		<ConfirmDialog
			open={open}
			onClose={onClose}
			title={retry ? t`Retry setup?` : t`Turn on media usage tracking?`}
			description={
				retry
					? t`EmDash will continue setup and resume scanning existing content.`
					: t`EmDash will scan existing content to show where media is used.`
			}
			confirmLabel={retry ? t`Retry setup` : t`Turn on`}
			pendingLabel={retry ? t`Retrying…` : t`Turning on…`}
			variant="primary"
			confirmDisabled={!drainAcknowledged}
			isPending={pending}
			error={null}
			onConfirm={confirm}
		>
			<div className="grid gap-4 text-sm">
				<div className="grid gap-1.5">
					<p className="font-medium">{t`Before you continue:`}</p>
					<ul className="list-disc space-y-1 ps-5 leading-5 text-kumo-subtle">
						<li>{t`Finish any current edits.`}</li>
						<li>{t`Pause other tools that update content.`}</li>
						<li>{t`Wait for updates already in progress to finish.`}</li>
					</ul>
				</div>
				<p className="leading-5 text-kumo-subtle">
					{t`Keep this page open until setup finishes. If you leave, return to continue where it stopped.`}
				</p>
				<Checkbox
					checked={drainAcknowledged}
					onCheckedChange={setDrainAcknowledged}
					disabled={pending}
					label={t`I’ve completed these steps and understand tracking can’t be turned off.`}
				/>
			</div>
		</ConfirmDialog>
	);
}

/** A stored error, with the ID logged alongside it when there is one. */
export interface MediaUsageDisplayError extends MediaUsageCollectionError {
	errorId: string | null;
	/** Error class and driver code, such as `D1_ERROR`. */
	cause?: string | null;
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
						{error.retryAt ? (
							<>
								<dt className="text-kumo-subtle">{t`Next retry`}</dt>
								<dd>
									<bdi>
										{formatDate(error.retryAt, i18n.locale, { hour: "numeric", minute: "2-digit" })}
									</bdi>
								</dd>
							</>
						) : null}
						<dt className="text-kumo-subtle">{t`Code`}</dt>
						<dd className="font-mono text-xs leading-5 wrap-anywhere">{error.code}</dd>
						{error.cause ? (
							<>
								<dt className="text-kumo-subtle">{t`Cause`}</dt>
								<dd className="font-mono text-xs leading-5 wrap-anywhere">{error.cause}</dd>
							</>
						) : null}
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
