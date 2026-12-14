import { Button, Checkbox, Input, useKumoToastManager } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import * as React from "react";

import { ApiResponseError } from "../../lib/api/client.js";
import { invalidateCache, type CacheInvalidateResult } from "../../lib/api/index.js";
import { isolate } from "../../lib/utils.js";
import { ConfirmDialog } from "../ConfirmDialog.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

function validatePathInput(raw: string): "empty" | "leading-slash" | "query-or-hash" | null {
	const value = raw.trim();
	if (!value) return "empty";
	if (!value.startsWith("/") || value.startsWith("//")) return "leading-slash";
	if (value.includes("?") || value.includes("#")) return "query-or-hash";
	return null;
}

class PartialAllTagError extends Error {
	constructor(
		readonly causeError: unknown,
		readonly step1ClearedAnyCache = true,
	) {
		super("Partial cache refresh failure");
	}
}

function getPartialFailureCount(error: unknown): number | null {
	if (!(error instanceof ApiResponseError) || error.code !== "CACHE_INVALIDATE_FAILED") {
		return null;
	}
	const details = error.details;
	if (!details || typeof details !== "object" || Array.isArray(details)) {
		return null;
	}
	if (
		details.partial === true &&
		typeof details.completedPurges === "number" &&
		Number.isInteger(details.completedPurges) &&
		details.completedPurges > 0
	) {
		return details.completedPurges;
	}
	return null;
}

interface RefreshAllOutcome {
	result: CacheInvalidateResult;
	onlyAllTagRetried: boolean;
}

export function CacheSettings() {
	const { t } = useLingui();
	const toastManager = useKumoToastManager();

	const [confirmAllOpen, setConfirmAllOpen] = React.useState(false);
	const [includeAllTag, setIncludeAllTag] = React.useState(false);
	const [allTagRetryOnly, setAllTagRetryOnly] = React.useState(false);
	const [pathValue, setPathValue] = React.useState("");
	const [pathError, setPathError] = React.useState<string | null>(null);
	const pathInputId = React.useId();
	const pathErrorId = React.useId();

	const formatCacheError = React.useCallback(
		(error: unknown): string => {
			if (error instanceof PartialAllTagError) {
				if (!error.step1ClearedAnyCache) {
					return t`No cache was configured to clear, and refreshing pages tagged "all" failed. Try again to retry only the "all" tag.`;
				}
				return t`EmDash content and chrome caches were refreshed, but refreshing pages tagged "all" failed. Try again to retry only the "all" tag.`;
			}
			if (error instanceof ApiResponseError) {
				switch (error.code) {
					case "FORBIDDEN":
					case "UNAUTHORIZED":
						return t`You do not have permission to invalidate the cache.`;
					case "VALIDATION_ERROR":
						return t`The cache invalidation request was rejected. Check the target and purge limits.`;
					case "CACHE_INVALIDATE_FAILED": {
						const completedPurges = getPartialFailureCount(error);
						if (completedPurges !== null) {
							return plural(completedPurges, {
								one: "Cache invalidation failed after # purge request already completed. Earlier purges remain cleared; avoid repeating broad refreshes unless needed.",
								other:
									"Cache invalidation failed after # purge requests already completed. Earlier purges remain cleared; avoid repeating broad refreshes unless needed.",
							});
						}
						return t`The cache invalidation request failed.`;
					}
					default:
						return t`The cache invalidation request failed.`;
				}
			}
			return t`The cache invalidation request failed.`;
		},
		[t],
	);

	const refreshAllMutation = useMutation({
		mutationFn: async (params: {
			alsoRefreshAllTag: boolean;
			retryAllTagOnly: boolean;
		}): Promise<RefreshAllOutcome> => {
			try {
				if (params.retryAllTagOnly) {
					const tagResult = await invalidateCache({ tags: ["all"] });
					return { result: tagResult, onlyAllTagRetried: true };
				}
				const allResult = await invalidateCache({ all: true });
				if (!params.alsoRefreshAllTag) {
					return { result: allResult, onlyAllTagRetried: false };
				}
				try {
					const tagResult = await invalidateCache({ tags: ["all"] });
					return {
						result: {
							routeCache:
								allResult.routeCache === "invalidated" || tagResult.routeCache === "invalidated"
									? "invalidated"
									: "not_configured",
							objectCache: allResult.objectCache,
							tags: [...new Set([...allResult.tags, ...tagResult.tags])],
							paths: [...new Set([...allResult.paths, ...tagResult.paths])],
						},
						onlyAllTagRetried: false,
					};
				} catch (error) {
					setAllTagRetryOnly(true);
					const step1ClearedAnyCache =
						allResult.routeCache !== "not_configured" || allResult.objectCache === "invalidated";
					throw new PartialAllTagError(error, step1ClearedAnyCache);
				}
			} catch (error) {
				throw new Error(formatCacheError(error), { cause: error });
			}
		},
		onSuccess: ({ result, onlyAllTagRetried }) => {
			setConfirmAllOpen(false);
			setIncludeAllTag(false);
			setAllTagRetryOnly(false);

			if (result.routeCache !== "invalidated" && result.objectCache !== "invalidated") {
				toastManager.add({
					title: onlyAllTagRetried
						? t`Route caching is not configured on this site`
						: t`Caching is not configured on this site`,
					variant: "default",
					timeout: 4000,
				});
				return;
			}
			if (onlyAllTagRetried) {
				toastManager.add({
					title: t`Refreshed pages tagged "all"`,
					variant: "success",
					timeout: 3000,
				});
				return;
			}
			if (result.routeCache !== "invalidated" && result.objectCache === "invalidated") {
				toastManager.add({
					title: t`Object cache refreshed`,
					variant: "success",
					timeout: 3000,
				});
				return;
			}
			toastManager.add({
				title: t`EmDash caches refreshed`,
				variant: "success",
				timeout: 3000,
			});
		},
	});

	const refreshPathMutation = useMutation({
		mutationFn: (path: string) => invalidateCache({ paths: [path] }),
		onSuccess: (result, submittedPath) => {
			setPathValue("");
			setPathError(null);
			const isolatedPath = isolate(submittedPath);
			if (result.routeCache !== "invalidated") {
				toastManager.add({
					title: t`Route caching is not configured on this site`,
					variant: "default",
					timeout: 4000,
				});
				return;
			}
			toastManager.add({
				title: t`Refreshed ${isolatedPath}`,
				variant: "success",
				timeout: 3000,
			});
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to refresh path`,
				description: formatCacheError(error),
				variant: "error",
				timeout: 5000,
			});
		},
	});

	const handlePathSubmit = (event: React.FormEvent) => {
		event.preventDefault();
		const trimmed = pathValue.trim();
		const issue = validatePathInput(trimmed);
		if (issue === "empty") {
			setPathError(t`Enter a path starting with /.`);
			return;
		}
		if (issue === "leading-slash") {
			setPathError(t`Path must start with a single / (for example /blog).`);
			return;
		}
		if (issue === "query-or-hash") {
			setPathError(t`Path cannot include a query string or fragment.`);
			return;
		}
		setPathError(null);
		refreshPathMutation.mutate(trimmed);
	};

	const handleCloseConfirmAll = () => {
		if (refreshAllMutation.isPending) return;
		setConfirmAllOpen(false);
		setIncludeAllTag(false);
		setAllTagRetryOnly(false);
	};

	const openConfirmTrigger = (
		<Button
			variant="secondary"
			onClick={() => {
				refreshAllMutation.reset();
				setAllTagRetryOnly(false);
				setConfirmAllOpen(true);
			}}
		>
			{t`Refresh all pages`}
		</Button>
	);

	return (
		<SettingsFrame
			title={t`Cache`}
			description={t`Manually refresh cached pages after changes made outside EmDash.`}
		>
			<div className="grid gap-8">
				<SettingsSection
					title={t`Refresh all pages`}
					description={t`Invalidate every collection, site setting, menu, taxonomy, and widget area cache.`}
				>
					<SettingRow>
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<p className="max-w-xl text-sm leading-5 text-pretty text-kumo-subtle">
								{t`Saving content in EmDash already refreshes affected pages automatically. Use this after external database updates, migrations, or failed purges.`}
							</p>
							<div className="shrink-0">
								<ConfirmDialog
									open={confirmAllOpen}
									onClose={handleCloseConfirmAll}
									trigger={openConfirmTrigger}
									title={t`Refresh all cached pages?`}
									description={t`This clears EmDash content and chrome caches across the site and counts against your cache provider's purge rate limit.`}
									confirmLabel={allTagRetryOnly ? t`Retry "all" tag` : t`Refresh all pages`}
									pendingLabel={t`Refreshing…`}
									variant="primary"
									isPending={refreshAllMutation.isPending}
									error={refreshAllMutation.error}
									onConfirm={() =>
										refreshAllMutation.mutate({
											alsoRefreshAllTag: includeAllTag,
											retryAllTagOnly: allTagRetryOnly,
										})
									}
								>
									<div className="pt-1">
										<Checkbox
											checked={includeAllTag}
											onCheckedChange={setIncludeAllTag}
											disabled={refreshAllMutation.isPending || allTagRetryOnly}
											label={
												<Trans>
													Also refresh pages tagged <code>all</code>
												</Trans>
											}
										/>
										<p className="mt-1.5 ps-6 text-xs leading-4 text-pretty text-kumo-subtle">
											{t`Enable this if your route cache rules add the "all" tag to every page.`}
										</p>
									</div>
								</ConfirmDialog>
							</div>
						</div>
					</SettingRow>
				</SettingsSection>

				<SettingsSection
					title={t`Refresh a path`}
					description={t`Invalidate one exact URL path (both with and without a trailing slash).`}
				>
					<SettingRow>
						<form
							onSubmit={handlePathSubmit}
							noValidate
							className="flex flex-col gap-3 sm:flex-row sm:items-start"
						>
							<div className="min-w-0 flex-1">
								<Input
									id={pathInputId}
									type="text"
									dir="ltr"
									aria-label={t`Page path`}
									value={pathValue}
									onChange={(event) => {
										setPathValue(event.target.value);
										if (pathError) setPathError(null);
									}}
									placeholder="/blog"
									aria-invalid={pathError ? true : undefined}
									aria-describedby={pathError ? pathErrorId : undefined}
									disabled={refreshPathMutation.isPending}
									className="w-full font-mono"
								/>
								{pathError ? (
									<p id={pathErrorId} role="alert" className="mt-1.5 text-sm text-kumo-danger">
										{pathError}
									</p>
								) : null}
							</div>
							<div className="shrink-0">
								<Button
									type="submit"
									variant="primary"
									loading={refreshPathMutation.isPending}
									disabled={refreshPathMutation.isPending}
								>
									{refreshPathMutation.isPending ? t`Refreshing…` : t`Refresh path`}
								</Button>
							</div>
						</form>
					</SettingRow>
				</SettingsSection>
			</div>
		</SettingsFrame>
	);
}
