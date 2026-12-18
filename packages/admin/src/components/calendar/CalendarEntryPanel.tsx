import { Button, LinkButton, SkeletonLine, useKumoToastManager } from "@cloudflare/kumo";
import { Dialog, Drawer } from "@cloudflare/kumo/primitives";
import { useLingui } from "@lingui/react/macro";
import {
	ArrowsClockwise,
	ArrowSquareOut,
	CalendarDots,
	CheckCircle,
	CircleDashed,
	CircleHalf,
	Clock,
	ClockCounterClockwise,
	Eye,
	PaperPlaneTilt,
	PencilSimple,
	Signature,
	Translate,
	WarningCircle,
	X,
	type Icon,
} from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import type { AdminManifest } from "../../lib/api/client.js";
import {
	fetchContent,
	fetchTranslations,
	getPreviewUrl,
	publishContent,
	scheduleContent,
	unscheduleContent,
} from "../../lib/api/content.js";
import type { CurrentUser } from "../../lib/api/current-user.js";
import {
	formatTimeAgo,
	formatTimeUntil,
	type CalendarDisplay,
	type CalendarItem,
	type CalendarState,
} from "../../lib/calendar.js";
import { canPublishEntry } from "../../lib/content-permissions.js";
import { invalidateContentViews } from "../../lib/invalidate-content-views.js";
import { openPreviewWindow } from "../../lib/preview-window.js";
import { contentUrl, editorPreviewUrl } from "../../lib/url.js";
import { cn } from "../../lib/utils.js";
import { getLocaleLabel } from "../../locales/index.js";
import { getMutationError } from "../DialogError.js";
import { PublishingScheduleDialog } from "../PublishingDateTimeEditor.js";
import { RouterLinkButton } from "../RouterLinkButton.js";
import {
	CALENDAR_STATE_LABELS,
	CalendarCollectionTag,
	CalendarStateIcon,
} from "./CalendarEntry.js";

const STATE_TEXT: Record<CalendarState, string> = {
	published: "text-kumo-success",
	scheduled: "text-kumo-info",
	update: "text-kumo-info",
	overdue: "text-kumo-warning",
};

/**
 * Presses outside the panel that land in one of these do their own thing
 * (open another entry, change the month, open a menu) instead of closing it.
 * Closing goes back in history, which would undo a navigation made by the
 * same press.
 */
const KEEPS_PANEL_OPEN =
	"a[href], button, input, select, textarea, label, [role=button], [role=tab], [role=dialog], [role=menu], [role=listbox]";

export interface CalendarEntryPanelProps {
	/** The open entry; undefined closes the panel. */
	item: CalendarItem | undefined;
	display: CalendarDisplay;
	now: number;
	/** Narrow layouts show the panel as a bottom sheet over the page. */
	compact: boolean;
	/** On wide layouts, the element beside the calendar that the panel fills. */
	dock?: HTMLElement | null;
	i18n: AdminManifest["i18n"];
	basePath?: AdminManifest["basePath"];
	/** Each collection's public URL pattern, for View live. */
	urlPatterns: Readonly<Record<string, string | undefined>>;
	user: CurrentUser | undefined;
	collections: AdminManifest["collections"];
	/** The entry link to focus when the panel closes, if it is still on the page. */
	returnFocus?: React.RefObject<HTMLElement | null>;
	onClose: () => void;
	/** Called after the entry gets a new schedule, with its new time. */
	onRescheduled: (item: CalendarItem, scheduledAt: string) => void;
}

/**
 * An entry's details and publishing actions beside the calendar. On wide
 * layouts the calendar stays usable beside it, so picking another entry
 * switches the panel and pressing empty space closes it; on phones it is a
 * bottom sheet that swipes down to close.
 */
export function CalendarEntryPanel(props: CalendarEntryPanelProps) {
	const { item, compact, dock, returnFocus, onClose } = props;
	// The panel keeps its content while it slides out.
	const [shown, setShown] = React.useState(item);
	if (item && item !== shown) setShown(item);
	const content = shown && <CalendarEntryPanelContent key={shown.key} {...props} item={shown} />;
	const finalFocus = () => (returnFocus?.current?.isConnected ? returnFocus.current : true);

	if (compact) {
		return (
			<Drawer.Root
				open={Boolean(item)}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
			>
				<Drawer.Portal>
					<Drawer.Backdrop className="fixed inset-0 bg-kumo-recessed opacity-80 transition-opacity duration-300 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none" />
					<Drawer.Viewport className="fixed inset-0 flex items-end">
						<Drawer.Popup
							finalFocus={finalFocus}
							className="flex max-h-[85dvh] w-full max-w-none! translate-y-(--drawer-swipe-movement-y) flex-col rounded-t-xl bg-kumo-base text-kumo-default shadow-xl outline-none transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:translate-y-full data-starting-style:translate-y-full data-swiping:duration-0 motion-reduce:transition-none"
						>
							{content}
						</Drawer.Popup>
					</Drawer.Viewport>
				</Drawer.Portal>
			</Drawer.Root>
		);
	}

	return (
		<Dialog.Root
			open={Boolean(item)}
			modal={false}
			onOpenChange={(open, eventDetails) => {
				if (open) return;
				const { reason, event } = eventDetails;
				// Focus may leave the panel, so keyboard users can move on to another entry.
				// Without a backdrop, a finger moving outside the panel counts as a press,
				// but it is scrolling the page.
				if (
					reason === "focus-out" ||
					(reason === "outside-press" &&
						(event.type === "touchmove" ||
							(event.target instanceof Element && event.target.closest(KEEPS_PANEL_OPEN))))
				) {
					eventDetails.cancel();
					return;
				}
				onClose();
			}}
		>
			<Dialog.Portal container={dock ?? undefined} className={dock ? "h-full" : undefined}>
				<Dialog.Popup
					finalFocus={finalFocus}
					className={cn(
						"flex flex-col bg-kumo-base text-kumo-default outline-none motion-reduce:transition-none",
						dock
							? // The dock animates its width, so the panel keeps its own.
								"h-full w-96 border-s border-kumo-line transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0"
							: "fixed end-0 top-0 h-full w-full max-w-md border-s border-kumo-line shadow-xl transition-transform duration-200 ease-out data-ending-style:ltr:translate-x-full data-ending-style:rtl:-translate-x-full data-starting-style:ltr:translate-x-full data-starting-style:rtl:-translate-x-full",
					)}
				>
					{content}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function CalendarEntryPanelContent({
	item,
	display,
	now,
	compact,
	i18n,
	basePath,
	urlPatterns,
	user,
	collections,
	onClose,
	onRescheduled,
}: CalendarEntryPanelProps & { item: CalendarItem }) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const [scheduleOpen, setScheduleOpen] = React.useState(false);
	// In the sheet, the body is where a mouse drag selects text instead of swiping the sheet away.
	const Body = compact ? Drawer.Content : "div";
	const [previewing, setPreviewing] = React.useState(false);

	const locale = i18n ? item.locale : undefined;
	const details = useQuery({
		queryKey: ["content", item.collection, item.id, { locale }],
		queryFn: () => fetchContent(item.collection, item.id, { locale }),
		staleTime: 0,
	});
	const translations = useQuery({
		queryKey: ["translations", item.collection, item.id],
		queryFn: () => fetchTranslations(item.collection, item.id),
		enabled: display.showLocale,
	});

	const entry = details.data;
	const canPublish = Boolean(entry && canPublishEntry(user, { authorId: entry.authorId ?? null }));
	const scheduled = item.kind === "scheduled";
	const supportsScheduling = !collections[item.collection]?.supports?.includes("no-scheduling");
	const title = item.title;
	const editorLink = {
		to: "/content/$collection/$id",
		params: { collection: item.collection, id: item.id },
		search: { locale: item.locale },
	} as const;

	const refresh = () => {
		void invalidateContentViews(queryClient);
	};
	const reportError = (errorTitle: string, error: unknown) => {
		toastManager.add({ title: errorTitle, description: getMutationError(error), variant: "error" });
	};

	const publish = useMutation({
		mutationFn: () =>
			publishContent(item.collection, item.id, { locale: item.locale, _rev: entry?._rev }),
		onSuccess: () => {
			refresh();
			toastManager.add({ title: t`Published`, description: t`${title} is now live.` });
			onClose();
		},
		onError: (error) => reportError(t`Could not publish`, error),
	});
	const unschedule = useMutation({
		mutationFn: () => unscheduleContent(item.collection, item.id, { locale: item.locale }),
		onSuccess: () => {
			refresh();
			toastManager.add({
				title: t`Schedule removed`,
				description:
					item.status === "published"
						? t`The scheduled changes to ${title} stay as a draft.`
						: t`${title} is a draft again.`,
			});
			onClose();
		},
		onError: (error) => reportError(t`Could not remove the schedule`, error),
	});
	const reschedule = useMutation({
		mutationFn: (scheduledAt: string) =>
			scheduleContent(item.collection, item.id, scheduledAt, { locale: item.locale }),
		onSuccess: (_changed, scheduledAt) => {
			refresh();
			const when = display.formatDateTime(Date.parse(scheduledAt));
			toastManager.add({ title: t`Rescheduled`, description: t`${title} now goes live ${when}.` });
			onRescheduled(item, scheduledAt);
		},
	});

	const openPreview = async () => {
		setPreviewing(true);
		try {
			const result = await getPreviewUrl(item.collection, item.id);
			const fallback = contentUrl(
				item.collection,
				entry?.slug || item.id,
				urlPatterns[item.collection],
				{
					locale: item.locale,
					i18n,
					id: item.id,
					date: entry?.publishedAt,
					basePath,
				},
			);
			openPreviewWindow(result?.url ?? fallback, item.collection, item.id);
		} finally {
			setPreviewing(false);
		}
	};
	const liveUrl =
		item.state === "published" && entry?.slug
			? editorPreviewUrl(
					contentUrl(item.collection, entry.slug, urlPatterns[item.collection], {
						locale: item.locale,
						i18n,
						id: item.id,
						date: entry.publishedAt,
						basePath,
					}),
				)
			: undefined;

	const others = (translations.data?.translations ?? []).filter(
		(translation) => translation.locale !== item.locale,
	);
	const bylines = new Intl.ListFormat(display.locale, { type: "conjunction" }).format(
		(entry?.bylines ?? [])
			.toSorted((a, b) => a.sortOrder - b.sortOrder)
			.map((credit) => credit.byline.displayName),
	);
	const time = display.formatDateTime(item.time);
	const viewerTime = display.formatViewerTime(item.time);
	const lateness = formatTimeAgo(now - item.time, display.locale);
	const countdown = formatTimeUntil(item.time - now, display.locale);
	const updatedAt = entry ? Date.parse(entry.updatedAt) : Number.NaN;
	const edited = Number.isNaN(updatedAt)
		? undefined
		: formatTimeAgo(now - updatedAt, display.locale);
	const livePublishedAt = entry?.publishedAt ? Date.parse(entry.publishedAt) : Number.NaN;
	const liveSince = Number.isNaN(livePublishedAt)
		? undefined
		: display.formatDateTime(livePublishedAt);

	return (
		<>
			{compact && (
				<span
					aria-hidden="true"
					className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-kumo-fill"
				/>
			)}
			<div className="flex shrink-0 items-center justify-between gap-3 ps-5 pe-3 pt-3 sm:ps-6">
				<CalendarCollectionTag slug={item.collection} display={display} />
				<Dialog.Close
					render={
						<Button
							variant="ghost"
							shape="square"
							size="sm"
							aria-label={t`Close`}
							icon={<X aria-hidden="true" />}
						/>
					}
				/>
			</div>

			<Body className="flex-1 overflow-y-auto px-5 pt-3 pb-6 sm:px-6">
				<Dialog.Title
					dir="auto"
					className="text-2xl leading-tight font-semibold tracking-tight break-words"
				>
					{title}
				</Dialog.Title>

				<dl className="mt-5 grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-3 gap-y-3 text-sm">
					<PanelProperty icon={CircleHalf} label={t`State`}>
						<span
							className={cn("inline-flex items-center gap-1.5 font-medium", STATE_TEXT[item.state])}
						>
							<CalendarStateIcon state={item.state} />
							{t(CALENDAR_STATE_LABELS[item.state])}
						</span>
					</PanelProperty>
					<PanelProperty
						icon={Clock}
						label={
							scheduled
								? item.state === "overdue"
									? t`Was due`
									: t`Goes live`
								: t(CALENDAR_STATE_LABELS.published)
						}
					>
						<span className="tabular-nums">{time}</span>
						{display.viewerZoneDiffers && (
							<span className="block text-xs text-kumo-subtle tabular-nums">
								{t`Your time: ${viewerTime}`}
							</span>
						)}
					</PanelProperty>
					{display.showLocale && (
						<PanelProperty icon={Translate} label={t`Locale`}>
							<span className="inline-flex items-center gap-1.5">
								{getLocaleLabel(item.locale)}
								<LocaleCode locale={item.locale} />
							</span>
							{others.length > 0 && (
								<span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-kumo-subtle">
									{t`Translations:`}
									{others.map((translation) => (
										<span key={translation.id}>
											<LocaleCode locale={translation.locale} />
											<span className="sr-only">{getLocaleLabel(translation.locale)}</span>
										</span>
									))}
								</span>
							)}
						</PanelProperty>
					)}
					{bylines && (
						<PanelProperty icon={Signature} label={t`Bylines`}>
							{bylines}
						</PanelProperty>
					)}
					<PanelProperty icon={ClockCounterClockwise} label={t`Last edited`}>
						{details.isPending ? <SkeletonLine minWidth={30} maxWidth={45} /> : (edited ?? "—")}
					</PanelProperty>
				</dl>

				{details.isError && (
					<p className="mt-4 text-sm text-kumo-danger">{t`Could not load this entry's details.`}</p>
				)}

				{scheduled && (
					<>
						<hr className="my-6 border-kumo-line" />
						<h3 className="mb-4 text-sm font-semibold">{t`Publishing`}</h3>
						{item.state === "overdue" && (
							<p className="flex gap-2.5 rounded-md bg-kumo-warning-tint px-3 py-2.5 text-sm leading-5">
								<WarningCircle
									aria-hidden="true"
									className="mt-0.5 size-4 shrink-0 text-kumo-warning"
								/>
								<span>
									{t`This entry was due ${lateness} but hasn't published. Scheduled publishing may not be running.`}
								</span>
							</p>
						)}
						{item.state === "scheduled" && (
							<PanelTimeline
								steps={[
									{ icon: CircleDashed, tone: "neutral", title: t`Draft` },
									{
										icon: CalendarDots,
										tone: "info",
										title: t`Scheduled`,
										detail: t`Goes live ${countdown}`,
									},
								]}
							/>
						)}
						{item.state === "update" && (
							<PanelTimeline
								steps={[
									{
										icon: CheckCircle,
										tone: "success",
										title: t`Live version`,
										detail: liveSince && t`Published ${liveSince}`,
									},
									{
										icon: ArrowsClockwise,
										tone: "info",
										title: t`Scheduled changes`,
										detail: t`Go live ${countdown}`,
									},
								]}
							/>
						)}
						{canPublish && (
							<div className="mt-5 flex flex-wrap gap-2">
								{item.state === "overdue" && (
									<Button
										variant="primary"
										icon={<PaperPlaneTilt aria-hidden="true" className="rtl:-scale-x-100" />}
										loading={publish.isPending}
										disabled={unschedule.isPending}
										onClick={() => publish.mutate()}
									>
										{t`Publish now`}
									</Button>
								)}
								{supportsScheduling && (
									<Button
										variant="secondary"
										icon={<CalendarDots aria-hidden="true" />}
										disabled={publish.isPending || unschedule.isPending}
										onClick={() => setScheduleOpen(true)}
									>
										{t`Reschedule`}
									</Button>
								)}
								<Button
									variant="secondary-destructive"
									loading={unschedule.isPending}
									disabled={publish.isPending}
									onClick={() => unschedule.mutate()}
								>
									{t`Remove schedule`}
								</Button>
							</div>
						)}
					</>
				)}
			</Body>

			<div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-kumo-line px-5 py-3 sm:px-6">
				<RouterLinkButton
					{...editorLink}
					variant="secondary"
					icon={<PencilSimple aria-hidden="true" />}
				>
					{t`Open in editor`}
				</RouterLinkButton>
				{scheduled && (
					<Button
						variant="secondary"
						icon={<Eye aria-hidden="true" />}
						loading={previewing}
						onClick={() => void openPreview()}
					>
						{item.state === "update" ? t`Preview changes` : t`Preview`}
					</Button>
				)}
				{liveUrl && (
					<LinkButton
						href={liveUrl}
						external
						variant="secondary"
						icon={<ArrowSquareOut aria-hidden="true" className="rtl:-scale-x-100" />}
					>
						{t`View live`}
					</LinkButton>
				)}
			</div>

			{scheduled && canPublish && supportsScheduling && (
				<PublishingScheduleDialog
					open={scheduleOpen}
					entryKey={item.key}
					scheduledAt={item.at}
					isLive={item.status === "published"}
					isPending={reschedule.isPending}
					onOpenChange={setScheduleOpen}
					onSchedule={async (scheduledAt) => {
						await reschedule.mutateAsync(scheduledAt);
					}}
				/>
			)}
		</>
	);
}

function PanelProperty({
	icon: PropertyIcon,
	label,
	children,
}: {
	icon: Icon;
	label: string;
	children: React.ReactNode;
}) {
	return (
		<>
			<dt className="flex items-start gap-2 text-kumo-subtle">
				<span className="flex h-lh shrink-0 items-center">
					<PropertyIcon aria-hidden="true" className="size-4" />
				</span>
				<span className="min-w-0">{label}</span>
			</dt>
			<dd className="min-w-0 break-words">{children}</dd>
		</>
	);
}

function LocaleCode({ locale }: { locale: string }) {
	return (
		<span
			aria-hidden="true"
			className="rounded-sm bg-kumo-fill px-1 text-[10px] leading-4 font-semibold tracking-wide text-kumo-subtle uppercase"
		>
			{locale}
		</span>
	);
}

type PanelTone = "neutral" | "info" | "success";

const TONE_TINTS: Record<PanelTone, string> = {
	neutral: "bg-kumo-fill text-kumo-subtle",
	info: "bg-kumo-info-tint text-kumo-info",
	success: "bg-kumo-success-tint text-kumo-success",
};

function PanelTimeline({
	steps,
}: {
	steps: ReadonlyArray<{ icon: Icon; tone: PanelTone; title: string; detail?: string | false }>;
}) {
	return (
		<ol className="grid">
			{steps.map((step, index) => {
				const StepIcon = step.icon;
				return (
					<li
						key={step.title}
						className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-3 pb-5 last:pb-0"
					>
						{index < steps.length - 1 && (
							<span
								aria-hidden="true"
								className="absolute start-3 top-7 bottom-1 w-px -translate-x-1/2 bg-kumo-line rtl:translate-x-1/2"
							/>
						)}
						<span
							aria-hidden="true"
							className={cn("grid size-6 place-items-center rounded-full", TONE_TINTS[step.tone])}
						>
							<StepIcon className="size-3.5" />
						</span>
						<span className="grid gap-0.5 text-sm">
							<span className="leading-6 font-medium">{step.title}</span>
							{step.detail && <span className="text-kumo-subtle">{step.detail}</span>}
						</span>
					</li>
				);
			})}
		</ol>
	);
}
