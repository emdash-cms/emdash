import { Button, Input, LayerDialog, Loader, Select, useKumoToastManager } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ClockClockwise, Copy, Check, LinkBreak } from "@phosphor-icons/react";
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
import { formatTimeUntil, previewLinkLifetimeOptions } from "../lib/preview-links.js";
import { formatRelativeTime } from "../lib/utils.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { DialogError, getMutationError } from "./DialogError.js";

const LABEL_MAX_LENGTH = 80;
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
		onSuccess: async (result) => {
			await refresh();
			toastManager.add({
				title: t`Link extended`,
				description: t`It now expires ${formatTimeUntil(result.expiresAt, i18n.locale)}.`,
				variant: "success",
			});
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
					<LayerDialog.Title>{t`Share draft preview`}</LayerDialog.Title>
					<LayerDialog.Description>
						{t`Anyone with a link sees the latest saved draft until the link expires or is turned off.`}
					</LayerDialog.Description>
					<LayerDialog.Body>
						<div className="grid grid-cols-[minmax(0,1fr)] gap-5">
							<form
								id={formId}
								onSubmit={submit}
								className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
							>
								<Input
									label={t`Who is it for?`}
									placeholder={t`Optional, such as “Legal review”`}
									value={label}
									maxLength={LABEL_MAX_LENGTH}
									onChange={(event) => setLabel(event.target.value)}
									disabled={createMutation.isPending}
								/>
								<Select
									label={t`Expires after`}
									value={selectedLifetime === null ? null : String(selectedLifetime)}
									onValueChange={(value) => value !== null && setLifetime(Number(value))}
									items={lifetimeItems}
									disabled={!settings || createMutation.isPending}
								>
									{lifetimeOptions.map((option) => (
										<Select.Option key={option.seconds} value={String(option.seconds)}>
											{t(option.label)}
										</Select.Option>
									))}
								</Select>
								<Button
									type="submit"
									variant="primary"
									disabled={!settings}
									loading={createMutation.isPending}
								>
									{t`Create link`}
								</Button>
							</form>
							<DialogError message={getMutationError(createMutation.error)} />

							<section
								aria-labelledby={`${formId}-links`}
								className="grid grid-cols-[minmax(0,1fr)] gap-2"
							>
								<div className="flex min-h-8 items-center justify-between gap-3">
									<h3 id={`${formId}-links`} className="text-sm font-medium">
										{t`Active links`}
									</h3>
									{canTurnOffAll && links.length > 1 && (
										<Button
											type="button"
											variant="secondary-destructive"
											size="sm"
											onClick={() => {
												turnOffMutation.reset();
												setTurnOff({ kind: "all" });
											}}
										>
											{t`Turn off all`}
										</Button>
									)}
								</div>
								{linksQuery.isPending ? (
									<div className="flex justify-center py-6">
										<Loader />
									</div>
								) : linksQuery.isError ? (
									<DialogError message={getMutationError(linksQuery.error)} />
								) : links.length === 0 ? (
									<p className="rounded-lg border border-dashed border-kumo-line px-4 py-6 text-center text-sm text-kumo-subtle">
										{t`No active links. Create one to share this draft with someone who doesn’t have an account.`}
									</p>
								) : (
									<ul className="divide-y divide-kumo-line rounded-lg border border-kumo-line">
										{links.map((link) => (
											<ShareLinkRow
												key={link.id}
												link={link}
												copied={copiedId === link.id}
												onCopy={() => void copy(link)}
												onExtend={() => extendMutation.mutate(link)}
												extending={
													extendMutation.isPending && extendMutation.variables?.id === link.id
												}
												onTurnOff={() => {
													turnOffMutation.reset();
													setTurnOff({ kind: "one", link });
												}}
											/>
										))}
									</ul>
								)}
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
								one: "# link will stop working right away. Anyone who opens it sees a page saying it was turned off.",
								other:
									"# links will stop working right away. Anyone who opens one sees a page saying it was turned off.",
							})
						: t`It stops working right away. Anyone who opens it sees a page saying it was turned off.`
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
	copied,
	onCopy,
	onExtend,
	extending,
	onTurnOff,
}: {
	link: PreviewLink;
	copied: boolean;
	onCopy: () => void;
	onExtend: () => void;
	extending: boolean;
	onTurnOff: () => void;
}) {
	const { t, i18n } = useLingui();
	const creator = link.createdBy.name ?? t`Unnamed user`;
	const title = link.label ?? t`Preview link · ${creator}`;
	const expires = t`Expires ${formatTimeUntil(link.expiresAt, i18n.locale)}`;
	const views =
		link.viewCount === 0
			? t`Not opened yet`
			: plural(link.viewCount, {
					one: `Opened # time, last ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`,
					other: `Opened # times, last ${formatRelativeTime(link.lastViewedAt, i18n.locale)}`,
				});

	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
			<div className="min-w-0 flex-[1_1_16rem]">
				<p className="line-clamp-2 text-sm font-medium wrap-anywhere" title={title}>
					<bdi>{title}</bdi>
				</p>
				<p className="text-xs text-pretty text-kumo-subtle wrap-anywhere">
					{link.label ? (
						<Trans>
							{expires} · {views} · by <bdi>{creator}</bdi>
						</Trans>
					) : (
						t`${expires} · ${views}`
					)}
				</p>
			</div>
			{link.canManage && (
				<div className="-me-2 ms-auto flex shrink-0 items-center gap-1">
					<Button
						type="button"
						size="sm"
						variant="secondary"
						icon={copied ? <Check /> : <Copy />}
						onClick={onCopy}
					>
						{copied ? t`Copied` : t`Copy`}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="ghost"
						shape="square"
						aria-label={t`Extend link`}
						title={t`Extend link`}
						icon={<ClockClockwise />}
						loading={extending}
						onClick={onExtend}
					/>
					<Button
						type="button"
						size="sm"
						variant="ghost"
						shape="square"
						aria-label={t`Turn off link`}
						title={t`Turn off link`}
						icon={<LinkBreak />}
						onClick={onTurnOff}
					/>
				</div>
			)}
		</li>
	);
}
