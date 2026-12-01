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
	fetchMediaUsageActivationStatus,
	fetchMediaUsageProgress,
	fetchMediaUsageStatus,
	reindexMediaUsageCollection,
	retryMediaUsageCollection,
	retryMediaUsageDeletion,
	turnOffMediaUsage,
	type MediaUsageCollectionError,
	type MediaUsageDeletedCollectionStatus,
	type MediaUsageProgress,
	type MediaUsageProgressAdvanceResponse,
	type MediaUsageStatus,
} from "../../lib/api/media-usage-activation.js";
import { getCollectionNavIcon } from "../admin-navigation-icons.js";
import {
	collectionFraction,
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
		refetchInterval: (query) =>
			query.state.data?.collections.some((collection) => collection.state !== "ready")
				? 2500
				: false,
	});
	const manifestQuery = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
		enabled: isAdmin,
	});
	const toastManager = useKumoToastManager();
	const [turnOffOpen, setTurnOffOpen] = React.useState(false);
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
	const turnOffMutation = useMutation({
		mutationFn: turnOffMediaUsage,
		onSuccess: (nextActivation) => {
			queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, nextActivation);
			queryClient.removeQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
			queryClient.removeQueries({ queryKey: MEDIA_USAGE_PROGRESS_QUERY_KEY });
			setProgress(undefined);
			setProgressRequestError(false);
			setTurnOffOpen(false);
			setResumeToken((current) => current + 1);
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
	/** Show a failed progress request; resolves true when work remains and is worth retrying. */
	const reconcileProgressFailure = React.useCallback(
		async (caught: unknown): Promise<boolean> => {
			if (handleProgressAccessError(caught)) return false;
			setProgressErrorId(
				caught instanceof MediaUsageActivationRequestError ? caught.errorId : null,
			);
			try {
				const activation = await fetchMediaUsageActivationStatus();
				if (!mountedRef.current) return false;
				queryClient.setQueryData(MEDIA_USAGE_ACTIVATION_QUERY_KEY, activation);
				let storedProgress: MediaUsageProgress | undefined;
				if (activation.state === "active") {
					storedProgress = await readProgress();
					if (!mountedRef.current) return false;
				}
				setProgress(storedProgress);
				const unfinished =
					activation.state === "deactivating" ||
					(activation.state === "activating" && activation.lastErrorCode === null) ||
					storedProgress?.status === "indexing";
				setProgressRequestError(unfinished);
				if (unfinished)
					void queryClient.invalidateQueries({ queryKey: MEDIA_USAGE_STATUS_QUERY_KEY });
				return unfinished;
			} catch (error) {
				if (!mountedRef.current || handleProgressAccessError(error)) return false;
				setProgressRequestError(true);
				return false;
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
					if (cancelled) return;
					// Try again later while work remains, as the scheduled run does.
					if (!(await reconcileProgressFailure(error)) || cancelled) return;
					delayMs = 30_000;
					continue;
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
			return advanceMediaUsageActivation();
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
					: activation.state === "deactivating"
						? "turning_off"
						: activation.state === "activating"
							? "setting_up"
							: progress?.status === "needs_attention" || failedRow || failedDeletion
								? "attention"
								: progress?.status === "ready" || (progress === undefined && allReady)
									? "ready"
									: "indexing";
	const entries = rows.reduce((sum, row) => sum + row.status.entries, 0);
	const indexed = rows.reduce(
		(sum, row) => sum + Math.round(collectionFraction(row.status) * row.status.entries),
		0,
	);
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
						? activation.state === "deactivating"
							? t`Turning off couldn’t finish.`
							: activation.state === "activating"
								? t`Setup couldn’t continue.`
								: t`The last step couldn’t finish.`
						: progress?.status === "needs_attention"
							? t`Some entries couldn’t be indexed.`
							: null;
	const stepFailureTitle = storedFailure
		? t`Setup couldn’t finish`
		: activation.state === "deactivating"
			? t`Turning off couldn’t finish`
			: activation.state === "activating"
				? t`Setup couldn’t continue`
				: t`The last step couldn’t finish`;

	const report = (lines: Array<[string, string]>) =>
		[t`Media usage tracking`, ...lines.map(([label, value]) => `${label}: ${value}`)].join("\n");
	const errorLines = (
		error: MediaUsageCollectionError & { errorId?: string | null },
	): Array<[string, string]> => [
		[t`Code`, error.code],
		[t`When`, error.occurredAt],
		[t`Next retry`, error.retryAt ?? "—"],
		[t`Error ID`, error.errorId ?? "—"],
	];
	const collectionReport = (row: MediaUsageCollectionRow) =>
		report([
			[t`Collection`, `${row.label} (${row.status.slug})`],
			[t`Status`, row.status.state],
			[
				t`Entries indexed`,
				`${Math.round(collectionFraction(row.status) * row.status.entries)} / ${row.status.entries}`,
			],
			...(row.status.error ? errorLines(row.status.error) : []),
		]);
	const deletionReport = (row: MediaUsageDeletedCollectionStatus) =>
		report([
			[t`Deleted collection`, row.slug],
			[t`Status`, row.state],
			...(row.error ? errorLines(row.error) : []),
		]);
	const copyReport = (text: string) => {
		void navigator.clipboard?.writeText(text).then(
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
				retriesAutomatically: progressRequestError,
			}
		: progressErrorAt
			? {
					code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
					occurredAt: progressErrorAt,
					retryAt: null,
					errorId: progressErrorId,
					retriesAutomatically: true,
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
	const turnOffError = turnOffMutation.error;
	const turnOffErrorMessage = !turnOffError
		? null
		: !isActivationError(turnOffError, "busy")
			? t`Couldn’t turn tracking off. Try again.`
			: turnOffError instanceof MediaUsageActivationRequestError &&
				  turnOffError.reason === "collection_cleanup_failed"
				? t`Cleanup after deleting a collection couldn’t finish. Retry it, then turn tracking off.`
				: t`Tracking can’t be turned off while setup or a cleanup is still running. Try again in a minute.`;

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
				tracking={activation.state !== "expanded" && activation.state !== "deactivating"}
				trackingDisabled={
					activationReadError ||
					advanceMutation.isPending ||
					turnOffMutation.isPending ||
					activation.state === "deactivating" ||
					(activation.state === "activating" && !storedFailure)
				}
				onTrackingChange={(checked) => {
					if (storedFailure || (checked && canMutate)) setDialogOpen(true);
					else if (!checked && activation.state === "active") setTurnOffOpen(true);
				}}
				onRetry={retryMutation.isPending ? undefined : () => retry(attentionTarget)}
				onShowDetails={attentionTarget ? () => setErrorTarget(attentionTarget) : undefined}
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
				error={null}
				onClose={() => setDialogOpen(false)}
				onConfirm={submit}
			/>
			<TrackingDialog
				mode="off"
				open={turnOffOpen}
				pending={turnOffMutation.isPending}
				error={turnOffErrorMessage ? new Error(turnOffErrorMessage) : null}
				onClose={() => setTurnOffOpen(false)}
				onConfirm={() => turnOffMutation.mutate()}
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

function isActivationError(error: unknown, kind: MediaUsageActivationRequestError["kind"]) {
	return error instanceof MediaUsageActivationRequestError && error.kind === kind;
}
