import {
	Badge,
	Button,
	Collapsible,
	DropdownMenu,
	Input,
	Label,
	LayerCard,
	LinkButton,
	Loader,
	Select,
	Text,
} from "@cloudflare/kumo";
import { Trans, useLingui } from "@lingui/react/macro";
import {
	ArrowSquareOut,
	CalendarDots,
	CalendarPlus,
	CalendarX,
	CaretDown,
	Eye,
	GlobeSimple,
	GlobeSimpleX,
	Trash,
	X,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Editor } from "@tiptap/react";
import * as React from "react";
import { flushSync } from "react-dom";

import { EMPTY_LIST_LAYOUT, type ListLayout } from "../lib/admin-layout.js";
import {
	fetchRevisionEditors,
	type AdminManifest,
	type BylineCreditInput,
	type BylineSummary,
	type ContentItem,
	type ContentSeoInput,
	type TranslationSummary,
	type UserListItem,
} from "../lib/api";
import { useRoomOperations } from "../lib/co-editing/operations.js";
import type { RoomEditing } from "../lib/co-editing/types.js";
import {
	ContentEditorPanelBoundary,
	type ContentEditorDraft,
	useVisibleContentEditorPanels,
} from "../lib/content-editor-panels.js";
import {
	getContentPublishingState,
	type ContentPublishingState,
} from "../lib/content-publishing-state.js";
import { useConfirmedRequest } from "../lib/dialog-form.js";
import { resolveEditorExtensionSections } from "../lib/editor-sections.js";
import { getSeoFallbackTitle } from "../lib/entryTitle.js";
import { usePluginAdmins } from "../lib/plugin-context";
import {
	formatPublishingInstant,
	formatPublishingInstantWithZone,
} from "../lib/publishing-datetime.js";
import { cn, isolate } from "../lib/utils.js";
import { getLocaleLabel } from "../locales/config.js";
import { BylineCreditsEditor } from "./BylineCreditsEditor.js";
import type { BylineFormValues } from "./BylineFormDialog.js";
import { SyncStatus, type SyncProblem } from "./co-editing/SyncStatus.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import type { CurrentUserInfo } from "./ContentEditor.js";
import { ContentSettingsSection, ContentSettingsSections } from "./ContentSettingsSections.js";
import { ContentStatusIcon } from "./ContentStatusBadge.js";
import { DocumentOutline } from "./editor/DocumentOutline";
import { GalleryDetailPanel } from "./editor/GalleryDetailPanel";
import type { GalleryAttributes } from "./editor/GalleryNode";
import { ImageDetailPanel } from "./editor/ImageDetailPanel";
import type { ImageAttributes } from "./editor/ImageDetailPanel";
import { HelpTooltip } from "./FieldHelpLabel.js";
import type { BlockSidebarPanel } from "./PortableTextEditor";
import { FieldPresence } from "./presence/FieldPresence.js";
import { PublicationDateDialog } from "./PublishingDateTimeEditor.js";
import { RevisionHistory } from "./RevisionHistory";
import { useRevisionFormat } from "./revisions/revision-format.js";
import { useRevisionViewContext } from "./revisions/revision-view-context.js";
import { SandboxedContentEditorPanel } from "./SandboxedContentEditorPanel.js";
import type {
	BrowserEditorDraftRequest,
	EditorDraftResponse,
} from "./SandboxedContentEditorPanel.js";
import { SaveButton } from "./SaveButton";
import { SeoPanel, type SeoTextBridge } from "./SeoPanel";
import { declaredLabelTranslator } from "./Sidebar.js";
import { TaxonomySidebar, useHasApplicableTaxonomies } from "./TaxonomySidebar";
import { TranslationsPanel } from "./TranslationsPanel.js";

// Editor role level (40) from @emdash-cms/auth
const ROLE_EDITOR = 40;

function PublishingVersionRow({
	iconState,
	title,
	description,
	action,
	connectToNext,
}: {
	iconState: "published" | "draft" | "scheduled" | "pendingChanges";
	title: string;
	description: React.ReactNode;
	action?: React.ReactNode;
	connectToNext?: boolean;
}) {
	return (
		<div className="flex items-start gap-3">
			<span className="relative flex w-3.5 shrink-0 self-stretch justify-center">
				{connectToNext ? (
					<span className="absolute top-6 -bottom-3 w-px bg-kumo-line" aria-hidden="true" />
				) : null}
				<span className="relative z-10 flex h-5 items-center bg-kumo-base">
					<ContentStatusIcon state={iconState} decorative />
				</span>
			</span>
			<div className="min-w-0 flex-1">
				<Text as="p" bold>
					{title}
				</Text>
				<Text as="p" variant="secondary" size="xs" DANGEROUS_className="mt-0.5 text-pretty">
					{description}
				</Text>
				{action ? <div className="-ms-2 mt-1">{action}</div> : null}
			</div>
		</div>
	);
}

function PublishingVersionRelationship({
	publishingState,
	isNew,
	supportsDrafts,
	scheduledAt,
	locale,
	onDiscardDraft,
	discardDisabled,
}: {
	publishingState: ContentPublishingState;
	isNew?: boolean;
	supportsDrafts: boolean;
	scheduledAt?: string | null;
	locale: string;
	onDiscardDraft?: () => Promise<unknown> | void;
	discardDisabled?: boolean;
}) {
	const { t } = useLingui();
	const formattedSchedule = scheduledAt
		? formatPublishingInstantWithZone(scheduledAt, locale)
		: null;
	const scheduledSummary =
		scheduledAt && formattedSchedule ? (
			<time dateTime={scheduledAt}>{t`Scheduled for ${isolate(formattedSchedule)}`}</time>
		) : null;

	if (!supportsDrafts) {
		return scheduledSummary ? (
			<div className="grid gap-4 px-3 py-3">
				<PublishingVersionRow
					iconState="scheduled"
					title={t`Scheduled publication`}
					description={scheduledSummary}
				/>
			</div>
		) : null;
	}

	let rows: React.ReactNode;
	switch (publishingState) {
		case "draft":
			rows = (
				<PublishingVersionRow
					iconState="draft"
					title={t`Draft version`}
					description={
						isNew
							? t`Saving creates a draft that stays off the site. You can publish it after the first save.`
							: t`This version is not visible on the site`
					}
				/>
			);
			break;
		case "scheduled":
			rows = (
				<PublishingVersionRow
					iconState="scheduled"
					title={t`First publication`}
					description={scheduledSummary ?? t`A publication time has not been selected`}
				/>
			);
			break;
		case "published":
			rows = (
				<PublishingVersionRow
					iconState="published"
					title={t`Live version`}
					description={t`Visitors see this published version`}
				/>
			);
			break;
		case "published-with-changes":
			rows = (
				<>
					<PublishingVersionRow
						iconState="published"
						title={t`Live version`}
						description={t`Visitors still see the published version`}
						connectToNext
					/>
					<PublishingVersionRow
						iconState="pendingChanges"
						title={t`Draft changes`}
						description={t`Ready to publish now or schedule for later`}
						action={
							onDiscardDraft ? (
								<DiscardDraftDialog
									onDiscard={onDiscardDraft}
									triggerSize="sm"
									disabled={discardDisabled}
								/>
							) : undefined
						}
					/>
				</>
			);
			break;
		case "update-scheduled":
			rows = (
				<>
					<PublishingVersionRow
						iconState="published"
						title={t`Live version`}
						description={t`Visitors see the published version until the scheduled update`}
						connectToNext
					/>
					<PublishingVersionRow
						iconState="scheduled"
						title={t`Draft changes`}
						description={scheduledSummary ?? t`A publication time has not been selected`}
						action={
							onDiscardDraft ? (
								<DiscardDraftDialog
									onDiscard={onDiscardDraft}
									triggerSize="sm"
									disabled={discardDisabled}
								/>
							) : undefined
						}
					/>
				</>
			);
			break;
		case "published-scheduled":
			rows = (
				<>
					<PublishingVersionRow
						iconState="published"
						title={t`Live version`}
						description={t`Visitors see this published version`}
						connectToNext
					/>
					<PublishingVersionRow
						iconState="scheduled"
						title={t`Scheduled publication`}
						description={scheduledSummary ?? t`A publication time has not been selected`}
					/>
				</>
			);
	}

	return <div className="grid gap-4 px-3 py-3">{rows}</div>;
}

function TimestampValue({
	value,
	locale,
	size = "xs",
}: {
	value: string;
	locale: string;
	size?: "xs" | "base";
}) {
	return (
		<time dateTime={value}>
			<Text as="span" size={size}>
				<bdi>{formatPublishingInstant(value, locale)}</bdi>
			</Text>
		</time>
	);
}

function TimestampRow({
	label,
	children,
	size = "xs",
}: React.PropsWithChildren<{ label: string; size?: "xs" | "base" }>) {
	return (
		<div className="flex items-center justify-between gap-2 whitespace-nowrap">
			<dt className="min-w-0 flex-1">
				<Text as="span" variant="secondary" size={size} truncate>
					{label}
				</Text>
			</dt>
			<dd className="shrink-0 text-end">{children}</dd>
		</div>
	);
}

/**
 * Secondary actions keep only their icons in narrow editor bars and fill a
 * grid cell on mobile.
 */
export const compactBarButtonClassName =
	"@max-2xl/editor-bar:sm:w-6.5 @max-2xl/editor-bar:justify-center @max-2xl/editor-bar:px-0 max-sm:w-full";
export const compactBarLabelClassName = "@max-2xl/editor-bar:sr-only";

/** Discard-draft confirmation for the settings panel's publishing rows. */
export function DiscardDraftDialog({
	onDiscard,
	triggerSize,
	disabled,
}: {
	/** Return the request's promise to keep the confirmation open until it lands. */
	onDiscard?: () => Promise<unknown> | void;
	triggerSize?: "sm";
	disabled?: boolean;
}) {
	const { t } = useLingui();
	const discard = useConfirmedRequest(onDiscard);
	const { blocked } = useRoomOperations();
	return (
		<>
			<Button
				type="button"
				variant="ghost"
				size={triggerSize}
				disabled={disabled || blocked}
				icon={<X />}
				onClick={discard.show}
			>
				{t`Discard changes`}
			</Button>
			<ConfirmDialog
				{...discard.dialog}
				title={t`Discard draft changes?`}
				description={t`This will revert to the published version. Your draft changes will be lost.`}
				confirmLabel={t`Discard changes`}
				pendingLabel={t`Discarding...`}
			/>
		</>
	);
}

export interface EditorActionsProps {
	collectionLabel?: string;
	isNew?: boolean;
	supportsDrafts?: boolean;
	isDirty: boolean;
	isSaving: boolean;
	/** Whether the Save control stays visible on small screens. */
	showMobileSave?: boolean;
	/** Called when the focused Save control unmounts and focus would fall to the page body. */
	onSaveControlRemoved?: () => void;
	/** Autosave in flight — reported by the save button's busy state. */
	isAutosaving?: boolean;
	/** Preserve operation blocking independently of the visual feedback state. */
	saveDisabled?: boolean;
	/**
	 * Set in a co-editing room: null while there's nothing to explain, or the problem the save
	 * button shows and explains in its place.
	 */
	sync?: SyncProblem | null;
	/** The edits as plain text, for the save button's **Copy my edits**. */
	onCopyEdits?: () => string;
	/** Disables every action but the save button, which still explains a co-editing problem. */
	readOnly?: boolean;
	isLive: boolean;
	hasPendingChanges: boolean;
	publishingState?: ContentPublishingState;
	publishingPending?: boolean;
	publishDisabled?: boolean;
	liveViewUrl?: string | null;
	supportsPreview?: boolean;
	isLoadingPreview?: boolean;
	onPreview?: () => void;
	onCopyPreviewLink?: (expiresIn: "24h" | "7d") => Promise<string>;
	onPublish?: () => void;
	onUnpublish?: () => void;
	/** Lets the publish confirmation name who edited the entry. Only for collections with revisions. */
	revisions?: PublishRevisions;
}

export interface PreviewButtonProps {
	hasPendingChanges: boolean;
	isLoadingPreview?: boolean;
	onPreview?: () => void;
	/**
	 * When set, the button becomes a split button: the main click still opens the preview
	 * (the site's default, short-lived link) and the caret opens a menu that copies a
	 * longer-lived preview link to the clipboard, e.g. to share a draft with a reviewer.
	 * The handler must save pending edits first, return the absolute link URL, and reject
	 * when the link can't be minted. PreviewButton starts the clipboard write synchronously
	 * inside the item's click because some browsers expire clipboard access when the write
	 * is reached through a promise chain.
	 */
	onCopyPreviewLink?: (expiresIn: "24h" | "7d") => Promise<string>;
	size?: "sm";
	variant?: "outline" | "ghost";
	/** Shows only the icon on small screens, for the editor bar. */
	compact?: boolean;
}

export function PreviewButton({
	hasPendingChanges,
	isLoadingPreview,
	onPreview,
	onCopyPreviewLink,
	size,
	variant = "outline",
	compact,
}: PreviewButtonProps) {
	const { t } = useLingui();
	const { blocked } = useRoomOperations();
	const disabled = isLoadingPreview || blocked;
	const [copyState, setCopyState] = React.useState<
		{ expiresIn: "24h" | "7d"; copied: boolean } | null
	>(null);
	const copyTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	React.useEffect(() => {
		return () => {
			if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
		};
	}, []);

	const copyLink = (expiresIn: "24h" | "7d") => {
		if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
		const minted = onCopyPreviewLink?.(expiresIn) ?? Promise.reject(new Error("no handler"));
		const write =
			typeof ClipboardItem === "function" && navigator.clipboard?.write
				? navigator.clipboard
						.write([
							new ClipboardItem({
								"text/plain": minted.then(
									(url) => new Blob([url], { type: "text/plain" }),
								),
							}),
						])
						// ClipboardItem with a pending value is unsupported in some browsers.
						.catch(() => minted.then((url) => navigator.clipboard.writeText(url)))
				: minted.then((url) => navigator.clipboard.writeText(url));
		void write
			.then(
				() => setCopyState({ expiresIn, copied: true }),
				() => setCopyState({ expiresIn, copied: false }),
			)
			.then(() => {
				copyTimeoutRef.current = setTimeout(() => setCopyState(null), 2000);
			});
	};

	const mainButton = (
		<Button
			type="button"
			variant={variant}
			size={size}
			className={cn(
				compact ? compactBarButtonClassName : undefined,
				onCopyPreviewLink && "rounded-e-none",
			)}
			onClick={onPreview}
			disabled={disabled}
			icon={isLoadingPreview ? <Loader size="sm" /> : <Eye />}
		>
			<span className={compact ? compactBarLabelClassName : undefined}>
				{hasPendingChanges ? t`Preview draft` : t`Preview`}
			</span>
		</Button>
	);

	if (!onCopyPreviewLink) return mainButton;

	return (
		<div className="inline-flex">
			{mainButton}
			<DropdownMenu>
				<DropdownMenu.Trigger
					render={
						<Button
							type="button"
							variant={variant}
							size={size}
							className={cn(
								compact ? compactBarButtonClassName : undefined,
								"w-7 rounded-s-none px-2",
							)}
							disabled={disabled}
							aria-label={t`Copy a longer draft link`}
							icon={<CaretDown className="size-3.5" aria-hidden="true" />}
						/>
					}
				/>
				<DropdownMenu.Content align="end" className="min-w-44">
					{(
						[
							{
								expiresIn: "24h" as const,
								copy: t`Copy 24-hour link`,
								copied: t`Copied 24-hour link`,
							},
							{
								expiresIn: "7d" as const,
								copy: t`Copy 7-day link`,
								copied: t`Copied 7-day link`,
							},
						] as const
					).map(({ expiresIn, copy, copied }) => (
						<DropdownMenu.Item
							key={expiresIn}
							// Keep the menu open so the copied state stays visible.
							closeOnClick={false}
							onClick={() => copyLink(expiresIn)}
						>
							{copyState?.expiresIn === expiresIn
								? copyState.copied
									? copied
									: t`Copying failed`
								: copy}
						</DropdownMenu.Item>
					))}
				</DropdownMenu.Content>
			</DropdownMenu>
		</div>
	);
}

/** The entry whose revisions the publish confirmation reads. */
export interface PublishRevisions {
	collection: string;
	entryId: string;
	liveRevisionId: string | null;
}

export interface PublishActionsProps {
	collectionLabel?: string;
	isNew?: boolean;
	isLive: boolean;
	hasPendingChanges: boolean;
	publishingState?: ContentPublishingState;
	isPending?: boolean;
	/** Blocks every publishing action, including confirmation from an already open dialog. */
	disabled?: boolean;
	onPublish?: () => void;
	onUnpublish?: () => void;
	size?: "sm";
	/** In the editor's bar, which shortens or hides the labels when it's narrow. */
	compact?: boolean;
	/** Lets the confirmation name who edited the entry since its live version. */
	revisions?: PublishRevisions;
}

/** Who edited the entry since its live version, read when the publish confirmation opens. */
function PublishEditedBy({ collection, entryId, liveRevisionId }: PublishRevisions) {
	const format = useRevisionFormat();
	const query = useQuery({
		queryKey: ["publishEditedBy", collection, entryId, liveRevisionId],
		queryFn: ({ signal }) =>
			fetchRevisionEditors(collection, entryId, { since: liveRevisionId, signal }),
		staleTime: 0,
		refetchOnMount: "always",
	});
	const named = query.isSuccess && query.isFetchedAfterMount ? query.data : [];
	const people = named.length > 0 ? format.people(named) : null;

	// One line tall while the list loads and after, so the dialog keeps its size when names arrive.
	// The line takes its width from the dialog, not from its text, which the scroll area would fit.
	return (
		<Text variant="secondary" truncate DANGEROUS_className="min-h-lh contain-inline-size">
			{people && (
				<Trans>
					Edited by <bdi>{people}</bdi>
				</Trans>
			)}
		</Text>
	);
}

export function PublishActions({
	collectionLabel,
	isNew,
	isLive,
	hasPendingChanges,
	publishingState,
	isPending,
	disabled: disabledProp,
	onPublish,
	onUnpublish,
	size,
	compact,
	revisions,
}: PublishActionsProps) {
	const { t } = useLingui();
	const { blocked } = useRoomOperations();
	const disabled = disabledProp || blocked;
	const [confirmation, setConfirmation] = React.useState<"publish" | "unpublish" | null>(null);
	const itemLabel = collectionLabel ?? t`content`;
	const state =
		publishingState ??
		(isLive ? (hasPendingChanges ? "published-with-changes" : "published") : "draft");
	const hasDraftChanges = state === "published-with-changes" || state === "update-scheduled";

	if (isNew) return null;
	// The two confirmations are keyed apart so that one's double-press guard can't drop the other's first press.
	if (state === "published") {
		return onUnpublish ? (
			<ConfirmDialog
				key="unpublish"
				open={confirmation === "unpublish"}
				onClose={() => setConfirmation(null)}
				trigger={
					<Button
						type="button"
						variant="outline"
						size={size}
						onClick={() => setConfirmation("unpublish")}
						loading={isPending}
						disabled={disabled}
						icon={<GlobeSimpleX />}
						className={compact ? cn(compactBarButtonClassName, "max-sm:-order-1") : undefined}
					>
						<span className={compact ? compactBarLabelClassName : undefined}>
							{t`Unpublish ${itemLabel}`}
						</span>
					</Button>
				}
				undoable
				title={t`Unpublish ${itemLabel}?`}
				description={t`Visitors won't see it until you publish it again. It stays as a draft.`}
				confirmLabel={t`Unpublish`}
				pendingLabel={t`Unpublish`}
				confirmDisabled={disabled || isPending}
				isPending={false}
				error={null}
				onConfirm={() => {
					setConfirmation(null);
					onUnpublish();
				}}
			/>
		) : null;
	}
	if (!onPublish) return null;
	const hasSchedule =
		state === "scheduled" || state === "update-scheduled" || state === "published-scheduled";
	const publishLabel = hasDraftChanges ? t`Publish changes` : t`Publish now`;
	const confirmationTitle = hasDraftChanges ? t`Publish changes?` : t`Publish now?`;
	const confirmationDescription = hasSchedule
		? t`This removes the schedule and publishes immediately.`
		: hasDraftChanges
			? t`Visitors will see these changes immediately.`
			: t`This content will be visible on the site immediately.`;

	return (
		<ConfirmDialog
			key="publish"
			open={confirmation === "publish"}
			onClose={() => setConfirmation(null)}
			trigger={
				<Button
					type="button"
					variant="primary"
					size={size}
					icon={
						<GlobeSimple aria-hidden="true" className={compact ? "max-sm:hidden" : undefined} />
					}
					className={
						compact
							? "max-sm:relative max-sm:w-full max-sm:col-span-2 max-sm:-order-1 max-sm:min-w-0 max-sm:justify-center max-sm:gap-0 max-sm:px-7 max-sm:[&>span.relative]:static max-sm:[&>span.relative]:z-1 max-sm:[&>span.relative]:min-w-0"
							: undefined
					}
					loading={isPending}
					disabled={disabled}
					aria-label={publishLabel}
					onClick={() => setConfirmation("publish")}
				>
					{compact ? (
						<>
							<span className="@max-2xl/editor-bar:hidden">{publishLabel}</span>
							<span className="hidden min-w-0 truncate @max-2xl/editor-bar:inline">{t`Publish`}</span>
							<CaretDown aria-hidden="true" className="absolute end-2 size-4 sm:hidden" />
						</>
					) : (
						publishLabel
					)}
				</Button>
			}
			variant="primary"
			undoable={!hasSchedule}
			title={confirmationTitle}
			description={confirmationDescription}
			confirmLabel={publishLabel}
			pendingLabel={publishLabel}
			confirmDisabled={disabled || isPending}
			isPending={false}
			error={null}
			onConfirm={() => {
				setConfirmation(null);
				onPublish();
			}}
		>
			{revisions ? <PublishEditedBy {...revisions} /> : null}
		</ConfirmDialog>
	);
}

export interface ScheduleActionsProps {
	publishingState: ContentPublishingState;
	canSchedule?: boolean;
	isScheduling?: boolean;
	isUnscheduling?: boolean;
	disabled?: boolean;
	onOpenSchedule?: () => void;
	onUnschedule?: () => void | Promise<void>;
}

export function ScheduleActions({
	publishingState,
	canSchedule,
	isScheduling,
	isUnscheduling,
	disabled: disabledProp,
	onOpenSchedule,
	onUnschedule,
}: ScheduleActionsProps) {
	const { t } = useLingui();
	const { blocked } = useRoomOperations();
	const disabled = disabledProp || blocked;
	const hasSchedule =
		publishingState === "scheduled" ||
		publishingState === "update-scheduled" ||
		publishingState === "published-scheduled";
	const showSchedule = Boolean(onOpenSchedule && (canSchedule || hasSchedule));
	const showRemove = Boolean(onUnschedule && hasSchedule);
	if (!showSchedule && !showRemove) return null;

	return (
		<div
			className={cn("mt-3 grid gap-2", showSchedule && showRemove ? "grid-cols-2" : "grid-cols-1")}
		>
			{showSchedule ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="w-full min-w-0 justify-center overflow-hidden whitespace-nowrap"
					icon={
						hasSchedule ? <CalendarDots aria-hidden="true" /> : <CalendarPlus aria-hidden="true" />
					}
					loading={isScheduling}
					disabled={disabled || isUnscheduling}
					onClick={onOpenSchedule}
				>
					{hasSchedule ? t`Change schedule` : t`Schedule`}
				</Button>
			) : null}
			{showRemove ? (
				<Button
					type="button"
					variant="secondary-destructive"
					size="sm"
					className="w-full min-w-0 justify-center overflow-hidden whitespace-nowrap"
					icon={<CalendarX aria-hidden="true" />}
					loading={isUnscheduling}
					disabled={disabled || isScheduling}
					onClick={() => void Promise.resolve(onUnschedule?.()).catch(() => undefined)}
				>
					{t`Remove schedule`}
				</Button>
			) : null}
		</div>
	);
}

/**
 * The entry's save, view, and publish actions for the editor's top bar.
 * Publish-state context lives in the settings panel's Publish section.
 *
 * Deliberately NOT memoized — it exists so high-frequency props
 * (isDirty, isSaving, isAutosaving) stop here instead of re-rendering the
 * rest of the editor.
 */
export function EditorActions({
	collectionLabel,
	isNew,
	supportsDrafts,
	isDirty,
	isSaving,
	showMobileSave = true,
	onSaveControlRemoved,
	isAutosaving,
	saveDisabled,
	sync,
	onCopyEdits,
	readOnly,
	isLive,
	hasPendingChanges,
	publishingState,
	publishingPending,
	publishDisabled,
	liveViewUrl,
	supportsPreview,
	isLoadingPreview,
	onPreview,
	onCopyPreviewLink,
	onPublish,
	onUnpublish,
	revisions,
}: EditorActionsProps) {
	const { t } = useLingui();
	const busy = isSaving || Boolean(isAutosaving);
	const savesFirstDraft = isNew && supportsDrafts;
	// In a room the button stays, as the room's status. Elsewhere it shows only with something to save.
	const showSave = sync !== undefined || isDirty || busy;
	const saveHadFocus = React.useRef(false);
	React.useLayoutEffect(() => {
		if (!showSave && saveHadFocus.current) {
			saveHadFocus.current = false;
			const active = document.activeElement;
			if (!active || active === document.body) onSaveControlRemoved?.();
		}
	}, [showSave, onSaveControlRemoved]);
	const saveVariant = (!isDirty && !busy) || sync ? "ghost" : isNew ? "primary" : "secondary";
	const saveButton = (
		<SaveButton
			announce={false}
			onFocus={() => {
				saveHadFocus.current = true;
			}}
			onBlur={(event) => {
				if (event.relatedTarget) saveHadFocus.current = false;
			}}
			type={sync ? "button" : "submit"}
			size="sm"
			variant={saveVariant}
			className={cn(
				"min-w-0 max-sm:w-full",
				!savesFirstDraft && compactBarButtonClassName,
				isNew && "max-sm:col-span-2",
				!showMobileSave && sync === undefined && "max-sm:hidden",
			)}
			labelClassName={savesFirstDraft ? undefined : "@max-2xl/editor-bar:hidden"}
			isDirty={isDirty}
			isSaving={busy}
			sync={sync === undefined ? undefined : (sync?.kind ?? null)}
			disabled={sync ? undefined : saveDisabled}
			saveLabel={savesFirstDraft ? t`Save draft` : undefined}
		/>
	);

	return (
		<div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 max-sm:contents">
			{sync !== undefined ? (
				<SyncStatus problem={sync} readOnly={readOnly} onCopyEdits={onCopyEdits}>
					{saveButton}
				</SyncStatus>
			) : (
				showSave && saveButton
			)}
			<fieldset disabled={readOnly} className="contents">
				{liveViewUrl && (
					<LinkButton
						href={liveViewUrl}
						external
						variant="ghost"
						size="sm"
						className={compactBarButtonClassName}
						icon={<ArrowSquareOut />}
					>
						<span className={compactBarLabelClassName}>{t`Live View`}</span>
					</LinkButton>
				)}
				{!isNew && supportsPreview && (
					<PreviewButton
						size="sm"
						variant="ghost"
						compact
						hasPendingChanges={hasPendingChanges}
						isLoadingPreview={isLoadingPreview}
						onPreview={onPreview}
						onCopyPreviewLink={onCopyPreviewLink}
					/>
				)}
				{!isNew && (
					<PublishActions
						collectionLabel={collectionLabel}
						isNew={isNew}
						isLive={isLive}
						hasPendingChanges={hasPendingChanges}
						publishingState={publishingState}
						isPending={publishingPending}
						disabled={publishDisabled}
						onPublish={onPublish}
						onUnpublish={onUnpublish}
						size="sm"
						compact
						revisions={revisions}
					/>
				)}
			</fieldset>
		</div>
	);
}

export interface ContentSettingsPanelProps {
	collection: string;
	item?: ContentItem | null;
	isNew?: boolean;
	manifest?: AdminManifest | null;
	/** Locale this entry is bound to (URL `?locale=` for new entries). */
	entryLocale?: string | null;
	slug: string;
	onSlugChange: (value: string) => void;
	status: string;
	supportsDrafts: boolean;
	isLive: boolean;
	hasPendingChanges: boolean;
	publishingState?: ContentPublishingState;
	publishingDisabled?: boolean;
	canSchedule?: boolean;
	isScheduling?: boolean;
	isUnscheduling?: boolean;
	onOpenSchedule?: () => void;
	onUnschedule?: () => void | Promise<void>;
	supportsRevisions: boolean;
	onPublishedAtChange?: (publishedAt: string) => void | Promise<void>;
	isUpdatingPublishedAt?: boolean;
	/** Return the request's promise to keep the confirmation open until it lands. */
	onDiscardDraft?: () => Promise<unknown> | void;
	/** Return the request's promise to keep the confirmation open until it lands. */
	onDelete?: () => Promise<unknown> | void;
	isDeleting?: boolean;
	currentUser?: CurrentUserInfo;
	adminLayout?: ListLayout;
	users?: UserListItem[];
	onAuthorChange?: (authorId: string | null) => void;
	activeBylines: BylineCreditInput[];
	inferredByline?: BylineSummary | null;
	availableBylines?: BylineSummary[];
	availableBylinesLoaded?: boolean;
	onBylinesChange: (next: BylineCreditInput[]) => void;
	onQuickCreateByline?: (input: BylineFormValues) => Promise<BylineSummary>;
	onQuickEditByline?: (bylineId: string, input: BylineFormValues) => Promise<BylineSummary>;
	i18n?: { defaultLocale: string; locales: string[] };
	translations?: TranslationSummary[];
	onTranslate?: (locale: string) => void;
	hasSeo: boolean;
	onSeoChange?: (seo: ContentSeoInput) => void | Promise<boolean>;
	/** In a co-editing room, where the SEO panel sends only the values changed here. */
	seoInRoom?: boolean;
	/** portableText editor for the document outline (null when none mounted) */
	portableTextEditor: Editor | null;
	/** When set, the panel shows the block's detail panel instead of settings */
	blockSidebarPanel: BlockSidebarPanel | null;
	onBlockSidebarClose: () => void;
	onBlockSidebarDelete: () => void;
	captureEditorDraft?: (
		access: import("../lib/sandboxed-editor-extensions.js").EditorDraftAccessDeclaration,
	) => BrowserEditorDraftRequest | null;
	onEditorDraftResponse?: (
		access: import("../lib/sandboxed-editor-extensions.js").EditorDraftAccessDeclaration,
		response: EditorDraftResponse,
	) => void;
	onEntryRefresh?: () => void | Promise<void>;
	/** Passed to every trusted editor panel; one per entry. */
	editorDraft?: ContentEditorDraft;
	/** The editor's copy of the SEO title and description, which outlives SeoPanel; one per entry. */
	seoTextBridge?: SeoTextBridge;
	/** In a room, the latest checkpoint's `_rev`, which sandboxed panels load again on. */
	roomRevision?: string | null;
	/** The entry's room, which shows who else is in the slug. */
	room?: RoomEditing | null;
}

/**
 * Content settings sidebar: publish controls, ownership, bylines,
 * translations, taxonomies, SEO, document outline, and revision history.
 *
 * Memoized — ContentEditor re-renders on every keystroke (formData state),
 * and this subtree is expensive (queries + lists). All handler props must be
 * referentially stable or the memo is defeated.
 */
export const ContentSettingsPanel = React.memo(function ContentSettingsPanel({
	collection,
	item,
	isNew,
	manifest,
	entryLocale,
	slug,
	onSlugChange,
	supportsDrafts,
	isLive,
	hasPendingChanges,
	publishingState,
	publishingDisabled,
	canSchedule,
	isScheduling,
	isUnscheduling,
	onOpenSchedule,
	onUnschedule,
	supportsRevisions,
	onPublishedAtChange,
	isUpdatingPublishedAt,
	onDiscardDraft,
	onDelete,
	isDeleting,
	currentUser,
	adminLayout = EMPTY_LIST_LAYOUT,
	users,
	onAuthorChange,
	activeBylines,
	inferredByline,
	availableBylines,
	availableBylinesLoaded,
	onBylinesChange,
	onQuickCreateByline,
	onQuickEditByline,
	i18n,
	translations,
	onTranslate,
	hasSeo,
	onSeoChange,
	seoInRoom = false,
	portableTextEditor,
	blockSidebarPanel,
	onBlockSidebarClose,
	onBlockSidebarDelete,
	captureEditorDraft,
	onEditorDraftResponse,
	onEntryRefresh,
	editorDraft,
	seoTextBridge,
	roomRevision,
	room = null,
}: ContentSettingsPanelProps) {
	const { t, i18n: lingui } = useLingui();
	const navigate = useNavigate();
	const pluginAdmins = usePluginAdmins();
	const revisionView = useRevisionViewContext();
	const viewingRevision = Boolean(revisionView?.viewingId);
	const extensionSections = React.useMemo(
		() =>
			!isNew && item
				? resolveEditorExtensionSections(
						pluginAdmins,
						manifest?.plugins,
						collection,
						currentUser?.role ?? 0,
					)
				: [],
		[collection, currentUser?.role, isNew, item, manifest?.plugins, pluginAdmins],
	);
	const trustedPanelCandidates = React.useMemo(
		() =>
			extensionSections.flatMap((section) => (section.kind === "trusted" ? [section.panel] : [])),
		[extensionSections],
	);
	const panelContext = React.useMemo(
		() =>
			!isNew && item
				? { collection, entry: item, locale: item.locale ?? entryLocale ?? undefined, editorDraft }
				: null,
		[collection, editorDraft, entryLocale, isNew, item],
	);
	const visibleTrustedPanels = useVisibleContentEditorPanels(trustedPanelCandidates, panelContext);

	const [datesOpen, setDatesOpen] = React.useState(false);
	const trash = useConfirmedRequest(onDelete);
	const { blocked: operationsBlocked } = useRoomOperations();
	const showDiscard = !isNew && supportsDrafts && hasPendingChanges && !!onDiscardDraft;
	const activeEntryLocale = item?.locale ?? entryLocale ?? undefined;
	const resolvedPublishingState =
		publishingState ??
		getContentPublishingState({ isLive, hasPendingChanges, scheduledAt: item?.scheduledAt });
	const hasApplicableTaxonomies = useHasApplicableTaxonomies(
		collection,
		activeEntryLocale,
		i18n?.defaultLocale,
	);
	const canUpdatePublishedDate =
		item?.publishedAt != null && (currentUser?.role ?? 0) >= ROLE_EDITOR && !!onPublishedAtChange;
	const contentLocale = item?.locale ?? entryLocale ?? manifest?.contentLocale?.defaultLocale;
	const usesImplicitEnglish = manifest?.contentLocale?.implicit === true && contentLocale === "en";
	const publicationEntryKey = `${item?.id ?? "new"}:${activeEntryLocale ?? ""}`;
	const showPublishingRelationship = supportsDrafts || Boolean(item?.scheduledAt);
	React.useEffect(() => setDatesOpen(false), [item?.id, item?.locale]);

	if (blockSidebarPanel) {
		// A block requesting the sidebar replaces the default sections.
		return blockSidebarPanel.type === "image" ? (
			<ImageDetailPanel
				attributes={blockSidebarPanel.attrs as unknown as ImageAttributes}
				onUpdate={(attrs) => blockSidebarPanel.onUpdate(attrs)}
				onReplace={(attrs) =>
					blockSidebarPanel.onReplace(attrs as unknown as Record<string, unknown>)
				}
				onDelete={onBlockSidebarDelete}
				onClose={onBlockSidebarClose}
				inlineClassName="rounded-none border-0"
				stickyFooter
				inline
			/>
		) : blockSidebarPanel.type === "gallery" ? (
			<div className="p-4">
				<GalleryDetailPanel
					attributes={blockSidebarPanel.attrs as unknown as GalleryAttributes}
					onUpdate={(attrs) => blockSidebarPanel.onUpdate(attrs)}
					onDelete={onBlockSidebarDelete}
					onClose={onBlockSidebarClose}
					inline
				/>
			</div>
		) : null;
	}

	const slugInput = (
		<Input
			dir="ltr"
			label={t`Slug`}
			data-settings-field="slug"
			value={slug}
			onChange={(event) => onSlugChange(event.target.value)}
			placeholder="my-post-slug"
		/>
	);

	return (
		// The Kumo Sidebar wrapper sets `whitespace-nowrap` for its collapse
		// animation, which would stop long field descriptions from wrapping.
		<div className="flex flex-col whitespace-normal [&_input]:text-base [&_input]:font-normal [&_textarea]:text-base [&_textarea]:font-normal [&_[role=combobox]]:text-base">
			<ContentSettingsSections layout={adminLayout}>
				{!(isNew && !supportsDrafts) && (
					<ContentSettingsSection id="publish">
						<div className="p-4">
							<Text as="h3" DANGEROUS_className="mb-4 font-semibold">
								{t`Publish`}
							</Text>
							{showPublishingRelationship || item ? (
								<LayerCard
									render={<div role="group" aria-label={t`Publishing summary`} />}
									className="overflow-hidden p-0"
								>
									{showPublishingRelationship ? (
										<PublishingVersionRelationship
											publishingState={resolvedPublishingState}
											isNew={isNew}
											supportsDrafts={supportsDrafts}
											scheduledAt={item?.scheduledAt}
											locale={lingui.locale}
											onDiscardDraft={showDiscard ? onDiscardDraft : undefined}
											discardDisabled={viewingRevision}
										/>
									) : null}

									{item ? (
										<div
											data-testid="content-timestamps"
											className={cn(
												"px-3 py-1.5",
												showPublishingRelationship && "border-t border-kumo-line",
											)}
										>
											{item.publishedAt ? (
												<dl>
													{canUpdatePublishedDate && onPublishedAtChange ? (
														<div
															data-emdash-outside="publishedAt"
															data-settings-field="publishedAt"
														>
															<dt className="sr-only">{t`Publication date`}</dt>
															<dd>
																<PublicationDateDialog
																	entryKey={publicationEntryKey}
																	publishedAt={item.publishedAt}
																	label={t`Publication date`}
																	formattedValue={formatPublishingInstant(
																		item.publishedAt,
																		lingui.locale,
																	)}
																	isPending={isUpdatingPublishedAt}
																	onPublishedAtChange={onPublishedAtChange}
																/>
															</dd>
														</div>
													) : (
														<TimestampRow label={t`Publication date`}>
															<TimestampValue value={item.publishedAt} locale={lingui.locale} />
														</TimestampRow>
													)}
												</dl>
											) : null}

											<Collapsible.Root open={datesOpen} onOpenChange={setDatesOpen}>
												<Collapsible.Trigger
													render={
														<Button
															type="button"
															variant="ghost"
															className={cn(
																"-mx-2 h-9 w-[calc(100%+1rem)] min-w-0 justify-between overflow-hidden whitespace-nowrap px-2 py-1.5 font-normal",
																item.publishedAt && "mt-1",
															)}
														/>
													}
												>
													<Text as="span" variant="secondary" size="xs">
														{t`Created and updated`}
													</Text>
													<CaretDown
														className={cn(
															"size-3 transition-transform duration-150 ease-out motion-reduce:transition-none",
															datesOpen && "rotate-180",
														)}
														aria-hidden="true"
													/>
												</Collapsible.Trigger>
												<Collapsible.Panel
													className="overflow-hidden transition-[height] duration-150 ease-out [&[hidden]:not([hidden='until-found'])]:hidden motion-reduce:transition-none"
													style={({ transitionStatus }) => ({
														height:
															transitionStatus === "starting" || transitionStatus === "ending"
																? 0
																: "var(--collapsible-panel-height)",
													})}
												>
													<dl className="grid gap-1.5 px-0 pt-1.5 pb-0.5">
														<TimestampRow label={t`Created`} size="xs">
															<TimestampValue
																value={item.createdAt}
																locale={lingui.locale}
																size="xs"
															/>
														</TimestampRow>
														<TimestampRow label={t`Updated`} size="xs">
															<TimestampValue
																value={item.updatedAt}
																locale={lingui.locale}
																size="xs"
															/>
														</TimestampRow>
													</dl>
												</Collapsible.Panel>
											</Collapsible.Root>
										</div>
									) : null}
								</LayerCard>
							) : null}
							<ScheduleActions
								publishingState={resolvedPublishingState}
								canSchedule={canSchedule}
								isScheduling={isScheduling}
								isUnscheduling={isUnscheduling}
								disabled={publishingDisabled}
								onOpenSchedule={onOpenSchedule}
								onUnschedule={onUnschedule}
							/>
						</div>
					</ContentSettingsSection>
				)}

				<ContentSettingsSection id="url-language">
					<div className="p-4">
						<Text as="h3" DANGEROUS_className="mb-4 font-semibold">
							{t`URL & language`}
						</Text>
						<div className="grid gap-4">
							{room ? (
								<div data-co-editing-field="slug" className="relative">
									{slugInput}
									<FieldPresence room={room} field="slug" />
								</div>
							) : (
								slugInput
							)}
							{contentLocale ? (
								<div className="flex items-center justify-between gap-3">
									<div className="flex items-center gap-1.5">
										<Label>{t`Content language`}</Label>
										{usesImplicitEnglish ? (
											<HelpTooltip
												help={t`English is used because no content language is configured. Content language is stored with the entry and is separate from your admin language.`}
												ariaLabel={t`Why English is used`}
											/>
										) : null}
									</div>
									<div className="flex items-center gap-2">
										<Text as="span">{getLocaleLabel(contentLocale)}</Text>
										<Badge variant="secondary">{contentLocale.toUpperCase()}</Badge>
									</div>
								</div>
							) : null}
						</div>
					</div>
				</ContentSettingsSection>

				{currentUser && currentUser.role >= ROLE_EDITOR && users && users.length > 0 && (
					<ContentSettingsSection id="ownership">
						<div className="p-4">
							<Text as="h3" DANGEROUS_className="mb-4 font-semibold">
								{t`Ownership`}
							</Text>
							<div data-emdash-outside="author">
								<AuthorSelector
									authorId={item?.authorId || null}
									users={users}
									onChange={onAuthorChange}
								/>
							</div>
						</div>
					</ContentSettingsSection>
				)}

				{currentUser && currentUser.role >= ROLE_EDITOR && (
					<ContentSettingsSection id="bylines">
						<div className="p-4" data-emdash-outside="bylines">
							<div className="mb-4 flex items-center gap-1.5 pe-10">
								<Text as="h3" DANGEROUS_className="font-semibold">
									{t`Bylines`}
								</Text>
								<HelpTooltip
									help={t`Shown to readers in this order.`}
									ariaLabel={t`Why are bylines shown in this order?`}
								/>
							</div>
							<BylineCreditsEditor
								key={`${collection}:${item?.id ?? "new"}:${item?.locale ?? entryLocale ?? ""}`}
								credits={activeBylines}
								inferredByline={inferredByline}
								bylines={availableBylines ?? []}
								selectedBylineDetails={item?.bylines
									?.filter((entry) => entry.source !== "inferred")
									.map((entry) => entry.byline)}
								bylinesLoaded={availableBylinesLoaded}
								onChange={onBylinesChange}
								onQuickCreate={onQuickCreateByline}
								onQuickEdit={onQuickEditByline}
								// Existing entry: use its own locale. New entry: use the
								// URL `?locale=` (passed in via `entryLocale`).
								entryLocale={item?.locale ?? entryLocale}
								i18n={i18n}
							/>
						</div>
					</ContentSettingsSection>
				)}

				{i18n && item && !isNew && (
					<ContentSettingsSection id="translations">
						<div className="p-4">
							<TranslationsPanel
								locales={i18n.locales}
								defaultLocale={i18n.defaultLocale}
								currentLocale={item.locale ?? undefined}
								translations={translations ?? []}
								onOpen={(tr) =>
									navigate({
										to: "/content/$collection/$id",
										params: { collection, id: tr.id },
										search: { locale: tr.locale },
									})
								}
								onCreate={onTranslate}
							/>
						</div>
					</ContentSettingsSection>
				)}

				{item && hasApplicableTaxonomies && (
					<ContentSettingsSection id="taxonomies">
						<div data-emdash-outside="terms">
							<TaxonomySidebar
								className="p-4"
								collection={collection}
								entryId={item.id}
								entryLocale={activeEntryLocale}
								defaultLocale={i18n?.defaultLocale}
								canManageTaxonomies={(currentUser?.role ?? 0) >= ROLE_EDITOR}
							/>
						</div>
					</ContentSettingsSection>
				)}

				{hasSeo && !isNew && onSeoChange && (
					<ContentSettingsSection id="seo">
						<div className="p-4" data-emdash-outside="seo">
							<Text as="h3" DANGEROUS_className="mb-4 font-semibold">
								{t`SEO`}
							</Text>
							<SeoPanel
								contentKey={item?.id ?? `new:${collection}`}
								seo={item?.seo}
								onChange={onSeoChange}
								inRoom={seoInRoom}
								defaultTitle={
									item
										? getSeoFallbackTitle(item.data, manifest?.collections[collection]?.titleField)
										: null
								}
								defaultDescription={
									typeof item?.data?.excerpt === "string" ? item.data.excerpt : null
								}
								textBridge={seoTextBridge}
							/>
						</div>
					</ContentSettingsSection>
				)}

				{item &&
					extensionSections.map(({ kind, id: sectionId, pluginId, panel }) => {
						const title = declaredLabelTranslator(lingui, (id) => lingui._(id))(
							panel.extension.title,
						);
						if (kind === "sandboxed") {
							const extension = panel.extension;
							return (
								<ContentSettingsSection key={sectionId} id={sectionId}>
									<div className="min-w-0 p-4">
										<ContentEditorPanelBoundary
											key={`${collection}:${item.id}:${item.locale ?? entryLocale ?? ""}`}
											pluginId={pluginId}
											panelId={extension.id}
										>
											<SandboxedContentEditorPanel
												pluginId={pluginId}
												panelId={extension.id}
												title={title}
												collection={collection}
												entryId={item.id}
												locale={item.locale ?? entryLocale}
												versionToken={roomRevision ?? item._rev ?? item.updatedAt}
												draftAccess={extension.draft}
												captureDraft={captureEditorDraft}
												onDraftResponse={onEditorDraftResponse}
												onEntryRefresh={onEntryRefresh}
											/>
										</ContentEditorPanelBoundary>
									</div>
								</ContentSettingsSection>
							);
						}
						if (!visibleTrustedPanels.includes(panel)) return null;
						const extension = panel.extension;
						const Panel = extension.component;

						return (
							<ContentSettingsSection key={sectionId} id={sectionId}>
								<div className="min-w-0 p-4">
									<Text as="h3" DANGEROUS_className="mb-4 font-semibold">
										{title}
									</Text>
									<ContentEditorPanelBoundary
										key={`${collection}:${item.id}`}
										pluginId={pluginId}
										panelId={extension.id}
									>
										<div className="min-w-0 max-w-full">
											<Panel
												collection={collection}
												entry={item}
												locale={item.locale ?? entryLocale ?? undefined}
												editorDraft={editorDraft}
											/>
										</div>
									</ContentEditorPanelBoundary>
								</div>
							</ContentSettingsSection>
						);
					})}

				{portableTextEditor && (
					<ContentSettingsSection id="outline">
						<div
							className="p-4"
							// A heading moves the caret in the editor, so the editor has to be back on screen
							// before the outline handles the click. The section toggle stays in the view.
							onClickCapture={
								viewingRevision && revisionView
									? (event) => {
											if (
												event.target instanceof Element &&
												event.target.closest("button:not([aria-expanded])")
											) {
												flushSync(revisionView.exit);
											}
										}
									: undefined
							}
						>
							<DocumentOutline editor={portableTextEditor} />
						</div>
					</ContentSettingsSection>
				)}

				{!isNew && item && supportsRevisions && (
					<ContentSettingsSection id="revisions">
						<div className="p-4">
							<RevisionHistory collection={collection} entryId={item.id} />
						</div>
					</ContentSettingsSection>
				)}
			</ContentSettingsSections>

			{!isNew &&
				onDelete && (
					// The editor's Customize sidebar link follows this group and adds the bottom padding.
					<div data-testid="content-trash-actions" className="border-t bg-kumo-base px-4 pt-4 pb-2">
						<Button
							type="button"
							variant="ghost"
							className="w-full bg-kumo-danger/10 text-kumo-danger hover:bg-kumo-danger/10 hover:text-kumo-danger"
							disabled={isDeleting || operationsBlocked}
							icon={isDeleting ? <Loader size="sm" /> : <Trash />}
							onClick={trash.show}
						>
							{t`Move to Trash`}
						</Button>
						<ConfirmDialog
							{...trash.dialog}
							undoable
							title={t`Move to Trash?`}
							description={t`This will move the item to trash. You can restore it later from the trash.`}
							confirmLabel={t`Move to Trash`}
							pendingLabel={t`Moving to trash...`}
						/>
					</div>
				)}
		</div>
	);
});

interface AuthorSelectorProps {
	authorId: string | null;
	users: UserListItem[];
	onChange?: (authorId: string | null) => void;
}

function AuthorSelector({ authorId, users, onChange }: AuthorSelectorProps) {
	const { t } = useLingui();
	const currentAuthor = users.find((u) => u.id === authorId);

	const authorItems: Record<string, string> = { unassigned: t`Unassigned` };
	for (const user of users) {
		authorItems[user.id] = user.name || user.email;
	}

	return (
		<div className="space-y-2">
			<Select
				aria-label={t`Author`}
				className="w-full"
				value={authorId || "unassigned"}
				onValueChange={(value) =>
					onChange?.(value === "unassigned" || value === null ? null : value)
				}
				items={authorItems}
			>
				<Select.Option value="unassigned">
					<span className="text-kumo-subtle">{t`Unassigned`}</span>
				</Select.Option>
				{users.map((user) => (
					<Select.Option key={user.id} value={user.id}>
						<span className="flex items-center gap-2">
							{user.name || user.email}
							{user.name && (
								<span className="text-xs text-kumo-subtle">
									(<bdi dir="ltr">{user.email}</bdi>)
								</span>
							)}
						</span>
					</Select.Option>
				))}
			</Select>
			{currentAuthor && (
				<p className="text-xs text-kumo-subtle">
					<bdi dir="ltr">{currentAuthor.email}</bdi>
				</p>
			)}
		</div>
	);
}
