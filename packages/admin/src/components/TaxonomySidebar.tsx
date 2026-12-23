/**
 * Taxonomy Sidebar for Content Editor
 *
 * Shows taxonomy selection UI in the content editor sidebar.
 * - Shared multi-select picker for hierarchical and flat taxonomies
 */

import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { InputGroup } from "@cloudflare/kumo/components/input-group";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Text } from "@cloudflare/kumo/components/text";
import { useKumoToastManager } from "@cloudflare/kumo/components/toast";
import { Popover as PopoverPrimitive } from "@cloudflare/kumo/primitives/popover";
import { useLingui } from "@lingui/react/macro";
import { MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useQuery, useMutation } from "@tanstack/react-query";
import * as React from "react";

import {
	EntryTermsProvider,
	isFallbackTerm,
	useEntryTaxonomies,
	useEntryTerms,
	useHasEntryTerms,
} from "../lib/entry-terms.js";
import {
	matchTermNames,
	splitTermNames,
	termExactMatches,
	termMatches,
} from "../lib/taxonomy-match.js";
import {
	flattenTerms,
	termListQuery,
	useApplicableTaxonomies,
	type TaxonomyDef,
	type TaxonomyTerm,
	type UnresolvedAssignment,
} from "../lib/taxonomy-queries.js";
import { cn } from "../lib/utils.js";

interface TaxonomySidebarProps {
	collection: string;
	entryId?: string;
	canManageTaxonomies: boolean;
	/** Locale of the entry being edited. Scopes term reads/writes so only the
	 * matching translation variants are shown. */
	entryLocale?: string;
	/** Site default used when this logical taxonomy has no entry-locale definition. */
	defaultLocale?: string;
	/** Whether the entry is on the site, where a saved change shows without a publish. */
	isLive?: boolean;
	onChange?: (taxonomyName: string, termIds: string[]) => void;
	/** Applied to the root when the section renders. Omitted when the section
	 * is empty so the caller doesn't need to guess whether to draw chrome. */
	className?: string;
}

const EMPTY_TERMS: TaxonomyTerm[] = [];
const TERM_VALUE_DISPLAY_SEPARATOR = /[,\r\n]+/g;
const PASTED_LINE_BREAK = /[\r\n]/;
const MAX_VISIBLE_TERM_OPTIONS = 100;

/** Whether the editor should include a taxonomy settings section. */
export function useHasApplicableTaxonomies(
	collection: string,
	activeLocale?: string,
	defaultLocale?: string,
): boolean {
	return useApplicableTaxonomies(collection, activeLocale, defaultLocale).length > 0;
}

function TaxonomyTermPicker({
	terms,
	chosen,
	selectedIds,
	onChange,
	onCreate,
	isCreating,
	createError,
	label,
	entryLocale,
	canCreate,
	allowDelimitedValues,
	singularLabel,
}: {
	terms: TaxonomyTerm[];
	/** The chosen terms, in order. */
	chosen: readonly TaxonomyTerm[];
	selectedIds: ReadonlySet<string>;
	onChange: (change: { add?: TaxonomyTerm[]; remove?: string[] }) => void;
	onCreate: (names: string[], matched: TaxonomyTerm[]) => void;
	isCreating: boolean;
	createError?: Error | null;
	label: string;
	entryLocale?: string;
	canCreate: boolean;
	allowDelimitedValues: boolean;
	singularLabel: string;
}) {
	const { t } = useLingui();
	const [input, setInput] = React.useState("");
	const [isOpen, setIsOpen] = React.useState(false);
	const [activeIndex, setActiveIndex] = React.useState(0);
	const anchorRef = React.useRef<HTMLDivElement>(null);
	const fieldTriggerRef = React.useRef<HTMLButtonElement>(null);
	const addTriggerRef = React.useRef<HTMLButtonElement>(null);
	const lastTriggerRef = React.useRef<HTMLButtonElement | null>(null);
	const inputRef = React.useRef<HTMLInputElement>(null);
	const optionRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
	const pastedDelimitedInputRef = React.useRef<string | null>(null);
	const listId = React.useId();
	const triggerId = React.useId();
	const inputId = React.useId();
	const createHintId = React.useId();
	const trimmedInput = input.trim();
	const flatTerms = React.useMemo(() => flattenTerms(terms), [terms]);
	const visibleOptions = React.useMemo(() => {
		const matches = trimmedInput
			? flatTerms.filter((option) => termMatches(option.term, trimmedInput))
			: flatTerms;
		const ordered = trimmedInput
			? matches.toSorted((a, b) => {
					return (
						Number(termExactMatches(b.term, trimmedInput)) -
						Number(termExactMatches(a.term, trimmedInput))
					);
				})
			: matches;
		return ordered.slice(0, MAX_VISIBLE_TERM_OPTIONS);
	}, [flatTerms, trimmedInput]);
	const hasExactMatch = flatTerms.some(({ term }) => termExactMatches(term, trimmedInput));
	const canCreateInput = canCreate && Boolean(trimmedInput) && !hasExactMatch;

	React.useEffect(() => {
		setActiveIndex((current) => Math.min(current, Math.max(visibleOptions.length - 1, 0)));
	}, [visibleOptions.length]);

	React.useEffect(() => {
		if (!isOpen) return;
		const frame = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [isOpen]);

	const closePicker = () => {
		setIsOpen(false);
		setInput("");
		setActiveIndex(0);
		pastedDelimitedInputRef.current = null;
	};
	const openPicker = (trigger: HTMLButtonElement | null) => {
		lastTriggerRef.current = trigger;
		setIsOpen(true);
	};

	const toggleTerm = (term: TaxonomyTerm) => {
		onChange(selectedIds.has(term.id) ? { remove: [term.id] } : { add: [term] });
	};

	const handleCreate = () => {
		if (!trimmedInput) {
			inputRef.current?.focus();
			return;
		}
		if (isCreating) return;

		const { existing, missing } = matchTermNames(
			splitTermNames(pastedDelimitedInputRef.current ?? trimmedInput, allowDelimitedValues),
			flatTerms.map(({ term }) => term),
		);
		if (canCreate && missing.length > 0) onCreate(missing, existing);
		else onChange({ add: existing });
		setInput("");
		setActiveIndex(0);
		pastedDelimitedInputRef.current = null;
	};

	const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setIsOpen(true);
			if (visibleOptions.length === 0) return;
			const nextIndex = event.key === "ArrowDown" ? 0 : visibleOptions.length - 1;
			setActiveIndex(nextIndex);
			requestAnimationFrame(() => optionRefs.current[nextIndex]?.focus());
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			const activeOption = visibleOptions[activeIndex];
			if (activeOption) toggleTerm(activeOption.term);
			else if (canCreateInput) handleCreate();
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			closePicker();
			requestAnimationFrame(() => lastTriggerRef.current?.focus());
			return;
		}
		const lastChosen = chosen.at(-1);
		if (event.key === "Backspace" && !input && lastChosen) {
			event.preventDefault();
			onChange({ remove: [lastChosen.id] });
		}
	};

	const handleOptionKeyDown = (
		event: React.KeyboardEvent<HTMLElement>,
		index: number,
		term: TaxonomyTerm,
	) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const nextIndex =
				event.key === "ArrowDown"
					? (index + 1) % visibleOptions.length
					: (index - 1 + visibleOptions.length) % visibleOptions.length;
			setActiveIndex(nextIndex);
			optionRefs.current[nextIndex]?.focus();
		} else if (event.key === "Enter") {
			event.preventDefault();
			toggleTerm(term);
		} else if (event.key === "Escape") {
			event.preventDefault();
			closePicker();
			requestAnimationFrame(() => lastTriggerRef.current?.focus());
		}
	};

	return (
		<PopoverPrimitive.Root
			open={isOpen}
			triggerId={triggerId}
			onOpenChange={(open) => {
				if (open) setIsOpen(true);
				else closePicker();
			}}
		>
			<div ref={anchorRef} className="grid min-w-0 gap-1.5">
				<div className="flex min-w-0 items-center justify-between gap-2">
					<Text bold as="span">
						{label}
					</Text>
					<Button
						ref={addTriggerRef}
						type="button"
						variant="ghost"
						size="xs"
						shape="square"
						className="ms-auto me-1.5 h-6 w-6 min-w-6 shrink-0 text-kumo-subtle hover:text-kumo-default"
						title={t`Choose ${label}`}
						aria-label={t`Choose ${label}`}
						aria-expanded={isOpen}
						aria-controls={listId}
						disabled={isCreating}
						loading={isCreating}
						onClick={() => {
							if (isOpen) closePicker();
							else openPicker(addTriggerRef.current);
						}}
						icon={<Plus size={14} aria-hidden="true" />}
					/>
				</div>
				<LayerCard className="relative flex min-h-9 items-start bg-kumo-control p-1.5 shadow-none">
					<Button
						ref={fieldTriggerRef}
						id={triggerId}
						type="button"
						variant="ghost"
						className="absolute inset-0 z-0 h-full w-full min-w-0 rounded-lg bg-transparent p-0 hover:bg-transparent"
						aria-label={t`Edit ${label}`}
						aria-expanded={isOpen}
						aria-controls={listId}
						disabled={isCreating}
						onClick={() => {
							if (isOpen) closePicker();
							else openPicker(fieldTriggerRef.current);
						}}
					>
						<span className="sr-only">{t`Edit ${label}`}</span>
					</Button>
					{chosen.length > 0 ? (
						<div
							role="list"
							aria-label={t`Selected ${label}`}
							style={{
								boxSizing: "border-box",
								maxHeight: "calc(5.25rem + 2px)",
								padding: "1px",
								scrollbarGutter: "stable",
								scrollbarWidth: "thin",
							}}
							className="relative z-1 flex w-full min-w-0 flex-wrap content-start gap-1.5 overflow-y-auto overscroll-contain [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-kumo-line [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5"
							onClick={(event) => {
								if (isCreating || (event.target as HTMLElement).closest("button")) return;
								openPicker(fieldTriggerRef.current);
							}}
						>
							{chosen.map((term) => (
								<span
									key={term.id}
									role="listitem"
									className="flex h-6 max-w-full min-w-0 items-center gap-1 rounded-sm bg-kumo-tint ps-2 text-base ring-1 ring-inset ring-kumo-hairline"
								>
									<span className="min-w-0 truncate">{term.label}</span>
									<TermLocaleBadge term={term} entryLocale={entryLocale} />
									<Button
										type="button"
										variant="ghost"
										size="xs"
										shape="square"
										className="h-6 w-6 min-w-6 bg-transparent"
										disabled={isCreating}
										aria-label={t`Remove ${term.label}`}
										onClick={(event) => {
											event.stopPropagation();
											const chip = event.currentTarget.closest('[role="listitem"]');
											const neighbour = chip?.nextElementSibling ?? chip?.previousElementSibling;
											(neighbour?.querySelector("button") ?? fieldTriggerRef.current)?.focus();
											onChange({ remove: [term.id] });
										}}
										icon={<X size={10} aria-hidden="true" />}
									/>
								</span>
							))}
						</div>
					) : null}
				</LayerCard>
			</div>

			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Positioner
					anchor={anchorRef}
					align="start"
					side="bottom"
					sideOffset={6}
					positionMethod="fixed"
					className="z-[100]"
				>
					<PopoverPrimitive.Popup
						initialFocus={false}
						finalFocus={false}
						data-emdash-outside="terms"
						style={{ width: "var(--anchor-width)" }}
						className="max-w-(--available-width) origin-(--transform-origin) outline-none transition-[transform,scale,opacity] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0"
					>
						<LayerCard className="p-0 shadow-md">
							<PopoverPrimitive.Title className="sr-only">
								{t`Choose ${label}`}
							</PopoverPrimitive.Title>
							<div className="p-1.5 pb-0">
								<InputGroup className="w-full" disabled={isCreating}>
									<InputGroup.Addon>
										<MagnifyingGlass size={16} aria-hidden="true" />
									</InputGroup.Addon>
									<InputGroup.Input
										ref={inputRef}
										id={inputId}
										role="searchbox"
										aria-label={canCreate ? t`Search or create ${label}` : t`Search ${label}`}
										aria-describedby={canCreate && !trimmedInput ? createHintId : undefined}
										aria-controls={listId}
										value={input}
										onChange={(event) => {
											pastedDelimitedInputRef.current = null;
											setInput(event.target.value);
											setActiveIndex(0);
										}}
										onPaste={(event) => {
											const pastedValue = event.clipboardData.getData("text");
											if (!allowDelimitedValues || !PASTED_LINE_BREAK.test(pastedValue)) return;
											event.preventDefault();
											const start = event.currentTarget.selectionStart ?? input.length;
											const end = event.currentTarget.selectionEnd ?? input.length;
											const rawValue = `${input.slice(0, start)}${pastedValue}${input.slice(end)}`;
											pastedDelimitedInputRef.current = rawValue;
											setInput(rawValue.replace(TERM_VALUE_DISPLAY_SEPARATOR, ", "));
											setActiveIndex(0);
										}}
										onKeyDown={handleInputKeyDown}
										placeholder={canCreate ? t`Search or create ${label}…` : t`Search ${label}…`}
										className="text-base font-normal"
									/>
								</InputGroup>
							</div>
							{createError ? (
								<p role="alert" className="px-3 pt-1.5 text-xs leading-4 text-kumo-danger">
									{createError.message}
								</p>
							) : null}
							<div
								id={listId}
								role="group"
								aria-label={t`${label} options`}
								className="emdash-auto-scrollbar max-h-56 overflow-y-auto overscroll-contain p-1.5"
							>
								{visibleOptions.length > 0 ? (
									visibleOptions.map((option, index) => (
										<div
											key={option.term.id}
											className={cn(
												"rounded px-2 py-1.5 hover:bg-kumo-tint",
												activeIndex === index && "bg-kumo-tint",
											)}
											onMouseEnter={() => setActiveIndex(index)}
											onFocus={() => setActiveIndex(index)}
											onKeyDown={(event) => handleOptionKeyDown(event, index, option.term)}
										>
											<Checkbox
												ref={(node) => {
													optionRefs.current[index] = node;
												}}
												checked={selectedIds.has(option.term.id)}
												onCheckedChange={() => toggleTerm(option.term)}
												label={
													<span
														className="flex min-w-0 items-center gap-2"
														style={{ paddingInlineStart: `${option.depth}rem` }}
													>
														<span className="min-w-0 truncate">{option.term.label}</span>
														<TermLocaleBadge term={option.term} entryLocale={entryLocale} />
													</span>
												}
											/>
										</div>
									))
								) : (
									<p className="px-2 py-2 text-xs leading-4 text-kumo-subtle">
										{t`No ${label} found.`}
									</p>
								)}
							</div>

							{canCreate ? (
								<div className="border-t border-kumo-hairline p-1.5">
									<Button
										type="button"
										variant="ghost"
										className="h-9 w-full justify-start px-2 text-kumo-subtle"
										disabled={isCreating || !canCreateInput}
										loading={isCreating}
										onClick={handleCreate}
										icon={<Plus size={16} aria-hidden="true" />}
									>
										{trimmedInput ? t`Create "${trimmedInput}"` : t`Create a new ${singularLabel}`}
									</Button>
									{!trimmedInput ? (
										<p id={createHintId} className="px-2 pb-1.5 text-xs leading-4 text-kumo-subtle">
											{t`Type a name above to create a new ${singularLabel}.`}
										</p>
									) : null}
								</div>
							) : null}

							<div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-kumo-hairline bg-kumo-elevated px-3 py-2 text-xs leading-4 text-kumo-subtle">
								<span className="flex items-center gap-1.5 whitespace-nowrap">
									<kbd className="inline-flex min-w-5 items-center justify-center rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 text-xs leading-4 text-kumo-default">
										↑ ↓
									</kbd>
									{t`Navigate`}
								</span>
								<span className="flex items-center gap-1.5 whitespace-nowrap">
									<kbd className="inline-flex min-w-5 items-center justify-center rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 text-xs leading-4 text-kumo-default">
										↵
									</kbd>
									{t`Toggle`}
								</span>
								<span className="ms-auto flex items-center gap-1.5 whitespace-nowrap">
									<kbd className="inline-flex min-w-5 items-center justify-center rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 text-xs leading-4 text-kumo-default">
										{t`Esc`}
									</kbd>
									{t`Close`}
								</span>
							</div>
						</LayerCard>
					</PopoverPrimitive.Popup>
				</PopoverPrimitive.Positioner>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}

function TermLocaleBadge({ term, entryLocale }: { term: TaxonomyTerm; entryLocale?: string }) {
	const { t } = useLingui();
	if (!isFallbackTerm(term, entryLocale)) return null;
	return <Badge variant="secondary">{t`${term.locale.toUpperCase()} fallback`}</Badge>;
}

function TaxonomySection({ taxonomy }: { taxonomy: TaxonomyDef }) {
	const { t } = useLingui();
	const toastManager = useKumoToastManager();
	const { entryLocale, canManageTaxonomies } = useEntryTaxonomies();
	const entryTerms = useEntryTerms(taxonomy.name);
	const { data: terms = EMPTY_TERMS } = useQuery(termListQuery(taxonomy.name, entryLocale));

	const createTerms = useMutation({
		mutationFn: ({ names, matched }: { names: string[]; matched: TaxonomyTerm[] }) =>
			entryTerms.create(names, { matched }),
	});
	const createTranslation = useMutation({
		mutationFn: (assignment: UnresolvedAssignment) => entryTerms.translate(assignment),
		onSuccess: () => {
			toastManager.add({ title: t`Translation created` });
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to create translation`,
				description: error instanceof Error ? error.message : t`An error occurred`,
				variant: "error",
			});
		},
	});
	const translationLocale = entryTerms.locale;

	return (
		<div className="grid min-w-0 gap-2">
			<TaxonomyTermPicker
				terms={terms}
				chosen={entryTerms.chosen}
				selectedIds={entryTerms.selectedIds}
				onChange={entryTerms.change}
				onCreate={(names, matched) => createTerms.mutate({ names, matched })}
				isCreating={createTerms.isPending}
				createError={canManageTaxonomies ? createTerms.error : null}
				label={taxonomy.label}
				entryLocale={entryTerms.locale}
				canCreate={canManageTaxonomies}
				allowDelimitedValues={!taxonomy.hierarchical}
				singularLabel={taxonomy.labelSingular || taxonomy.label}
			/>
			{entryTerms.unresolved.map((assignment) => {
				const source = assignment.translations[0];
				if (!source) return null;
				return (
					<div
						key={assignment.translationGroup}
						className="space-y-2 rounded-lg border border-kumo-warning/50 bg-kumo-warning-tint p-3"
					>
						<p className="text-base font-medium text-kumo-warning">{t`Unresolved assignment`}</p>
						<p className="text-xs text-kumo-subtle">
							{t`Available in ${assignment.availableLocales.map((locale) => locale.toUpperCase()).join(", ")}`}
						</p>
						<div className="flex flex-wrap gap-2">
							{canManageTaxonomies && translationLocale ? (
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() => createTranslation.mutate(assignment)}
									loading={createTranslation.isPending}
								>
									{t`Create ${translationLocale.toUpperCase()} translation`}
								</Button>
							) : null}
							<Button
								type="button"
								size="sm"
								variant="ghost"
								onClick={() => entryTerms.change({ remove: [source.id] })}
							>
								{t`Remove assignment`}
							</Button>
						</div>
					</div>
				);
			})}
		</div>
	);
}

function TaxonomySections({ className }: { className?: string }) {
	const { t } = useLingui();
	const { taxonomies } = useEntryTaxonomies();

	if (taxonomies.length === 0) {
		return null;
	}

	return (
		<div className={cn("grid gap-3", className)}>
			<Text as="h3" DANGEROUS_className="font-semibold">
				{t`Taxonomies`}
			</Text>
			<div className="grid gap-4">
				{taxonomies.map((taxonomy) => (
					<TaxonomySection key={taxonomy.name} taxonomy={taxonomy} />
				))}
			</div>
		</div>
	);
}

/**
 * The entry's taxonomies in the settings panel. Inside an `EntryTermsProvider` it shows and
 * changes that provider's terms; on its own it holds them itself.
 */
export function TaxonomySidebar({
	collection,
	entryId,
	entryLocale,
	defaultLocale,
	canManageTaxonomies,
	isLive = false,
	onChange,
	className,
}: TaxonomySidebarProps) {
	const shared = useHasEntryTerms();
	if (shared) return <TaxonomySections className={className} />;
	return (
		<EntryTermsProvider
			collection={collection}
			entryId={entryId}
			entryLocale={entryLocale}
			defaultLocale={defaultLocale}
			canEdit
			canManageTaxonomies={canManageTaxonomies}
			isLive={isLive}
			onChange={(taxonomyName, terms) =>
				onChange?.(
					taxonomyName,
					terms.map((term) => term.id),
				)
			}
		>
			<TaxonomySections className={className} />
		</EntryTermsProvider>
	);
}
