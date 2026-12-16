import {
	Banner,
	Button,
	DropdownMenu,
	Label,
	Loader,
	Select,
	useKumoToastManager,
} from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ClockClockwise, LinkBreak } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";

import {
	extendPreviewLink,
	fetchPreviewLinkSettings,
	fetchSitePreviewLinks,
	revokeAllPreviewLinks,
	revokePreviewLink,
	updatePreviewLinkSettings,
	type PreviewLinkSettings as LifetimeSettings,
	type SitePreviewLink,
} from "../../lib/api";
import { formatTimeUntil, previewLinkLifetimeOptions } from "../../lib/preview-links.js";
import { cn, formatRelativeTime } from "../../lib/utils.js";
import { ConfirmDialog } from "../ConfirmDialog.js";
import {
	DataTable,
	DataTableMessage,
	RowActionsMenu,
	RowMeta,
	rowTitleClassName,
	secondaryColumn,
	tertiaryColumn,
} from "../DataTable.js";
import { getMutationError } from "../DialogError.js";
import { UserAvatar } from "../UserAvatar.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

const SETTINGS_KEY = ["preview-link-settings"];
const SITE_LINKS_KEY = ["preview-links", "site"];

const COLUMN_COUNT = 6;

export function PreviewLinkSettings() {
	const { t, i18n } = useLingui();
	const defaultLifetimeId = React.useId();
	const maxLifetimeId = React.useId();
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

	const extendMutation = useMutation({
		mutationFn: (link: SitePreviewLink) => extendPreviewLink(link.id),
		onSuccess: async (result, link) => {
			await refreshLinks();
			const expires = formatTimeUntil(result.expiresAt, i18n.locale);
			toastManager.add(
				Date.parse(result.expiresAt) > Date.parse(link.expiresAt)
					? {
							title: t`Link extended`,
							description: t`It now expires ${expires}.`,
							variant: "success",
						}
					: {
							title: t`Link unchanged`,
							description: t`It already expires ${expires}.`,
							variant: "info",
						},
			);
		},
		onError: (error) => {
			toastManager.add({
				title: t`Couldn’t extend the link`,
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
	const description = t`Let people without an account see a draft.`;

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
				<SettingsSection title={t`Link lifetime`}>
					<SettingRow className="flex items-center justify-between gap-6">
						<div className="grid gap-1">
							<Label htmlFor={defaultLifetimeId}>{t`Default`}</Label>
							<p className="text-sm text-kumo-subtle">{t`For new links`}</p>
						</div>
						<Select
							id={defaultLifetimeId}
							value={String(settings.defaultLifetime)}
							onValueChange={(value) =>
								value !== null &&
								save({ defaultLifetime: Number(value), maxLifetime: settings.maxLifetime })
							}
							items={itemsFor(defaultOptions)}
							disabled={saveMutation.isPending}
							className="w-32 shrink-0"
						>
							{defaultOptions.map((option) => (
								<Select.Option key={option.seconds} value={String(option.seconds)}>
									{t(option.label)}
								</Select.Option>
							))}
						</Select>
					</SettingRow>
					<SettingRow className="flex items-center justify-between gap-6">
						<div className="grid gap-1">
							<Label htmlFor={maxLifetimeId}>{t`Maximum`}</Label>
							<p className="text-sm text-kumo-subtle">{t`Longest anyone can pick`}</p>
						</div>
						<Select
							id={maxLifetimeId}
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
							className="w-32 shrink-0"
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
					title={
						<span className="flex items-baseline gap-2">
							{t`Active links`}
							{total > 0 && (
								<span className="font-normal text-kumo-subtle tabular-nums">
									{i18n.number(total)}
								</span>
							)}
						</span>
					}
					actions={
						total > 1 ? (
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => {
									turnOffMutation.reset();
									setPendingTurnOff({ kind: "all" });
								}}
							>
								{t`Turn off all`}
							</Button>
						) : undefined
					}
					contentClassName="grid gap-3 overflow-visible rounded-none border-0 bg-transparent divide-y-0"
				>
					<DataTable>
						<thead>
							<tr>
								<th scope="col" className="min-w-48">
									{t`Draft`}
								</th>
								<th scope="col" className="min-w-40" {...secondaryColumn}>
									{t`Label`}
								</th>
								<th scope="col" className="min-w-40" {...tertiaryColumn}>
									{t`Created by`}
								</th>
								<th scope="col" {...secondaryColumn}>
									{t`Expires`}
								</th>
								<th scope="col" className="text-end" {...tertiaryColumn}>
									{t`Views`}
								</th>
								<th scope="col" className="w-0">
									<span className="sr-only">{t`Actions`}</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{linksQuery.isPending ? (
								<DataTableMessage colSpan={COLUMN_COUNT}>
									<Loader />
								</DataTableMessage>
							) : linksQuery.isError ? (
								<DataTableMessage colSpan={COLUMN_COUNT}>
									<span className="text-kumo-danger" role="alert">
										{getMutationError(linksQuery.error)}
									</span>
								</DataTableMessage>
							) : links.length === 0 ? (
								<DataTableMessage colSpan={COLUMN_COUNT}>{t`No active links`}</DataTableMessage>
							) : (
								links.map((link) => (
									<SiteLinkRow
										key={link.id}
										link={link}
										onExtend={() => extendMutation.mutate(link)}
										onTurnOff={() => {
											turnOffMutation.reset();
											setPendingTurnOff({ kind: "one", link });
										}}
									/>
								))
							)}
						</tbody>
					</DataTable>
					{linksQuery.hasNextPage && (
						<div className="flex justify-center">
							<Button
								type="button"
								variant="secondary"
								size="sm"
								loading={linksQuery.isFetchingNextPage}
								onClick={() => void linksQuery.fetchNextPage()}
							>
								{t`Load more`}
							</Button>
						</div>
					)}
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
								one: "# link on this site stops working right away.",
								other: "# links on this site stop working right away.",
							})
						: t`It stops working right away.`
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

function SiteLinkRow({
	link,
	onExtend,
	onTurnOff,
}: {
	link: SitePreviewLink;
	onExtend: () => void;
	onTurnOff: () => void;
}) {
	const { t, i18n } = useLingui();
	const creator = link.createdBy.name ?? t`Unnamed user`;
	const entryTitle = link.entry.title?.trim() || t`Untitled`;
	const expires = formatTimeUntil(link.expiresAt, i18n.locale);
	const lastOpened = link.lastViewedAt
		? t`Last opened ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`
		: undefined;
	const label = link.label ? (
		<bdi>{link.label}</bdi>
	) : (
		<span className="text-kumo-subtle">{t`No label`}</span>
	);

	return (
		<tr>
			<td className="text-sm">
				<Link
					to="/content/$collection/$id"
					params={{ collection: link.entry.collection, id: link.entry.id }}
					className={cn(rowTitleClassName, "line-clamp-2 wrap-anywhere")}
					title={entryTitle}
				>
					<bdi>{entryTitle}</bdi>
				</Link>
				<p className="mt-0.5 text-kumo-subtle wrap-anywhere @max-md:hidden">
					<bdi>{link.entry.collectionLabel}</bdi>
				</p>
				<RowMeta>
					{link.label && <bdi className="text-kumo-default wrap-anywhere">{link.label}</bdi>}
					<span>{t`Expires ${expires}`}</span>
				</RowMeta>
			</td>
			<td className="text-sm" {...secondaryColumn}>
				<p className="line-clamp-2 wrap-anywhere" title={link.label ?? undefined}>
					{label}
				</p>
			</td>
			<td className="text-sm" {...tertiaryColumn}>
				<span className="flex items-center gap-2">
					<UserAvatar user={link.createdBy} size={20} />
					<bdi className="line-clamp-2 min-w-0 wrap-anywhere" title={creator}>
						{creator}
					</bdi>
				</span>
			</td>
			<td className="text-sm whitespace-nowrap" {...secondaryColumn}>
				{expires}
			</td>
			<td className="text-end text-sm tabular-nums" title={lastOpened} {...tertiaryColumn}>
				{i18n.number(link.viewCount)}
				{lastOpened && <span className="sr-only"> {lastOpened}</span>}
			</td>
			<td>
				{link.canManage && (
					<div className="flex justify-end">
						<RowActionsMenu label={t`More actions for ${link.label ?? entryTitle}`}>
							<DropdownMenu.Item
								icon={<ClockClockwise className="size-4" aria-hidden="true" />}
								onClick={onExtend}
							>
								{t`Extend`}
							</DropdownMenu.Item>
							<DropdownMenu.Separator />
							<DropdownMenu.Item
								variant="danger"
								icon={<LinkBreak className="size-4" aria-hidden="true" />}
								onClick={onTurnOff}
							>
								{t`Turn off`}
							</DropdownMenu.Item>
						</RowActionsMenu>
					</div>
				)}
			</td>
		</tr>
	);
}
