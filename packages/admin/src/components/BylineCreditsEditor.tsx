import {
	Badge,
	Button,
	Collapsible,
	DropdownMenu,
	Input,
	LayerCard,
	Loader,
	Text,
	cn,
} from "@cloudflare/kumo";
import { Popover } from "@cloudflare/kumo/primitives/popover";
import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	type DragStartEvent,
	KeyboardSensor,
	type Modifier,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	sortableKeyboardCoordinates,
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLingui } from "@lingui/react/macro";
import {
	DotsSixVertical,
	DotsThree,
	PencilSimple,
	Plus,
	Tag,
	UserMinus,
} from "@phosphor-icons/react";
import * as React from "react";

import type { BylineCreditInput, BylineSummary } from "../lib/api";
import {
	BylineDirectoryContext,
	useBylineDirectory,
	useBylineSearch,
} from "../lib/byline-directory.js";
import { BylineFormDialog, isSameByline, type BylineFormValues } from "./BylineFormDialog.js";
import { BylineAvatar } from "./ContentBylines.js";
import {
	LAYER_MENU,
	LAYER_MENU_ACTION,
	LAYER_MENU_ACTION_ICON,
	LAYER_MENU_BODY,
	LAYER_MENU_BODY_SPARE,
	LAYER_MENU_INPUT,
	LAYER_MENU_ITEM,
	LAYER_MENU_LIST,
	LAYER_MENU_MOTION,
	LAYER_MENU_SEARCH,
	LAYER_MENU_SEARCH_ALONE,
	LAYER_MENU_WORDS,
	LayerMenuNote,
	LayerMenuValue,
	ignoreHeldEnter,
	keepMenuHeight,
	onRowMouseMove,
} from "./LayerMenu.js";
import { RouterLinkButton } from "./RouterLinkButton.js";

const restrictToBylineList: Modifier = ({ activeNodeRect, containerNodeRect, transform }) => {
	if (!containerNodeRect || !activeNodeRect) return { ...transform, x: 0 };
	const minY = containerNodeRect.top - activeNodeRect.top;
	const maxY = containerNodeRect.bottom - activeNodeRect.bottom;
	return {
		...transform,
		x: 0,
		y: Math.min(maxY, Math.max(minY, transform.y)),
	};
};

/** The byline the form dialog opened for: an existing one, or a new one with a starting name. */
interface BylineFormTarget {
	byline: BylineSummary | null;
	displayName: string;
	submit: (values: BylineFormValues) => Promise<BylineSummary>;
}

export interface BylineCreditsEditorProps {
	credits: BylineCreditInput[];
	inferredByline?: BylineSummary | null;
	bylines: BylineSummary[];
	selectedBylineDetails?: BylineSummary[];
	bylinesLoaded?: boolean;
	onChange: (bylines: BylineCreditInput[]) => void;
	onQuickCreate?: (input: BylineFormValues) => Promise<BylineSummary>;
	onQuickEdit?: (bylineId: string, input: BylineFormValues) => Promise<BylineSummary>;
	entryLocale?: string | null;
	i18n?: { defaultLocale: string; locales: string[] } | null;
}

export function BylineCreditsEditor({
	credits,
	inferredByline,
	bylines,
	selectedBylineDetails,
	bylinesLoaded = true,
	onChange,
	onQuickCreate,
	onQuickEdit,
	entryLocale,
	i18n,
}: BylineCreditsEditorProps) {
	const { t } = useLingui();
	const [chooserOpen, setChooserOpen] = React.useState(false);
	const [search, setSearch] = React.useState("");
	/** The row Enter adds, once one was pointed at or moved to. Until then it's the first match. */
	const [activeRow, setActiveRow] = React.useState<number | null>(null);
	const [announcement, setAnnouncement] = React.useState("");
	const [activeDragId, setActiveDragId] = React.useState<string | null>(null);
	const [roleEditorId, setRoleEditorId] = React.useState<string | null>(null);
	const [roleDraft, setRoleDraft] = React.useState("");
	const [formTarget, setFormTarget] = React.useState<BylineFormTarget | null>(null);
	const [formOpen, setFormOpen] = React.useState(false);
	const [formPendingOpen, setFormPendingOpen] = React.useState(false);
	const searchRef = React.useRef<HTMLInputElement>(null);
	/** The [+] and the space beside it, which is as wide as the cards the chooser lines up with. */
	const triggerRowRef = React.useRef<HTMLSpanElement>(null);
	const chooserTriggerRef = React.useRef<HTMLButtonElement | null>(null);
	const pendingRowFocusRef = React.useRef<string | null>(null);
	const rowRefs = React.useRef(new Map<string, HTMLDivElement>());
	const creditsRef = React.useRef(credits);
	creditsRef.current = credits;

	const sharedDirectory = React.useContext(BylineDirectoryContext);
	const ownDirectory = useBylineDirectory(
		sharedDirectory ? undefined : bylines,
		sharedDirectory ? undefined : selectedBylineDetails,
	);
	const directory = sharedDirectory ?? ownDirectory;
	const { remember } = directory;

	const bylineSearch = useBylineSearch(chooserOpen ? search : "", entryLocale);
	const searchEnabled = chooserOpen && search.trim().length > 0;
	const searchBusy = searchEnabled && bylineSearch.status === "loading";
	const resultPool = !searchEnabled
		? bylines
		: bylineSearch.status === "idle"
			? bylineSearch.results
			: [];
	const selectedIds = React.useMemo(
		() => new Set(credits.map((credit) => credit.bylineId)),
		[credits],
	);
	const availableResults = resultPool.filter((byline) => !selectedIds.has(byline.id));
	const addLabel = (byline: BylineSummary) =>
		resultPool.some(({ id, displayName }) => id !== byline.id && displayName === byline.displayName)
			? t`Add ${byline.displayName} (${byline.slug})`
			: t`Add ${byline.displayName}`;
	const showCreate =
		!!onQuickCreate &&
		searchEnabled &&
		bylineSearch.status === "idle" &&
		!resultPool.some((byline) => isSameByline(byline, bylineSearch.query));
	const searchFailed = searchEnabled && bylineSearch.status === "error";
	const truncated = searchEnabled ? bylineSearch.truncated : bylines.length >= 100;
	const createsOnEnter = showCreate && availableResults.length === 0;
	const highlightedRow = activeRow ?? (searchEnabled ? 0 : null);
	const rowProps = (index: number) => ({
		"data-chooser-row": index,
		"data-highlighted": highlightedRow === index || undefined,
		onFocus: () => setActiveRow(index),
		onMouseMove: onRowMouseMove(() => setActiveRow(index)),
	});

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	const focusChooser = React.useCallback(() => {
		requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
	}, []);
	const focusRow = React.useCallback((id: string) => {
		requestAnimationFrame(() =>
			rowRefs.current
				.get(id)
				?.querySelector<HTMLButtonElement>("button[data-byline-actions-trigger]")
				?.focus(),
		);
	}, []);
	const focusPendingRow = React.useCallback(() => {
		const id = pendingRowFocusRef.current;
		if (!id) return;
		pendingRowFocusRef.current = null;
		focusRow(id);
	}, [focusRow]);

	const changeCredits = React.useCallback(
		(next: BylineCreditInput[]) => {
			creditsRef.current = next;
			onChange(next);
		},
		[onChange],
	);

	const openChooser = React.useCallback(() => {
		setActiveRow(null);
		setChooserOpen(true);
		focusChooser();
	}, [focusChooser]);

	const closeChooser = React.useCallback((restoreFocus = true) => {
		setChooserOpen(false);
		setSearch("");
		if (restoreFocus) requestAnimationFrame(() => chooserTriggerRef.current?.focus());
	}, []);

	/** The arrow keys move from the search along the rows. Enter in the search picks the highlighted one. */
	const onChooserKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key === "Escape") {
			event.preventDefault();
			closeChooser();
			return;
		}
		const rows = event.currentTarget.querySelectorAll<HTMLElement>("[data-chooser-row]");
		const stops = [searchRef.current, ...rows];
		const at = stops.findIndex((stop) => stop === event.target);
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			stops[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
		} else if (event.key === "Enter" && at === 0 && highlightedRow !== null) {
			event.preventDefault();
			rows[highlightedRow]?.click();
		}
	};

	const addByline = React.useCallback(
		(byline: BylineSummary) => {
			const current = creditsRef.current;
			if (current.some((credit) => credit.bylineId === byline.id)) return;
			pendingRowFocusRef.current = byline.id;
			remember(byline);
			changeCredits([...current, { bylineId: byline.id, roleLabel: null }]);
			closeChooser(false);
			setAnnouncement(t`${byline.displayName} added to this post.`);
		},
		[changeCredits, closeChooser, remember, t],
	);

	const handleDragStart = React.useCallback((event: DragStartEvent) => {
		setActiveDragId(String(event.active.id));
	}, []);
	const handleDragEnd = React.useCallback(
		(event: DragEndEvent) => {
			setActiveDragId(null);
			if (!event.over || event.active.id === event.over.id) return;
			const current = creditsRef.current;
			const from = current.findIndex((credit) => credit.bylineId === event.active.id);
			const to = current.findIndex((credit) => credit.bylineId === event.over?.id);
			if (from < 0 || to < 0) return;
			changeCredits(arrayMove(current, from, to));
			const id = String(event.active.id);
			const label = directory.get(id)?.displayName ?? t`Byline`;
			setAnnouncement(t`${label} moved to position ${to + 1}.`);
			focusRow(id);
		},
		[changeCredits, directory, focusRow, t],
	);

	const openCreate = React.useCallback(() => {
		if (!onQuickCreate) return;
		setFormTarget({ byline: null, displayName: search.trim(), submit: onQuickCreate });
		setFormPendingOpen(true);
		setChooserOpen(false);
	}, [onQuickCreate, search]);

	const openEdit = React.useCallback(
		(byline: BylineSummary) => {
			if (!onQuickEdit) return;
			setFormTarget({
				byline,
				displayName: byline.displayName,
				submit: (values) => onQuickEdit(byline.id, values),
			});
			requestAnimationFrame(() => setFormOpen(true));
		},
		[onQuickEdit],
	);

	const handleBylineSaved = React.useCallback(
		(saved: BylineSummary) => {
			setFormOpen(false);
			if (!formTarget?.byline) {
				addByline(saved);
				return;
			}
			remember(saved);
			setAnnouncement(t`${saved.displayName} updated everywhere it appears.`);
			focusRow(saved.id);
		},
		[addByline, focusRow, formTarget, remember, t],
	);

	const isMultiLocale = !!i18n && i18n.locales.length > 1;
	const showLocaleEmptyState =
		isMultiLocale && bylinesLoaded && bylines.length === 0 && !!entryLocale;

	return (
		<div>
			<Popover.Root
				open={chooserOpen}
				onOpenChange={(open) => (open ? openChooser() : closeChooser(false))}
				onOpenChangeComplete={(open) => {
					if (open) return;
					if (formPendingOpen) {
						setFormPendingOpen(false);
						setFormOpen(true);
						return;
					}
					focusPendingRow();
				}}
			>
				<Popover.Portal>
					<Popover.Positioner
						anchor={credits.length > 0 ? triggerRowRef : undefined}
						sideOffset={6}
						positionMethod="fixed"
						className="z-[100]"
					>
						<Popover.Popup
							ref={keepMenuHeight}
							className={cn(LAYER_MENU, LAYER_MENU_MOTION, "w-(--anchor-width)")}
							onKeyDown={onChooserKeyDown}
						>
							<Popover.Title className="sr-only">{t`Add byline`}</Popover.Title>
							<div className={cn(LAYER_MENU_SEARCH, createsOnEnter && LAYER_MENU_SEARCH_ALONE)}>
								<Input
									ref={searchRef}
									aria-label={t`Search bylines`}
									placeholder={t`Search bylines to add…`}
									className={LAYER_MENU_INPUT}
									value={search}
									onChange={(event) => {
										setSearch(event.target.value);
										setActiveRow(null);
									}}
								/>
								{searchBusy && (
									<span
										className="pointer-events-none absolute inset-y-0 end-3 flex items-center"
										aria-hidden="true"
									>
										<Loader size={14} />
									</span>
								)}
							</div>
							<div
								role="region"
								aria-label={t`Available bylines`}
								aria-busy={searchBusy}
								className={cn(LAYER_MENU_BODY, createsOnEnter && LAYER_MENU_BODY_SPARE)}
							>
								{availableResults.length > 0 ? (
									<ul className={LAYER_MENU_LIST}>
										{availableResults.map((byline, index) => (
											<li key={byline.id}>
												<Button
													{...rowProps(index)}
													type="button"
													variant="ghost"
													className={cn(
														LAYER_MENU_ITEM,
														"h-auto w-full grid-cols-[minmax(0,1fr)] font-normal hover:bg-transparent focus-visible:ring-inset",
													)}
													aria-label={addLabel(byline)}
													onClick={() => addByline(byline)}
												>
													<LayerMenuValue
														label={byline.displayName}
														slug={byline.slug}
														lead={<BylineAvatar byline={byline} />}
													/>
												</Button>
											</li>
										))}
									</ul>
								) : (
									<p className={LAYER_MENU_WORDS}>
										{searchBusy
											? t`Searching…`
											: searchEnabled
												? t`No matching bylines.`
												: t`No bylines available.`}
									</p>
								)}
							</div>
							{showCreate && (
								<Button
									{...rowProps(availableResults.length)}
									type="button"
									variant="ghost"
									className={cn(LAYER_MENU_ACTION, "hover:bg-transparent")}
									aria-label={t`Create ${bylineSearch.query}`}
									onClick={openCreate}
								>
									<span title={bylineSearch.query} className="line-clamp-2 min-w-0 wrap-anywhere">
										<bdi>{t`Create “${bylineSearch.query}”`}</bdi>
									</span>
									<Plus className={LAYER_MENU_ACTION_ICON} aria-hidden="true" />
								</Button>
							)}
							{searchFailed && (
								<LayerMenuNote role="alert" tone="error">
									<span className="flex-1">{t`Couldn’t search bylines.`}</span>
									<Button type="button" size="xs" variant="secondary" onClick={bylineSearch.retry}>
										{t`Retry`}
									</Button>
								</LayerMenuNote>
							)}
							{truncated && !searchBusy && !searchFailed && (
								<LayerMenuNote>{t`Keep typing to narrow the list.`}</LayerMenuNote>
							)}
							<span className="sr-only" aria-live="polite">
								{searchBusy ? t`Searching…` : ""}
							</span>
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
				<>
					{credits.length > 0 ? (
						<>
							<span
								ref={triggerRowRef}
								aria-hidden="true"
								className="pointer-events-none absolute inset-x-4 top-2 h-9"
							/>
							<Popover.Trigger
								render={
									<Button
										ref={chooserTriggerRef}
										data-settings-field="bylines"
										onKeyDown={ignoreHeldEnter}
										type="button"
										variant="ghost"
										shape="square"
										icon={<Plus aria-hidden="true" />}
										className="absolute end-4 top-2"
										aria-label={t`Add another byline`}
										data-keep-mobile-sidebar-open
									/>
								}
							/>
							<DndContext
								sensors={sensors}
								collisionDetection={closestCenter}
								modifiers={[restrictToBylineList]}
								onDragStart={handleDragStart}
								onDragCancel={() => setActiveDragId(null)}
								onDragEnd={handleDragEnd}
							>
								<SortableContext
									items={credits.map((credit) => credit.bylineId)}
									strategy={verticalListSortingStrategy}
								>
									<div className="space-y-2">
										{credits.map((credit) => {
											const byline = directory.get(credit.bylineId);
											if (!byline) return null;
											return (
												<SortableBylineRow
													key={credit.bylineId}
													credit={credit}
													byline={byline}
													isSorting={activeDragId !== null}
													roleOpen={roleEditorId === credit.bylineId}
													roleDraft={roleDraft}
													onRoleDraftChange={setRoleDraft}
													onOpenRole={() => {
														setRoleEditorId(credit.bylineId);
														setRoleDraft(credit.roleLabel ?? "");
													}}
													onCancelRole={() => {
														setRoleEditorId(null);
														focusRow(credit.bylineId);
													}}
													onCommitRole={() => {
														changeCredits(
															creditsRef.current.map((entry) =>
																entry.bylineId === credit.bylineId
																	? { ...entry, roleLabel: roleDraft || null }
																	: entry,
															),
														);
														setRoleEditorId(null);
														setAnnouncement(t`Role updated for ${byline.displayName}.`);
														focusRow(credit.bylineId);
													}}
													onEdit={onQuickEdit ? () => openEdit(byline) : undefined}
													onRemove={() => {
														if (roleEditorId === credit.bylineId) {
															setRoleEditorId(null);
															setRoleDraft("");
														}
														changeCredits(
															creditsRef.current.filter(
																(entry) => entry.bylineId !== credit.bylineId,
															),
														);
														setAnnouncement(t`${byline.displayName} removed from this post.`);
													}}
													rowRef={(node) => {
														if (node) rowRefs.current.set(credit.bylineId, node);
														else rowRefs.current.delete(credit.bylineId);
													}}
												/>
											);
										})}
									</div>
								</SortableContext>
							</DndContext>
						</>
					) : inferredByline ? (
						<div className="space-y-3">
							<Text variant="secondary" size="xs">
								{t`People shown publicly on this post.`}
							</Text>
							<div className="flex flex-wrap items-center gap-2">
								<Text bold as="span">
									{inferredByline.displayName}
								</Text>
								<Badge variant="secondary">{t`Automatic`}</Badge>
							</div>
							<Text as="p" variant="secondary" size="xs">
								{t`From the post owner`}
							</Text>
							<Text as="p" variant="secondary" size="xs">
								{t`Choosing a byline replaces this automatic credit.`}
							</Text>
							<Popover.Trigger
								render={
									<Button
										ref={chooserTriggerRef}
										data-settings-field="bylines"
										onKeyDown={ignoreHeldEnter}
										type="button"
										variant="secondary"
										className="w-full"
										data-keep-mobile-sidebar-open
									>
										{t`Choose bylines`}
									</Button>
								}
							/>
						</div>
					) : (
						<Popover.Trigger
							render={
								<Button
									ref={chooserTriggerRef}
									data-settings-field="bylines"
									onKeyDown={ignoreHeldEnter}
									type="button"
									variant="secondary"
									className="w-full"
									data-keep-mobile-sidebar-open
								>
									{t`Choose bylines`}
								</Button>
							}
						/>
					)}

					{showLocaleEmptyState ? (
						<div className="mt-4 space-y-2 rounded-lg border border-dashed p-3">
							<Text variant="secondary" size="xs">
								{t`No bylines available in ${entryLocale}. Create a variant from the Bylines page before crediting one on this entry.`}
							</Text>
							<RouterLinkButton
								to="/bylines"
								search={{ locale: entryLocale ?? undefined }}
								variant="secondary"
								size="sm"
							>
								{t`Manage bylines in ${entryLocale}`}
							</RouterLinkButton>
						</div>
					) : null}
				</>
			</Popover.Root>

			<p className="sr-only" aria-live="polite">
				{announcement}
			</p>

			{formTarget ? (
				<BylineFormDialog
					open={formOpen}
					onOpenChange={(open) => {
						if (open) return;
						setFormOpen(false);
						if (formTarget.byline) focusRow(formTarget.byline.id);
						else requestAnimationFrame(openChooser);
					}}
					onOpenChangeComplete={(open) => !open && focusPendingRow()}
					bylineId={formTarget.byline?.id ?? null}
					byline={formTarget.byline}
					initialDisplayName={formTarget.displayName}
					onSubmit={formTarget.submit}
					onSaved={handleBylineSaved}
					createLabel={t`Create and add`}
					editDescription={t`Changes apply everywhere this byline appears.`}
				/>
			) : null}
		</div>
	);
}

interface SortableBylineRowProps {
	credit: BylineCreditInput;
	byline: BylineSummary;
	isSorting: boolean;
	roleOpen: boolean;
	roleDraft: string;
	onRoleDraftChange: (value: string) => void;
	onOpenRole: () => void;
	onCancelRole: () => void;
	onCommitRole: () => void;
	onEdit?: () => void;
	onRemove: () => void;
	rowRef: (node: HTMLDivElement | null) => void;
}

function SortableBylineRow({
	credit,
	byline,
	isSorting,
	roleOpen,
	roleDraft,
	onRoleDraftChange,
	onOpenRole,
	onCancelRole,
	onCommitRole,
	onEdit,
	onRemove,
	rowRef,
}: SortableBylineRowProps) {
	const { t } = useLingui();
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
		id: credit.bylineId,
	});
	const setRefs = React.useCallback(
		(node: HTMLDivElement | null) => {
			setNodeRef(node);
			rowRef(node);
		},
		[rowRef, setNodeRef],
	);

	return (
		<LayerCard
			ref={setRefs}
			className="relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-2"
			style={{
				transform: transform ? CSS.Transform.toString(transform) : undefined,
				transition,
				zIndex: isDragging ? 10 : undefined,
			}}
		>
			<Button
				type="button"
				variant="ghost"
				shape="square"
				className="touch-none"
				icon={<DotsSixVertical aria-hidden="true" />}
				aria-label={t`Reorder ${byline.displayName}`}
				data-sortable-handle
				data-sorting={isSorting ? "true" : "false"}
				{...attributes}
				{...listeners}
			/>

			<div className="min-w-0">
				<Text bold as="span" DANGEROUS_className="block wrap-break-word">
					{byline.displayName}
				</Text>
				{credit.roleLabel ? (
					<Text as="span" variant="secondary" size="xs" DANGEROUS_className="block wrap-break-word">
						{credit.roleLabel}
					</Text>
				) : null}
			</div>

			<DropdownMenu>
				<DropdownMenu.Trigger
					render={
						<Button
							type="button"
							variant="ghost"
							shape="square"
							icon={<DotsThree aria-hidden="true" />}
							aria-label={t`More actions for ${byline.displayName}`}
							data-byline-actions-trigger
						/>
					}
				/>
				<DropdownMenu.Content className="origin-[var(--transform-origin)] p-1 transition-[transform,scale,opacity] duration-150 data-[ending-style]:scale-90 data-[ending-style]:opacity-0 data-[instant]:duration-0 data-[starting-style]:scale-90 data-[starting-style]:opacity-0 motion-reduce:transition-none">
					<DropdownMenu.Item
						className="py-1 data-highlighted:bg-kumo-fill"
						icon={<Tag className="size-3.5" aria-hidden="true" />}
						onClick={onOpenRole}
					>
						{credit.roleLabel ? t`Edit role` : t`Set role`}
					</DropdownMenu.Item>
					{onEdit ? (
						<DropdownMenu.Item
							className="py-1 data-highlighted:bg-kumo-fill"
							icon={<PencilSimple className="size-3.5" aria-hidden="true" />}
							onClick={onEdit}
						>
							{t`Edit byline`}
						</DropdownMenu.Item>
					) : null}
					<DropdownMenu.Separator className="my-0.5" />
					<DropdownMenu.Item
						className="py-1"
						icon={<UserMinus className="size-3.5" aria-hidden="true" />}
						variant="danger"
						onClick={onRemove}
					>
						{t`Remove from post`}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu>

			<Collapsible.Root
				className="col-span-full"
				open={roleOpen}
				onOpenChange={(open) => !open && onCancelRole()}
			>
				<Collapsible.Panel>
					<div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 pt-2">
						<div className="min-w-0">
							<Input
								size="base"
								label={t`Role on this post (optional)`}
								className="w-full min-w-0"
								value={roleDraft}
								onChange={(event) => onRoleDraftChange(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") {
										event.preventDefault();
										onCancelRole();
									}
								}}
								autoFocus={roleOpen}
							/>
						</div>
						<Button type="button" variant="secondary" onClick={onCommitRole}>
							{t`Done`}
						</Button>
					</div>
				</Collapsible.Panel>
			</Collapsible.Root>
		</LayerCard>
	);
}
