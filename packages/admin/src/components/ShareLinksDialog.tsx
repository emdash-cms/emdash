import {
	Button,
	DropdownMenu,
	Input,
	LayerDialog,
	Loader,
	Select,
	useKumoToastManager,
} from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Check, ClockClockwise, Copy, LinkBreak, Timer } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import {
	createPreviewLink,
	extendPreviewLink,
	fetchPreviewLinks,
	revokeEntryPreviewLinks,
	revokePreviewLink,
	type PreviewLink,
} from "../lib/api";
import { useCurrentUser } from "../lib/api/current-user.js";
import { formatTimeUntil, previewLinkLifetimeOptions } from "../lib/preview-links.js";
import { cn, formatRelativeTime } from "../lib/utils.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import {
	DataTable,
	DataTableMessage,
	RowActionsMenu,
	RowMeta,
	secondaryColumn,
} from "./DataTable.js";
import { DialogError, getMutationError } from "./DialogError.js";

const LABEL_MAX_LENGTH = 80;
const COLUMN_COUNT = 4;
const COPIED_RESET_MS = 2000;

export interface ShareLinksDialogProps {
	open: boolean;
	onClose: () => void;
	collection: string;
	entryId: string;
	/** Whether the user may turn off every link for the entry, including other people's. */
	canTurnOffAll: boolean;
}

type PendingTurnOff = { kind: "one"; link: PreviewLink } | { kind: "all" };

export function ShareLinksDialog({
	open,
	onClose,
	collection,
	entryId,
	canTurnOffAll,
}: ShareLinksDialogProps) {
	const { t, i18n } = useLingui();
	const toastManager = useKumoToastManager();
	const queryClient = useQueryClient();
	const queryKey = ["preview-links", collection, entryId];
	const formId = React.useId();
	const { data: currentUser } = useCurrentUser();

	const [label, setLabel] = React.useState("");
	const [lifetime, setLifetime] = React.useState<number | null>(null);
	const [copiedId, setCopiedId] = React.useState<string | null>(null);
	const [turnOff, setTurnOff] = React.useState<PendingTurnOff | null>(null);

	const linksQuery = useQuery({
		queryKey,
		queryFn: () => fetchPreviewLinks(collection, entryId),
		enabled: open,
	});
	const settings = linksQuery.data?.settings;
	const links = linksQuery.data?.items ?? [];
	const lifetimeOptions = React.useMemo(
		() => previewLinkLifetimeOptions(settings?.maxLifetime),
		[settings?.maxLifetime],
	);
	const selectedLifetime = lifetime ?? settings?.defaultLifetime ?? null;

	React.useEffect(() => {
		if (!open) return;
		setLabel("");
		setLifetime(null);
		setCopiedId(null);
		setTurnOff(null);
	}, [open]);

	React.useEffect(() => {
		if (!copiedId) return;
		const timer = window.setTimeout(setCopiedId, COPIED_RESET_MS, null);
		return () => window.clearTimeout(timer);
	}, [copiedId]);

	const copy = async (link: PreviewLink, { quiet = false } = {}) => {
		if (!link.url) return;
		try {
			await navigator.clipboard.writeText(link.url);
			setCopiedId(link.id);
		} catch {
			// Browsers may refuse a copy that no longer follows a click, such as one after a request.
			if (quiet) return;
			toastManager.add({
				title: t`Couldn’t copy the link`,
				description: link.url,
				variant: "error",
			});
		}
	};

	const refresh = () => queryClient.invalidateQueries({ queryKey });

	const createMutation = useMutation({
		mutationFn: () =>
			createPreviewLink(collection, entryId, {
				label: label.trim() || undefined,
				expiresIn: selectedLifetime ?? undefined,
			}),
		onSuccess: async (link) => {
			setLabel("");
			await refresh();
			await copy(link, { quiet: true });
		},
	});

	const extendMutation = useMutation({
		mutationFn: (link: PreviewLink) => extendPreviewLink(link.id),
		onSuccess: async (result, link) => {
			await refresh();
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
		mutationFn: async (pending: PendingTurnOff) => {
			if (pending.kind === "one") await revokePreviewLink(pending.link.id);
			else await revokeEntryPreviewLinks(collection, entryId);
		},
		onSuccess: async (_result, pending) => {
			setTurnOff(null);
			await refresh();
			toastManager.add({
				title: pending.kind === "one" ? t`Link turned off` : t`All links turned off`,
				variant: "success",
			});
		},
	});

	const submit = (event: React.FormEvent) => {
		event.preventDefault();
		if (createMutation.isPending || !settings) return;
		createMutation.mutate();
	};

	const lifetimeItems = Object.fromEntries(
		lifetimeOptions.map((option) => [String(option.seconds), t(option.label)]),
	);

	return (
		<>
			<LayerDialog.Root
				open={open}
				onOpenChange={(nextOpen) => {
					if (!nextOpen && !turnOff) onClose();
				}}
			>
				<LayerDialog.Content size="base" closeLabel={t`Close`}>
					<LayerDialog.Title>{t`Share draft`}</LayerDialog.Title>
					<LayerDialog.Description>
						{t`Anyone with a link can see the latest saved draft.`}
					</LayerDialog.Description>
					<LayerDialog.Body>
						<div className="grid grid-cols-[minmax(0,1fr)] gap-6">
							<div className="grid grid-cols-[minmax(0,1fr)] gap-2">
								<form id={formId} onSubmit={submit} className="flex flex-wrap gap-2">
									<Input
										aria-label={t`Who the link is for`}
										placeholder={t`Who’s it for? (optional)`}
										value={label}
										maxLength={LABEL_MAX_LENGTH}
										onChange={(event) => setLabel(event.target.value)}
										disabled={createMutation.isPending}
										className="min-w-0 flex-[1_1_12rem]"
									/>
									<div className="flex flex-[1_0_auto] gap-2 sm:flex-none">
										<div className="min-w-32 flex-1">
											<Select
												aria-label={t`Expires after`}
												value={selectedLifetime === null ? null : String(selectedLifetime)}
												onValueChange={(value) => value !== null && setLifetime(Number(value))}
												items={lifetimeItems}
												renderValue={(value) => (
													<span className="flex items-center gap-2">
														<Timer
															className="size-4 shrink-0 text-kumo-subtle"
															aria-hidden="true"
														/>
														{lifetimeItems[String(value)]}
													</span>
												)}
												disabled={!settings || createMutation.isPending}
												className="w-full"
											>
												{lifetimeOptions.map((option) => (
													<Select.Option key={option.seconds} value={String(option.seconds)}>
														{t(option.label)}
													</Select.Option>
												))}
											</Select>
										</div>
										<Button
											type="submit"
											variant="primary"
											disabled={!settings}
											loading={createMutation.isPending}
										>
											{t`Create link`}
										</Button>
									</div>
								</form>
								<DialogError message={getMutationError(createMutation.error)} />
							</div>

							<section
								aria-labelledby={`${formId}-links`}
								className="grid grid-cols-[minmax(0,1fr)] gap-2"
							>
								<div className="flex min-h-8 items-center justify-between gap-3">
									<h3
										id={`${formId}-links`}
										className="flex items-baseline gap-2 text-sm font-medium"
									>
										{t`Links`}
										{links.length > 0 && (
											<span className="font-normal text-kumo-subtle tabular-nums">
												{i18n.number(links.length)}
											</span>
										)}
									</h3>
									{canTurnOffAll && (links.length > 1 || links.some((link) => !link.canManage)) && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											className="-me-2 text-kumo-subtle"
											onClick={() => {
												turnOffMutation.reset();
												setTurnOff({ kind: "all" });
											}}
										>
											{t`Turn off all`}
										</Button>
									)}
								</div>
								<DataTable aria-labelledby={`${formId}-links`}>
									<thead>
										<tr>
											<th scope="col">{t`Link`}</th>
											<th scope="col" {...secondaryColumn}>
												{t`Expires`}
											</th>
											<th scope="col" className="text-end" {...secondaryColumn}>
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
											<DataTableMessage colSpan={COLUMN_COUNT}>{t`No links yet`}</DataTableMessage>
										) : (
											links.map((link) => (
												<ShareLinkRow
													key={link.id}
													link={link}
													mine={link.createdBy.id === currentUser?.id}
													copied={copiedId === link.id}
													onCopy={() => void copy(link)}
													onExtend={() => extendMutation.mutate(link)}
													onTurnOff={() => {
														turnOffMutation.reset();
														setTurnOff({ kind: "one", link });
													}}
												/>
											))
										)}
									</tbody>
								</DataTable>
							</section>
						</div>
					</LayerDialog.Body>
				</LayerDialog.Content>
			</LayerDialog.Root>
			<ConfirmDialog
				open={turnOff !== null}
				onClose={() => {
					if (!turnOffMutation.isPending) setTurnOff(null);
				}}
				role="alertdialog"
				title={turnOff?.kind === "all" ? t`Turn off all links?` : t`Turn off this link?`}
				description={
					turnOff?.kind === "all"
						? plural(links.length, {
								one: "# link stops working right away.",
								other: "# links stop working right away.",
							})
						: t`It stops working right away.`
				}
				confirmLabel={turnOff?.kind === "all" ? t`Turn off all` : t`Turn off`}
				pendingLabel={t`Turning off…`}
				isPending={turnOffMutation.isPending}
				error={turnOffMutation.error}
				onConfirm={() => turnOff && turnOffMutation.mutate(turnOff)}
			/>
		</>
	);
}

function ShareLinkRow({
	link,
	mine,
	copied,
	onCopy,
	onExtend,
	onTurnOff,
}: {
	link: PreviewLink;
	/** Whether the current user made the link, which leaves out who made it. */
	mine: boolean;
	copied: boolean;
	onCopy: () => void;
	onExtend: () => void;
	onTurnOff: () => void;
}) {
	const { t, i18n } = useLingui();
	const creator = link.createdBy.name ?? t`Unnamed user`;
	const title = link.label ?? t`Preview link`;
	const expires = formatTimeUntil(link.expiresAt, i18n.locale);
	const lastOpened = link.lastViewedAt
		? t`Last opened ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`
		: undefined;

	return (
		<tr>
			<td className="text-sm">
				<p className="line-clamp-2 font-medium wrap-anywhere" title={title}>
					<bdi>{title}</bdi>
				</p>
				{!mine && (
					<p className="mt-0.5 line-clamp-1 text-kumo-subtle wrap-anywhere" title={creator}>
						<Trans>
							by <bdi>{creator}</bdi>
						</Trans>
					</p>
				)}
				<RowMeta>
					<span>{t`Expires ${expires}`}</span>
					<span title={lastOpened}>
						{plural(link.viewCount, { one: "# view", other: "# views" })}
					</span>
				</RowMeta>
			</td>
			<td className="text-sm whitespace-nowrap" {...secondaryColumn}>
				{expires}
			</td>
			<td className="text-end text-sm tabular-nums" title={lastOpened} {...secondaryColumn}>
				{i18n.number(link.viewCount)}
				{lastOpened && <span className="sr-only"> {lastOpened}</span>}
			</td>
			<td>
				{link.canManage && (
					<div className="flex items-center justify-end gap-1">
						<Button
							type="button"
							size="sm"
							variant="secondary"
							icon={copied ? <Check /> : <Copy />}
							onClick={onCopy}
						>
							<span className="grid">
								<span className={cn("col-start-1 row-start-1", copied && "invisible")}>
									{t`Copy`}
								</span>
								<span className={cn("col-start-1 row-start-1", !copied && "invisible")}>
									{t`Copied`}
								</span>
							</span>
						</Button>
						<RowActionsMenu label={t`More actions for ${title}`}>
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
