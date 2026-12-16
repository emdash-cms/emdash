import { Banner, Button, Loader, Select, useKumoToastManager } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LinkBreak } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";

import {
	fetchPreviewLinkSettings,
	fetchSitePreviewLinks,
	revokeAllPreviewLinks,
	revokePreviewLink,
	updatePreviewLinkSettings,
	type PreviewLinkSettings as LifetimeSettings,
	type SitePreviewLink,
} from "../../lib/api";
import { formatTimeUntil, previewLinkLifetimeOptions } from "../../lib/preview-links.js";
import { formatRelativeTime } from "../../lib/utils.js";
import { ConfirmDialog } from "../ConfirmDialog.js";
import { getMutationError } from "../DialogError.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

const SETTINGS_KEY = ["preview-link-settings"];
const SITE_LINKS_KEY = ["preview-links", "site"];

export function PreviewLinkSettings() {
	const { t } = useLingui();
	const toastManager = useKumoToastManager();
	const queryClient = useQueryClient();
	const [pendingTurnOff, setPendingTurnOff] = React.useState<
		{ kind: "one"; link: SitePreviewLink } | { kind: "all" } | null
	>(null);

	const settingsQuery = useQuery({ queryKey: SETTINGS_KEY, queryFn: fetchPreviewLinkSettings });
	const linksQuery = useInfiniteQuery({
		queryKey: SITE_LINKS_KEY,
		queryFn: ({ pageParam }) => fetchSitePreviewLinks(pageParam),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (page) => page.nextCursor,
	});
	const links = linksQuery.data?.pages.flatMap((page) => page.items) ?? [];
	const total = linksQuery.data?.pages[0]?.total ?? 0;

	const refreshLinks = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: SITE_LINKS_KEY }),
			queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }),
			queryClient.invalidateQueries({ queryKey: ["preview-links"] }),
		]);

	const saveMutation = useMutation({
		mutationFn: updatePreviewLinkSettings,
		onSuccess: (saved) => {
			queryClient.setQueryData(SETTINGS_KEY, (current: typeof settingsQuery.data) =>
				current ? { ...current, ...saved } : current,
			);
			toastManager.add({
				title: t`Preview link settings saved`,
				variant: "success",
				timeout: 3000,
			});
		},
		onError: (error) => {
			toastManager.add({
				title: t`Couldn’t save preview link settings`,
				description: getMutationError(error),
				variant: "error",
			});
		},
	});

	const turnOffMutation = useMutation({
		mutationFn: async (pending: NonNullable<typeof pendingTurnOff>) => {
			if (pending.kind === "one") await revokePreviewLink(pending.link.id);
			else await revokeAllPreviewLinks();
		},
		onSuccess: async (_result, pending) => {
			setPendingTurnOff(null);
			await refreshLinks();
			toastManager.add({
				title: pending.kind === "one" ? t`Link turned off` : t`All preview links turned off`,
				variant: "success",
			});
		},
	});

	const save = (next: LifetimeSettings) => {
		if (saveMutation.isPending) return;
		saveMutation.mutate(next);
	};

	const title = t`Preview links`;
	const description = t`Share links let people without an account see a draft. Choose how long they last, and turn off any that are still active.`;

	if (settingsQuery.isPending) {
		return (
			<SettingsFrame title={title} description={description}>
				<div className="flex justify-center py-10" role="status">
					<Loader />
				</div>
			</SettingsFrame>
		);
	}
	if (settingsQuery.isError) {
		return (
			<SettingsFrame title={title} description={description}>
				<Banner
					variant="error"
					title={t`Failed to load preview link settings`}
					description={getMutationError(settingsQuery.error) ?? undefined}
					role="alert"
				/>
			</SettingsFrame>
		);
	}

	const settings = settingsQuery.data;
	const defaultOptions = previewLinkLifetimeOptions(settings.maxLifetime);
	const maxOptions = previewLinkLifetimeOptions();
	const itemsFor = (options: typeof maxOptions) =>
		Object.fromEntries(options.map((option) => [String(option.seconds), t(option.label)]));

	return (
		<SettingsFrame title={title} description={description}>
			<div className="grid gap-8">
				<SettingsSection
					title={t`Link lifetime`}
					description={t`Turning a link off ends access right away, so links can last longer than a sign-in would.`}
				>
					<SettingRow className="grid gap-4 sm:grid-cols-2">
						<Select
							label={t`New links last`}
							description={t`Used by the Preview button and preselected in the Share dialog.`}
							value={String(settings.defaultLifetime)}
							onValueChange={(value) =>
								value !== null &&
								save({ defaultLifetime: Number(value), maxLifetime: settings.maxLifetime })
							}
							items={itemsFor(defaultOptions)}
							disabled={saveMutation.isPending}
						>
							{defaultOptions.map((option) => (
								<Select.Option key={option.seconds} value={String(option.seconds)}>
									{t(option.label)}
								</Select.Option>
							))}
						</Select>
						<Select
							label={t`Longest allowed`}
							description={t`The longest lifetime anyone can choose for a link.`}
							value={String(settings.maxLifetime)}
							onValueChange={(value) => {
								if (value === null) return;
								const maxLifetime = Number(value);
								save({
									maxLifetime,
									defaultLifetime: Math.min(settings.defaultLifetime, maxLifetime),
								});
							}}
							items={itemsFor(maxOptions)}
							disabled={saveMutation.isPending}
						>
							{maxOptions.map((option) => (
								<Select.Option key={option.seconds} value={String(option.seconds)}>
									{t(option.label)}
								</Select.Option>
							))}
						</Select>
					</SettingRow>
				</SettingsSection>

				<SettingsSection
					title={t`Active links`}
					description={
						total === 0
							? t`No preview links are active.`
							: plural(total, {
									one: "# link can open a draft right now.",
									other: "# links can open a draft right now.",
								})
					}
					actions={
						total > 0 ? (
							<Button
								type="button"
								variant="secondary-destructive"
								size="sm"
								onClick={() => {
									turnOffMutation.reset();
									setPendingTurnOff({ kind: "all" });
								}}
							>
								{t`Turn off all preview links`}
							</Button>
						) : undefined
					}
				>
					<SettingRow className="p-0">
						{linksQuery.isPending ? (
							<div className="flex justify-center py-8">
								<Loader />
							</div>
						) : linksQuery.isError ? (
							<p className="px-4 py-6 text-sm text-kumo-danger" role="alert">
								{getMutationError(linksQuery.error)}
							</p>
						) : links.length === 0 ? (
							<p className="px-4 py-8 text-center text-sm text-kumo-subtle">
								{t`Links people create from the Share dialog or the Preview button show here.`}
							</p>
						) : (
							<ul className="divide-y divide-kumo-line">
								{links.map((link) => (
									<SiteLinkRow
										key={link.id}
										link={link}
										onTurnOff={() => {
											turnOffMutation.reset();
											setPendingTurnOff({ kind: "one", link });
										}}
									/>
								))}
							</ul>
						)}
						{linksQuery.hasNextPage && (
							<div className="flex justify-center border-t border-kumo-line px-4 py-3">
								<Button
									type="button"
									variant="ghost"
									size="sm"
									loading={linksQuery.isFetchingNextPage}
									onClick={() => void linksQuery.fetchNextPage()}
								>
									{t`Load more`}
								</Button>
							</div>
						)}
					</SettingRow>
				</SettingsSection>
			</div>
			<ConfirmDialog
				open={pendingTurnOff !== null}
				onClose={() => {
					if (!turnOffMutation.isPending) setPendingTurnOff(null);
				}}
				role="alertdialog"
				title={
					pendingTurnOff?.kind === "all" ? t`Turn off all preview links?` : t`Turn off this link?`
				}
				description={
					pendingTurnOff?.kind === "all"
						? plural(total, {
								one: "# link on this site will stop working right away. Anyone who opens it sees a page saying it was turned off.",
								other:
									"# links on this site will stop working right away. Anyone who opens one sees a page saying it was turned off.",
							})
						: t`It stops working right away. Anyone who opens it sees a page saying it was turned off.`
				}
				confirmLabel={pendingTurnOff?.kind === "all" ? t`Turn off all` : t`Turn off`}
				pendingLabel={t`Turning off…`}
				isPending={turnOffMutation.isPending}
				error={turnOffMutation.error}
				onConfirm={() => pendingTurnOff && turnOffMutation.mutate(pendingTurnOff)}
			/>
		</SettingsFrame>
	);
}

function SiteLinkRow({ link, onTurnOff }: { link: SitePreviewLink; onTurnOff: () => void }) {
	const { t, i18n } = useLingui();
	const creator = link.createdBy.name ?? t`Unnamed user`;
	const entryTitle = link.entry.title?.trim() || t`Untitled`;
	const name = link.label ?? t`Preview link`;
	const expires = t`Expires ${formatTimeUntil(link.expiresAt, i18n.locale)}`;
	const views =
		link.viewCount === 0
			? t`Not opened yet`
			: plural(link.viewCount, {
					one: `Opened # time, last ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`,
					other: `Opened # times, last ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`,
				});

	return (
		<li className="flex items-center gap-3 px-4 py-3">
			<div className="min-w-0 flex-1">
				<p
					className="line-clamp-2 text-sm font-medium wrap-anywhere"
					title={`${entryTitle} · ${link.entry.collectionLabel}`}
				>
					<Link
						to="/content/$collection/$id"
						params={{ collection: link.entry.collection, id: link.entry.id }}
						className="hover:underline focus-visible:underline"
					>
						<bdi>{entryTitle}</bdi>
					</Link>
					<span className="text-kumo-subtle">
						{" · "}
						<bdi>{link.entry.collectionLabel}</bdi>
					</span>
				</p>
				<p className="text-xs text-pretty text-kumo-subtle wrap-anywhere">
					<Trans>
						<bdi className="text-kumo-default">{name}</bdi> by <bdi>{creator}</bdi> · {expires} ·{" "}
						{views}
					</Trans>
				</p>
			</div>
			{link.canManage && (
				<Button
					type="button"
					size="sm"
					variant="ghost"
					shape="square"
					className="-me-2"
					aria-label={t`Turn off link`}
					title={t`Turn off link`}
					icon={<LinkBreak />}
					onClick={onTurnOff}
				/>
			)}
		</li>
	);
}
