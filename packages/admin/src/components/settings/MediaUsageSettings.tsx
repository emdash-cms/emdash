import { Banner, Button, Loader, useKumoToastManager } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { fetchManifest } from "../../lib/api/client.js";
import { useCurrentUser } from "../../lib/api/current-user.js";
import {
	MEDIA_USAGE_ACTIVATION_QUERY_KEY,
	MEDIA_USAGE_PROGRESS_QUERY_KEY,
	MEDIA_USAGE_STATUS_QUERY_KEY,
	MediaUsageActivationRequestError,
	advanceMediaUsageActivation,
	advanceMediaUsageProgress,
	fetchFailedMediaUsageWork,
	fetchMediaUsageActivationStatus,
	fetchMediaUsageProgress,
	fetchMediaUsageStatus,
	reindexMediaUsageCollection,
	retryMediaUsageCollection,
	retryMediaUsageDeletion,
	type MediaUsageActivationStatus,
	type MediaUsageCollectionError,
	type MediaUsageCollectionStatus,
	type MediaUsageDeletedCollectionStatus,
	type MediaUsageFailedWork,
	type MediaUsageProgress,
	type MediaUsageProgressAdvanceResponse,
	type MediaUsageStatus,
} from "../../lib/api/media-usage-activation.js";
import { getCollectionNavIcon } from "../admin-navigation-icons.js";
import {
	buildMediaUsageDebugReport,
	DEBUG_REPORT_FAILED_ENTRY_LIMIT,
} from "./media-usage/debug-report.js";
import {
	MediaUsageCollectionTable,
	type MediaUsageCollectionRow,
} from "./media-usage/MediaUsageCollectionTable.js";
import {
	ErrorDetailsDialog,
	TrackingDialog,
	type MediaUsageDisplayError,
	type MediaUsageErrorDetails,
} from "./media-usage/MediaUsageDialogs.js";
import {
	MediaUsageOverview,
	type MediaUsageOverallState,
} from "./media-usage/MediaUsageOverview.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

const ROLE_ADMIN = 50;
/** How often the status refreshes while setup, indexing or cleanup is running. */
const LIVE_STATUS_INTERVAL_MS = 1000;
/** Every status read counts each collection's entries, so back off while it keeps failing. */
const FAILED_STATUS_INTERVAL_MS = 10_000;

/**
 * Whether anything is advancing on its own. A failed step or collection waits for an admin, so the
 * status only refreshes after their action or when the window regains focus.
 */
function isStatusLive(
	data: MediaUsageStatus | undefined,
	activationState: MediaUsageActivationStatus["state"] | undefined,
	progressStatus: MediaUsageProgress["status"] | undefined,
): boolean {
	if (!data || data.lastFailure !== null) return false;
	if (activationState === "activating" || progressStatus === "indexing") return true;
	if (data.deletedCollections.some((deletion) => deletion.state === "cleaning")) return true;
	return (
		progressStatus === undefined &&
		data.collections.some(
			(collection) => collection.state === "indexing" || collection.state === "waiting",
		)
	);
}

function indexedEntries(status: MediaUsageCollectionStatus): number {
	return status.state === "ready" ? status.entries : status.indexed;
}

type Notice = "unconfirmed" | "version" | "validation" | "denied" | null;

export function MediaUsageSettings() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const { data: currentUser, isLoading: userLoading } = useCurrentUser();
	const isAdmin = !!currentUser && currentUser.role >= ROLE_ADMIN;
	const [dialogOpen, setDialogOpen] = React.useState(false);
	const [notice, setNotice] = React.useState<Notice>(null);
	const [pageVisible, setPageVisible] = React.useState(
		() => typeof document === "undefined" || document.visibilityState !== "hidden",
	);
	const [progress, setProgress] = React.useState<MediaUsageProgress | undefined>(() =>
		queryClient.getQueryData(MEDIA_USAGE_PROGRESS_QUERY_KEY),
	);
	const [progressRequestError, setProgressRequestError] = React.useState(false);
	const [progressErrorId, setProgressErrorId] = React.useState<string | null>(null);
	const [resumeToken, setResumeToken] = React.useState(0);
	const submittingRef = React.useRef(false);
	const forceProgressRef = React.useRef(false);
	const progressRequestRef = React.useRef<Promise<MediaUsageProgressAdvanceResponse> | null>(null);
	const mountedRef = React.useRef(true);
	const pageVisibleRef = React.useRef(pageVisible);
	const focusAfterActionRef = React.useRef(false);
	const stateHeadingRef = React.useRef<HTMLHeadingElement>(null);
	const wasHiddenRef = React.useRef(false);
	React.useEffect(() => {
		mountedRef.current = true;
		pageVisibleRef.current = document.visibilityState !== "hidden";
		return () => {
			mountedRef.current = false;
			pageVisibleRef.current = false;
		};
	}, []);

	const activationQuery = useQuery({
		queryKey: MEDIA_USAGE_ACTIVATION_QUERY_KEY,
		queryFn: fetchMediaUsageActivationStatus,
		enabled: isAdmin,
		retry: false,
		refetchOnMount: "always",
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
	const activationState = activationQuery.data?.state;
	const trackingActive = activationState === "active";
	const statusQuery = useQuery({
		queryKey: MEDIA_USAGE_STATUS_QUERY_KEY,
		queryFn: fetchMediaUsageStatus,
		enabled: isAdmin && activationState !== undefined && activationState !== "expanded",
		retry: false,
		refetchOnWindowFocus: true,
		refetchInterval: (query) => {
			if (query.state.status === "error") return FAILED_STATUS_INTERVAL_MS;
			return isStatusLive(query.state.data, activationState, progress?.status)
				? LIVE_STATUS_INTERVAL_MS
				: false;
		},
	});
	const manifestQuery = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
		enabled: isAdmin,
	});
	const toastManager = useKumoToastManager();
	const [errorTarget, setErrorTarget] = React.useState<ErrorTarget | null>(null);
	const [progressErrorAt, setProgressErrorAt] = React.useState<string | null>(null);
	React.useEffect(() => {
		setProgressErrorAt(progressRequestError ? new Date().toISOString() : null);
	}, [progressRequestError]);
	const progressSummary = progress
		? `${progress.status}:${progress.readyCollections}/${progress.totalCollections}`
		: null;
	React.useEffect(() => {
		if (!activationState || activationState === "expanded") return;
		void queryClient.invalidateQueries(
			{ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY },
			{ cancelRefetch: false },
		);
	}, [activationState, progressSummary, queryClient]);
	const reindexMutation = useMutation({
		mutationFn: (row: MediaUsageCollectionRow) => reindexMediaUsageCollection(row.status.slug),
		onSuccess: (_result, row) => {
			toastManager.add({ title: t`Re-indexing ${row.label}`, variant: "success", timeout: 3000 });
			void queryClient.invalidateQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
			setResumeToken((current) => current + 1);
		},
		onError: (_error, row) => {
			toastManager.add({
				title: t`Couldn’t re-index ${row.label}`,
				variant: "error",
				timeout: 5000,
			});
		},
	});
	const retryMutation = useMutation({
		mutationFn: (target: RetryTarget) =>
			target.kind === "collection"
				? retryMediaUsageCollection(target.slug)
				: retryMediaUsageDeletion(target.collectionId),
		onSuccess: () => {
			setErrorTarget(null);
			setProgressRequestError(false);
			void queryClient.invalidateQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
			setResumeToken((current) => current + 1);
		},
		onError: () => {
			toastManager.add({ title: t`Couldn’t retry`, variant: "error", timeout: 5000 });
		},
	});
	const closeDialog = React.useCallback(() => {
		setDialogOpen(false);
	}, []);
	const refreshStatus = React.useCallback(
		async (uncertain = false) => {
			if (submittingRef.current) return;
			if (uncertain) {
				setNotice("unconfirmed");
				closeDialog();
			}
			const result = await activationQuery.refetch({ cancelRefetch: false });
			if (!result.isSuccess) return;
			setResumeToken((current) => current + 1);
			setNotice((current) => (current === "validation" || current === "version" ? current : null));
		},
		[activationQuery, closeDialog],
	);
	const handleProgressAccessError = React.useCallback((caught: unknown): boolean => {
		if (!(caught instanceof MediaUsageActivationRequestError)) return false;
		const nextNotice = caught.kind === "version_mismatch" ? "version" : caught.kind;
		if (nextNotice !== "denied" && nextNotice !== "validation" && nextNotice !== "version")
			return false;
		setNotice(nextNotice);
		return true;
	}, []);
	const readProgress = React.useCallback(
		() =>
			queryClient.fetchQuery({
				queryKey: MEDIA_USAGE_PROGRESS_QUERY_KEY,
				queryFn: fetchMediaUsageProgress,
				retry: false,
				staleTime: 0,
			}),
		[queryClient],
	);
	const reconcileProgressFailure = React.useCallback(
		async (caught: unknown) => {
			if (handleProgressAccessError(caught)) return;
			setProgressErrorId(
				caught instanceof MediaUsageActivationRequestError ? caught.errorId : null,
			);
			try {
				const activation = await fetchMediaUsageActivationStatus();
				if (!mountedRef.current) return;
				queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, activation);
				let storedProgress: MediaUsageProgress | undefined;
				if (activation.state === "active") {
					storedProgress = await readProgress();
					if (!mountedRef.current) return;
				}
				setProgress(storedProgress);
				const unfinished =
					(activation.state === "activating" && activation.lastErrorCode === null) ||
					storedProgress?.status === "indexing";
				setProgressRequestError(unfinished);
				if (unfinished)
					void queryClient.invalidateQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
			} catch (error) {
				if (!mountedRef.current || handleProgressAccessError(error)) return;
				setProgressRequestError(true);
			}
		},
		[handleProgressAccessError, queryClient, readProgress],
	);
	const requestProgress = React.useCallback(() => {
		if (progressRequestRef.current) return progressRequestRef.current;
		const request = advanceMediaUsageProgress().finally(() => {
			if (progressRequestRef.current === request) progressRequestRef.current = null;
		});
		progressRequestRef.current = request;
		return request;
	}, []);
	const canDriveProgress =
		activationQuery.data !== undefined &&
		activationQuery.data.state !== "expanded" &&
		activationQuery.data.lastErrorCode === null;

	React.useEffect(() => {
		if (
			!isAdmin ||
			!pageVisible ||
			activationQuery.isFetching ||
			activationQuery.isError ||
			!canDriveProgress
		)
			return;
		let cancelled = false;
		let timer: number | undefined;
		let finishWait: (() => void) | undefined;
		const wait = (delayMs: 30_000) =>
			new Promise<void>((resolve) => {
				finishWait = () => {
					timer = undefined;
					finishWait = undefined;
					resolve();
				};
				timer = window.setTimeout(finishWait, delayMs);
			});
		void (async () => {
			if (activationQuery.data?.state === "active") {
				let storedProgress: MediaUsageProgress;
				try {
					storedProgress = await readProgress();
				} catch (error) {
					if (!cancelled) await reconcileProgressFailure(error);
					return;
				}
				if (cancelled || !mountedRef.current) return;
				setProgress(storedProgress);
				setProgressRequestError(false);
				const forced = forceProgressRef.current;
				forceProgressRef.current = false;
				if (storedProgress.status !== "indexing" && !forced) return;
			}
			let delayMs: 0 | 30_000 = 0;
			for (;;) {
				if (delayMs === 30_000) await wait(delayMs);
				if (cancelled || !pageVisibleRef.current) return;
				let result: MediaUsageProgressAdvanceResponse;
				try {
					result = await requestProgress();
				} catch (error) {
					if (!cancelled) await reconcileProgressFailure(error);
					return;
				}
				queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, result.activation);
				if (result.progress)
					queryClient.setQueryData(MEDIA_USAGE_PROGRESS_QUERY_KEY, result.progress);
				if (cancelled || !mountedRef.current) return;
				setProgress(result.progress ?? undefined);
				setProgressRequestError(false);
				// A step that succeeds clears the server's stored failure.
				if (queryClient.getQueryData<MediaUsageStatus>(MEDIA_USAGE_STATUS_QUERY_KEY)?.lastFailure) {
					void queryClient.invalidateQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
				}
				const storedFailure =
					result.activation.state === "activating" && result.activation.lastErrorCode !== null;
				if (
					storedFailure ||
					result.progress?.status === "needs_attention" ||
					result.nextRequestInMs === null
				)
					return;
				delayMs = result.nextRequestInMs;
			}
		})();
		return () => {
			cancelled = true;
			if (timer !== undefined) window.clearTimeout(timer);
			finishWait?.();
		};
	}, [
		activationQuery.isError,
		activationQuery.isFetching,
		canDriveProgress,
		isAdmin,
		pageVisible,
		queryClient,
		readProgress,
		reconcileProgressFailure,
		requestProgress,
		resumeToken,
	]);

	React.useEffect(() => {
		if (!isAdmin) return;
		const visibilityChanged = () => {
			const visible = document.visibilityState !== "hidden";
			pageVisibleRef.current = visible;
			setPageVisible(visible);
			if (!visible) {
				wasHiddenRef.current = true;
				if (!submittingRef.current) closeDialog();
				return;
			}
			if (!wasHiddenRef.current) return;
			wasHiddenRef.current = false;
			void (async () => {
				const result = await activationQuery.refetch({ cancelRefetch: false });
				if (mountedRef.current && result.isSuccess) {
					if (submittingRef.current && result.data.state !== "expanded") closeDialog();
					setResumeToken((current) => current + 1);
				}
			})();
		};
		document.addEventListener("visibilitychange", visibilityChanged);
		return () => {
			document.removeEventListener("visibilitychange", visibilityChanged);
		};
	}, [activationQuery, closeDialog, isAdmin]);

	const advanceMutation = useMutation({
		mutationFn: async () => {
			await queryClient.cancelQueries({ queryKey: MEDIA_USAGE_ACTIVATION_QUERY_KEY });
			return advanceMediaUsageActivation({ writersDrained: true });
		},
		retry: false,
		onSuccess: (result) => {
			queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, result.activation);
			setResumeToken((current) => current + 1);
			setNotice(null);
			closeDialog();
		},
		onError: (caught) => {
			submittingRef.current = false;
			void handleAdvanceError(caught);
		},
		onSettled: () => {
			submittingRef.current = false;
		},
	});

	const handleAdvanceError = async (caught: unknown) => {
		const error =
			caught instanceof MediaUsageActivationRequestError
				? caught
				: new MediaUsageActivationRequestError("unknown", null);
		closeDialog();
		if (error.kind === "denied") return setNotice("denied");
		if (error.kind === "version_mismatch") return setNotice("version");
		if (error.kind === "validation") return setNotice("validation");
		await refreshStatus(true);
	};

	const activation = activationQuery.data;
	React.useEffect(() => {
		const heading = stateHeadingRef.current;
		if (
			!focusAfterActionRef.current ||
			!pageVisible ||
			dialogOpen ||
			advanceMutation.isPending ||
			!activation ||
			!heading
		)
			return;
		focusAfterActionRef.current = false;
		heading.focus();
	}, [activation, advanceMutation.isPending, dialogOpen, pageVisible]);

	const title = t`Media usage tracking`;
	const description = t`Track where media is used across your content.`;
	if (userLoading) return <LoadingPage title={title} description={description} />;
	if (!isAdmin || isActivationError(activationQuery.error, "denied") || notice === "denied") {
		return (
			<MessagePage
				title={t`Access denied`}
				description={t`You need Admin permissions to manage media usage tracking.`}
				message={t`Ask an administrator to complete this setup.`}
			/>
		);
	}
	if (isActivationError(activationQuery.error, "version_mismatch") || notice === "version") {
		return (
			<MessagePage
				title={title}
				description={description}
				message={t`Keep editing paused and deploy a compatible EmDash version before continuing.`}
			/>
		);
	}
	if (notice === "validation") {
		return (
			<MessagePage
				title={title}
				description={description}
				message={t`Reload after updating EmDash before trying again.`}
			/>
		);
	}
	if (notice === "unconfirmed") {
		return (
			<MessagePage
				title={title}
				description={description}
				message={t`Activation cannot be confirmed. Keep editing paused and refresh the status.`}
				action={
					<Button size="sm" variant="secondary" onClick={() => void refreshStatus()}>
						{t`Refresh status`}
					</Button>
				}
			/>
		);
	}
	const activationReadError = activationQuery.isError || activationQuery.isRefetchError;
	if (activationReadError && !activation) {
		return (
			<MessagePage
				title={title}
				description={description}
				message={t`Couldn’t load media usage tracking settings.`}
				action={
					<Button size="sm" variant="secondary" onClick={() => void refreshStatus()}>
						{t`Try again`}
					</Button>
				}
			/>
		);
	}
	if (activationQuery.isPending || !activation) {
		return <LoadingPage title={title} description={description} />;
	}
	if (
		!activationReadError &&
		activation.state === "active" &&
		progress === undefined &&
		!progressRequestError
	) {
		return <LoadingPage title={title} description={description} />;
	}

	const storedFailure = activation.state === "activating" && activation.lastErrorCode !== null;
	const canMutate = !activationReadError && (activation.state === "expanded" || storedFailure);
	const submit = () => {
		if (submittingRef.current) return;
		submittingRef.current = true;
		focusAfterActionRef.current = true;
		advanceMutation.mutate();
	};
	const resumeProgress = () => {
		setProgressRequestError(false);
		setResumeToken((current) => current + 1);
	};

	const status = statusQuery.data;
	const collectionOrder = Object.keys(manifestQuery.data?.collections ?? {});
	const rows: MediaUsageCollectionRow[] = (status?.collections ?? [])
		.map((collection) => {
			const config = manifestQuery.data?.collections[collection.slug];
			return {
				status: collection,
				label: config?.label ?? collection.slug,
				icon: getCollectionNavIcon(collection.slug, config?.icon),
			};
		})
		.toSorted((a, b) => orderIndex(collectionOrder, a) - orderIndex(collectionOrder, b));
	const deletedRows = status?.deletedCollections ?? [];
	const failedRow = rows.find((row) => row.status.state === "failed");
	const failedDeletion = deletedRows.find((row) => row.state === "failed");
	const lastFailure = status?.lastFailure ?? null;
	const stepFailed = progressRequestError || lastFailure !== null;
	const allReady = rows.length > 0 && rows.every((row) => row.status.state === "ready");
	const overall: MediaUsageOverallState =
		activationReadError || storedFailure
			? "attention"
			: activation.state === "expanded"
				? "off"
				: stepFailed
					? "attention"
					: activation.state === "activating"
						? "setting_up"
						: progress?.status === "needs_attention" || failedRow || failedDeletion
							? "attention"
							: progress?.status === "ready" || (progress === undefined && allReady)
								? "ready"
								: "indexing";
	const entries = rows.reduce((sum, row) => sum + row.status.entries, 0);
	const indexed = rows.reduce((sum, row) => sum + indexedEntries(row.status), 0);
	const readyCollections = status
		? rows.filter((row) => row.status.state === "ready").length
		: (progress?.readyCollections ?? 0);
	const totalCollections = status ? rows.length : (progress?.totalCollections ?? 0);
	const lastCompletedAt = rows.reduce<string | null>(
		(latest, row) =>
			row.status.completedAt && (!latest || row.status.completedAt > latest)
				? row.status.completedAt
				: latest,
		null,
	);
	const attentionDetail = activationReadError
		? t`Couldn’t load the current status.`
		: storedFailure
			? t`Setup couldn’t finish.`
			: failedRow
				? t`${failedRow.label} couldn’t finish indexing.`
				: failedDeletion
					? t`Cleanup after deleting ${failedDeletion.slug} couldn’t finish.`
					: stepFailed
						? activation.state === "activating"
							? t`Setup couldn’t continue.`
							: t`The last step couldn’t finish.`
						: progress?.status === "needs_attention"
							? t`Some entries couldn’t be indexed.`
							: null;
	const stepFailureTitle = storedFailure
		? t`Setup couldn’t finish`
		: activation.state === "activating"
			? t`Setup couldn’t continue`
			: t`The last step couldn’t finish`;

	const report = (lines: Array<[string, string]>) =>
		[t`Media usage tracking`, ...lines.map(([label, value]) => `${label}: ${value}`)].join("\n");
	const errorLines = (
		error: MediaUsageCollectionError & { errorId?: string | null; cause?: string | null },
	): Array<[string, string]> => [
		[t`Code`, error.code],
		[t`When`, error.occurredAt],
		[t`Next retry`, error.retryAt ?? "—"],
		[t`Error ID`, error.errorId ?? "—"],
		...(error.cause ? ([[t`Cause`, error.cause]] as Array<[string, string]>) : []),
	];
	const collectionReport = (row: MediaUsageCollectionRow) =>
		report([
			[t`Collection`, `${row.label} (${row.status.slug})`],
			[t`Status`, row.status.state],
			[t`Entries indexed`, `${indexedEntries(row.status)} / ${row.status.entries}`],
			...(row.status.error ? errorLines(row.status.error) : []),
		]);
	const deletionReport = (row: MediaUsageDeletedCollectionStatus) =>
		report([
			[t`Deleted collection`, row.slug],
			[t`Status`, row.state],
			...(row.error ? errorLines(row.error) : []),
		]);
	const copyReport = (text: string | Promise<string>) => {
		void writeClipboard(text).then(
			() => toastManager.add({ title: t`Copied`, variant: "success", timeout: 2000 }),
			() => toastManager.add({ title: t`Couldn’t copy`, variant: "error", timeout: 4000 }),
		);
	};
	const stepFailure: MediaUsageDisplayError | null = lastFailure
		? {
				code: storedFailure ? "MEDIA_USAGE_ACTIVATION_FAILED" : lastFailure.code,
				occurredAt: lastFailure.occurredAt,
				retryAt: null,
				errorId: lastFailure.errorId,
				cause: lastFailure.cause,
			}
		: progressErrorAt
			? {
					code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
					occurredAt: progressErrorAt,
					retryAt: null,
					errorId: progressErrorId,
				}
			: storedFailure
				? {
						code: "MEDIA_USAGE_ACTIVATION_FAILED",
						occurredAt: activation.updatedAt,
						retryAt: null,
						errorId: null,
					}
				: null;
	const errorRow =
		errorTarget?.kind === "collection"
			? rows.find((row) => row.status.slug === errorTarget.slug)
			: undefined;
	const errorDeletion =
		errorTarget?.kind === "deletion"
			? deletedRows.find((row) => row.collectionId === errorTarget.collectionId)
			: undefined;
	const errorDetails: MediaUsageErrorDetails | null =
		errorRow?.status.error != null
			? {
					title: t`${errorRow.label} couldn’t finish indexing`,
					error: { ...errorRow.status.error, errorId: null },
					report: collectionReport(errorRow),
				}
			: errorDeletion?.error != null
				? {
						title: t`Cleanup after deleting ${errorDeletion.slug} couldn’t finish`,
						error: { ...errorDeletion.error, errorId: null },
						report: deletionReport(errorDeletion),
					}
				: errorTarget?.kind === "step" && stepFailure
					? {
							title: stepFailureTitle,
							error: stepFailure,
							report: report(errorLines(stepFailure)),
						}
					: null;
	const attentionTarget: ErrorTarget | null = failedRow?.status.error
		? { kind: "collection", slug: failedRow.status.slug }
		: failedDeletion?.error
			? { kind: "deletion", collectionId: failedDeletion.collectionId }
			: stepFailure
				? { kind: "step" }
				: null;
	const retryTarget = (target: ErrorTarget | null): RetryTarget | null =>
		target?.kind === "collection"
			? target
			: target?.kind === "deletion"
				? target
				: failedRow
					? { kind: "collection", slug: failedRow.status.slug }
					: failedDeletion
						? { kind: "deletion", collectionId: failedDeletion.collectionId }
						: null;
	const retry = (target: ErrorTarget | null) => {
		if (retryMutation.isPending) return;
		if (activationReadError) return void refreshStatus();
		if (storedFailure) {
			setErrorTarget(null);
			return setDialogOpen(true);
		}
		const next = retryTarget(target);
		if (next) return retryMutation.mutate(next);
		setErrorTarget(null);
		forceProgressRef.current = true;
		resumeProgress();
	};
	const buildDebugReport = async () => {
		const failedEntries: Record<string, MediaUsageFailedWork | { error: string }> = {};
		await Promise.all(
			rows
				.filter((row) => row.status.state === "failed")
				.map(async (row) => {
					try {
						failedEntries[row.status.slug] = await fetchFailedMediaUsageWork(
							row.status.slug,
							DEBUG_REPORT_FAILED_ENTRY_LIMIT,
						);
					} catch (error) {
						failedEntries[row.status.slug] = { error: requestErrorCode(error) };
					}
				}),
		);
		return buildMediaUsageDebugReport({
			generatedAt: new Date().toISOString(),
			emdash: {
				version: manifestQuery.data?.version ?? null,
				commit: manifestQuery.data?.commit ?? null,
				astroVersion: manifestQuery.data?.astroVersion ?? null,
			},
			activation,
			progress: progress ?? null,
			status: status ?? null,
			statusError: statusQuery.isError ? requestErrorCode(statusQuery.error) : null,
			lastRequestError: progressErrorAt
				? {
						code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
						errorId: progressErrorId,
						occurredAt: progressErrorAt,
					}
				: null,
			failedEntries,
			userAgent: typeof navigator === "undefined" ? null : navigator.userAgent,
		});
	};

	return (
		<SettingsFrame title={title} description={description}>
			<MediaUsageOverview
				state={overall}
				indexed={status ? indexed : null}
				entries={status ? entries : null}
				readyCollections={readyCollections}
				totalCollections={totalCollections}
				lastCompletedAt={lastCompletedAt}
				attentionDetail={attentionDetail}
				showStats={activation.state === "active"}
				tracking={activation.state !== "expanded"}
				trackingDisabled={
					activationReadError ||
					advanceMutation.isPending ||
					activation.state === "active" ||
					(activation.state === "activating" && !storedFailure)
				}
				onTrackingChange={(checked) => {
					if (storedFailure || (checked && canMutate)) setDialogOpen(true);
				}}
				onRetry={() => retry(attentionTarget)}
				retrying={retryMutation.isPending}
				onShowDetails={attentionTarget ? () => setErrorTarget(attentionTarget) : undefined}
				onCopyDebugReport={() => copyReport(buildDebugReport())}
				headingRef={stateHeadingRef}
			/>

			{trackingActive ? (
				<MediaUsageCollectionTable
					rows={rows}
					deletedRows={deletedRows}
					loading={statusQuery.isPending}
					loadFailed={statusQuery.isError}
					onReindex={(row) => reindexMutation.mutate(row)}
					onShowError={(row) => setErrorTarget({ kind: "collection", slug: row.status.slug })}
					onCopyDetails={(row) => copyReport(collectionReport(row))}
					onShowDeletionError={(row) =>
						setErrorTarget({ kind: "deletion", collectionId: row.collectionId })
					}
					onRetryDeletion={(row) =>
						retryMutation.mutate({ kind: "deletion", collectionId: row.collectionId })
					}
					onCopyDeletionDetails={(row) => copyReport(deletionReport(row))}
				/>
			) : null}

			<TrackingDialog
				mode={storedFailure ? "retry" : "on"}
				open={dialogOpen}
				pending={advanceMutation.isPending}
				onClose={() => setDialogOpen(false)}
				onConfirm={submit}
			/>
			<ErrorDetailsDialog
				details={errorDetails}
				retryPending={retryMutation.isPending}
				onClose={() => setErrorTarget(null)}
				onRetry={() => retry(errorTarget)}
				onCopyReport={copyReport}
			/>
		</SettingsFrame>
	);
}

type ErrorTarget =
	| { kind: "collection"; slug: string }
	| { kind: "deletion"; collectionId: string }
	| { kind: "step" };
type RetryTarget = Exclude<ErrorTarget, { kind: "step" }>;

function orderIndex(order: readonly string[], row: MediaUsageCollectionRow): number {
	const index = order.indexOf(row.status.slug);
	return index === -1 ? order.length : index;
}

function LoadingPage({ title, description }: { title: string; description: string }) {
	const { t } = useLingui();
	return (
		<SettingsFrame title={title} description={description}>
			<SettingsSection title={t`Status`}>
				<SettingRow>
					<div className="flex items-center gap-2 text-sm text-kumo-subtle" role="status">
						<Loader size="sm" />
						{t`Loading media usage tracking settings…`}
					</div>
				</SettingRow>
			</SettingsSection>
		</SettingsFrame>
	);
}

function MessagePage({
	title,
	description,
	message,
	action,
}: {
	title: string;
	description: string;
	message: string;
	action?: React.ReactNode;
}) {
	const { t } = useLingui();
	return (
		<SettingsFrame title={title} description={description}>
			<SettingsSection title={t`Status`}>
				<SettingRow>
					<Banner variant="error" role="alert" title={message} action={action} />
				</SettingRow>
			</SettingsSection>
		</SettingsFrame>
	);
}

function requestErrorCode(error: unknown): string {
	if (error instanceof MediaUsageActivationRequestError) {
		return error.status === null ? error.kind : `${error.kind} (HTTP ${error.status})`;
	}
	return error instanceof Error ? error.message : String(error);
}

function isActivationError(error: unknown, kind: MediaUsageActivationRequestError["kind"]) {
	return error instanceof MediaUsageActivationRequestError && error.kind === kind;
}

/**
 * Safari only lets a page write to the clipboard during the click itself, so content that is still
 * loading goes in as a promised `ClipboardItem` instead of a later `writeText`.
 */
function writeClipboard(text: string | Promise<string>): Promise<void> {
	const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
	if (!clipboard) return Promise.reject(new Error("Clipboard unavailable"));
	if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && clipboard.write) {
		return clipboard.write([
			new ClipboardItem({
				"text/plain": text.then((value) => new Blob([value], { type: "text/plain" })),
			}),
		]);
	}
	return Promise.resolve(text).then((value) => clipboard.writeText(value));
}
