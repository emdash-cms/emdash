import {
	Button,
	Checkbox,
	Input,
	LayerDialog,
	Select,
	SkeletonLine,
	useKumoToastManager,
} from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Check, MagnifyingGlass, Plus } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import {
	createMenuItem,
	fetchContentList,
	type CreateMenuItemInput,
	type MenuItem,
} from "../../lib/api";
import {
	focusesFieldOnOpen,
	guardUnsavedInput,
	revealErrors,
	useSingleFlight,
} from "../../lib/dialog-form.js";
import { getEntryTitle } from "../../lib/entryTitle.js";
import { useDebouncedValue } from "../../lib/hooks.js";
import { cn } from "../../lib/utils.js";
import { ContentStatusLabel } from "../ContentStatusBadge.js";
import { DialogError, getMutationError } from "../DialogError.js";
import { LinkField } from "./LinkField.js";
import { labelProblem, urlProblem } from "./menu-item-form.js";
import {
	entryPath,
	entryStatusProblem,
	flattenTerms,
	termPath,
	termsQueryOptions,
	useManifest,
	useTaxonomyDefs,
} from "./menu-item-target.js";
import { contentItemType, type MenuLink } from "./menu-link.js";
import { flattenMenu, INDENT_WIDTH, MAX_DEPTH } from "./menu-tree.js";

const SOURCE_STORAGE_KEY = "emdash:menus:add-source";
const TOP_LEVEL = "__top__";

interface Row {
	key: string;
	title: string;
	detail?: string;
	status?: "draft" | "scheduled";
	inMenu?: boolean;
	input: CreateMenuItemInput;
}

/** An item waiting in the dialog to be created. */
type Staged = Pick<Row, "key" | "title" | "detail" | "input">;

function readStoredSource(): string | null {
	try {
		return localStorage.getItem(SOURCE_STORAGE_KEY);
	} catch {
		return null;
	}
}

function storeSource(source: string) {
	try {
		localStorage.setItem(SOURCE_STORAGE_KEY, source);
	} catch {
		// Private browsing can refuse storage; the source just isn't remembered.
	}
}

/** Keys for what the menu already links to, matched against the picker's rows. */
function linkedKeys(items: readonly MenuItem[]) {
	const keys = new Set<string>();
	for (const item of items) {
		if (item.type === "custom") continue;
		if (item.type === "collection" && !item.referenceId) {
			keys.add(`archive:${item.referenceCollection}`);
		} else if (!item.referenceId) {
			continue;
		} else if (item.type === "taxonomy") {
			keys.add(`term:${item.referenceCollection ?? "*"}:${item.referenceId}`);
		} else {
			const collection = item.referenceCollection || `${item.type}s`;
			keys.add(`entry:${collection}:${item.referenceId}`);
		}
	}
	return keys;
}

function SkeletonRows() {
	return (
		<div aria-hidden="true">
			{[0, 1, 2, 3, 4, 5].map((row) => (
				<div key={row} className="flex h-11 items-center gap-3 px-3">
					<span className="size-4 shrink-0 rounded-sm bg-kumo-tint" />
					<div className="flex-1">
						<SkeletonLine minWidth={30} maxWidth={60} />
					</div>
				</div>
			))}
		</div>
	);
}

function ListMessage({ children }: { children: React.ReactNode }) {
	return (
		<div className="grid h-full place-items-center px-6 text-center text-base text-kumo-subtle">
			<p>{children}</p>
		</div>
	);
}

function InMenuLabel() {
	const { t } = useLingui();
	return (
		<span className="inline-flex items-center gap-1.5">
			<Check className="size-3.5" aria-hidden="true" />
			{t`In menu`}
		</span>
	);
}

function PickRow({
	row,
	checked,
	disabled,
	onToggle,
}: {
	row: Pick<Row, "key" | "title" | "detail" | "status" | "inMenu">;
	checked: boolean;
	disabled: boolean;
	onToggle: () => void;
}) {
	const notesId = React.useId();
	const hasNotes = row.inMenu || row.status;
	return (
		<label
			className={cn(
				"flex h-11 items-center gap-3 px-3 text-base",
				!disabled && "cursor-pointer [@media(hover:hover)]:hover:bg-kumo-tint/50",
			)}
		>
			<Checkbox
				checked={checked}
				disabled={disabled}
				onCheckedChange={onToggle}
				aria-label={row.title}
				aria-describedby={hasNotes ? notesId : undefined}
			/>
			<span className="min-w-0 shrink-0 truncate max-w-[60%]">{row.title}</span>
			{row.detail && (
				<bdi dir="ltr" className="min-w-0 flex-1 truncate text-kumo-subtle">
					{row.detail}
				</bdi>
			)}
			{hasNotes && (
				<span id={notesId} className="ms-auto flex shrink-0 items-center gap-3 text-kumo-subtle">
					{row.inMenu && <InMenuLabel />}
					{row.status && <ContentStatusLabel state={row.status} />}
				</span>
			)}
		</label>
	);
}

export function AddMenuItemsDialog({
	open,
	onOpenChange,
	menuName,
	menuLocale,
	items,
	initialParentId,
	onAdded,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	menuName: string;
	menuLocale?: string;
	items: MenuItem[];
	/** Preselects "Add to" when the dialog opens from a row's "Add item inside". */
	initialParentId: string | null;
	/** Called with the ids of the items created, including any created before one failed. */
	onAdded?: (ids: string[]) => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const manifest = useManifest();
	const taxonomies = useTaxonomyDefs(menuLocale);

	const collections = React.useMemo(
		() =>
			Object.entries(manifest?.collections ?? {})
				.filter(([, collection]) => !collection.hidden)
				.map(([slug, collection]) => ({ slug, ...collection })),
		[manifest],
	);

	const sources = React.useMemo(
		() => [
			...collections.map((collection) => ({
				value: `collection:${collection.slug}`,
				label: collection.label,
			})),
			...taxonomies.map((taxonomy) => ({
				value: `taxonomy:${taxonomy.name}`,
				label: taxonomy.label,
			})),
			{ value: "archive", label: t`Listing pages` },
			{ value: "custom", label: t`Custom link` },
			{ value: "heading", label: t`Heading` },
		],
		[collections, taxonomies, t],
	);

	const [chosenSource, setChosenSource] = React.useState(readStoredSource);
	const source =
		sources.find((candidate) => candidate.value === chosenSource)?.value ??
		sources[0]?.value ??
		"custom";
	const [sourceKind, sourceName = ""] = source.split(":") as [string, string?];

	const [search, setSearch] = React.useState("");
	const debouncedSearch = useDebouncedValue(search.trim(), 250);
	const [staged, setStaged] = React.useState<Staged[]>([]);
	const [parentId, setParentId] = React.useState(initialParentId ?? TOP_LEVEL);
	const [customLabel, setCustomLabel] = React.useState("");
	const [customLink, setCustomLink] = React.useState<MenuLink>({ kind: "url", url: "" });
	const [customSubmitted, setCustomSubmitted] = React.useState(false);
	const customCounter = React.useRef(0);
	/** Remounts the Link field for each new link, so a Change on the last one doesn't carry over. */
	const [linkSession, setLinkSession] = React.useState(0);
	const [focusOnOpen, setFocusOnOpen] = React.useState(focusesFieldOnOpen);
	const labelRef = React.useRef<HTMLInputElement>(null);
	const customFormRef = React.useRef<HTMLFormElement>(null);

	const contentQuery = useInfiniteQuery({
		queryKey: ["menu-add-content", sourceName, debouncedSearch, menuLocale],
		queryFn: ({ pageParam }) =>
			fetchContentList(sourceName, {
				limit: 50,
				cursor: pageParam,
				search: debouncedSearch || undefined,
				locale: menuLocale,
			}),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor,
		enabled: open && sourceKind === "collection",
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[1] === sourceName ? previous : undefined,
	});

	const termsQuery = useQuery({
		...termsQueryOptions(sourceName, menuLocale),
		enabled: open && sourceKind === "taxonomy",
	});

	const needle = debouncedSearch.toLocaleLowerCase();
	const linked = React.useMemo(() => linkedKeys(items), [items]);
	const rows: Row[] = React.useMemo(() => {
		if (sourceKind === "collection") {
			const titleField = manifest?.collections[sourceName]?.titleField;
			return (contentQuery.data?.pages.flatMap((page) => page.items) ?? []).map((entry) => {
				const title = getEntryTitle(entry, titleField);
				return {
					key: `entry:${sourceName}:${entry.id}`,
					title,
					detail: entryPath(sourceName, entry, manifest) ?? undefined,
					status: entryStatusProblem(entry.status),
					inMenu:
						linked.has(`entry:${sourceName}:${entry.id}`) ||
						linked.has(`entry:${sourceName}:${entry.translationGroup}`),
					input: {
						type: contentItemType(sourceName),
						label: title,
						referenceCollection: sourceName,
						referenceId: entry.translationGroup ?? entry.id,
					},
				};
			});
		}
		if (sourceKind === "taxonomy") {
			return flattenTerms(termsQuery.data ?? [])
				.filter(({ term }) => !needle || term.label.toLocaleLowerCase().includes(needle))
				.map(({ term }) => ({
					key: `term:${sourceName}:${term.id}`,
					title: term.label,
					detail: termPath(sourceName, term.slug),
					inMenu: [sourceName, "*"].some(
						(taxonomy) =>
							linked.has(`term:${taxonomy}:${term.id}`) ||
							linked.has(`term:${taxonomy}:${term.translationGroup}`),
					),
					input: {
						type: "taxonomy",
						label: term.label,
						referenceCollection: sourceName,
						referenceId: term.translationGroup ?? term.id,
					},
				}));
		}
		if (sourceKind === "archive") {
			return collections
				.filter(
					(collection) =>
						!needle ||
						collection.label.toLocaleLowerCase().includes(needle) ||
						collection.slug.includes(needle),
				)
				.map((collection) => ({
					key: `archive:${collection.slug}`,
					title: t`All ${collection.label}`,
					detail: `/${collection.slug}/`,
					inMenu: linked.has(`archive:${collection.slug}`),
					input: {
						type: "collection",
						label: collection.label,
						referenceCollection: collection.slug,
					},
				}));
		}
		return [];
	}, [
		sourceKind,
		sourceName,
		manifest,
		contentQuery.data,
		termsQuery.data,
		collections,
		needle,
		linked,
		t,
	]);

	const isLoadingList =
		(sourceKind === "collection" && contentQuery.isLoading) ||
		(sourceKind === "taxonomy" && termsQuery.isLoading);
	const listError =
		(sourceKind === "collection" && contentQuery.error) ||
		(sourceKind === "taxonomy" && termsQuery.error);

	const stagedKeys = new Set(staged.map((entry) => entry.key));
	const toggle = (row: Staged) =>
		setStaged((previous) =>
			previous.some((entry) => entry.key === row.key)
				? previous.filter((entry) => entry.key !== row.key)
				: [...previous, { key: row.key, title: row.title, input: row.input }],
		);

	const isCustomSource = sourceKind === "custom" || sourceKind === "heading";
	const customProblems = {
		label: labelProblem(customLabel),
		url:
			sourceKind === "custom" && customLink.kind === "url" ? urlProblem(customLink.url) : undefined,
	};
	const customErrors: Partial<typeof customProblems> = customSubmitted ? customProblems : {};
	/** A link or heading typed into the fields but not yet added to the list. */
	const typedLink = customLink.kind === "target" || customLink.url.trim() !== "";
	const typedCustom =
		isCustomSource && (customLabel.trim() !== "" || (sourceKind === "custom" && typedLink));

	/** Clears the typed fields into an item to stage. */
	const clearCustom = (): Staged => {
		customCounter.current += 1;
		const label = customLabel.trim();
		const link = customLink;
		setCustomLabel("");
		setCustomLink({ kind: "url", url: "" });
		setLinkSession((session) => session + 1);
		setCustomSubmitted(false);
		const key = `${sourceKind}:${customCounter.current}`;
		if (sourceKind !== "custom") return { key, title: label, input: { type: "custom", label } };
		if (link.kind === "url") {
			const url = link.url.trim();
			return { key, title: label, detail: url, input: { type: "custom", label, customUrl: url } };
		}
		const { type, referenceCollection, referenceId, detail } = link.target;
		return {
			key,
			title: label,
			detail,
			input: {
				type,
				label,
				referenceCollection: referenceCollection ?? undefined,
				referenceId: referenceId ?? undefined,
			},
		};
	};

	/** The typed fields as an item to stage, or null after pointing at what's wrong with them. */
	const takeCustom = (): Staged | null => {
		if (customProblems.label || customProblems.url) {
			revealErrors(customFormRef.current, () => setCustomSubmitted(true));
			return null;
		}
		return clearCustom();
	};

	const changeSource = (value: string) => {
		// A complete link or heading left in the fields joins the list rather than
		// being dropped or turned into the new source's kind.
		if (typedCustom && !customProblems.label && !customProblems.url) {
			const entry = clearCustom();
			setStaged((previous) => [...previous, entry]);
		}
		setFocusOnOpen(false);
		setChosenSource(value);
		storeSource(value);
		setSearch("");
		setCustomSubmitted(false);
	};

	const stageCustom = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const entry = takeCustom();
		if (!entry) return;
		setStaged((previous) => [...previous, entry]);
		labelRef.current?.focus();
	};

	const parentOptions = React.useMemo(
		() => [
			{ value: TOP_LEVEL, label: t`Top level`, depth: 0 },
			...flattenMenu(items)
				.filter((entry) => entry.depth < MAX_DEPTH - 1)
				.map((entry) => ({ value: entry.id, label: entry.item.label, depth: entry.depth + 1 })),
		],
		[items, t],
	);
	const parentValue = parentOptions.some((option) => option.value === parentId)
		? parentId
		: TOP_LEVEL;

	const addMutation = useMutation({
		mutationFn: async (toAdd: Staged[]) => {
			const added: string[] = [];
			const createdIds: string[] = [];
			try {
				for (const entry of toAdd) {
					// oxlint-disable-next-line no-await-in-loop -- items are appended in order
					const created = await createMenuItem(
						menuName,
						{ ...entry.input, parentId: parentValue === TOP_LEVEL ? undefined : parentValue },
						{ locale: menuLocale },
					);
					added.push(entry.key);
					createdIds.push(created.id);
				}
			} finally {
				if (added.length > 0) {
					void queryClient.invalidateQueries({ queryKey: ["menu", menuName] });
					setStaged((previous) => previous.filter((entry) => !added.includes(entry.key)));
					onAdded?.(createdIds);
				}
			}
			return createdIds;
		},
		onSuccess: (createdIds) => {
			onOpenChange(false);
			toastManager.add({
				title: plural(createdIds.length, { one: "Added # item", other: "Added # items" }),
			});
		},
	});

	const submit = useSingleFlight(async () => {
		let toAdd = staged;
		if (typedCustom) {
			const entry = takeCustom();
			if (!entry) return;
			toAdd = [...staged, entry];
			setStaged(toAdd);
		}
		await addMutation.mutateAsync(toAdd);
	});

	const saving = addMutation.isPending;
	const count = staged.length + (typedCustom ? 1 : 0);
	const unsaved = staged.length > 0 || customLabel !== "" || typedLink;
	const stagedHere = staged.filter((entry) => entry.key.startsWith(`${sourceKind}:`));

	return (
		<LayerDialog.Root
			open={open}
			{...guardUnsavedInput(unsaved, onOpenChange)}
			dismissDisabled={saving}
		>
			<LayerDialog.Content size="lg">
				<LayerDialog.Title>{t`Add items`}</LayerDialog.Title>
				<LayerDialog.Description>
					{t`Pick from any source, then add them all at once.`}
				</LayerDialog.Description>
				<LayerDialog.Body>
					<div className="grid gap-4">
						<div className="flex gap-2 max-sm:flex-col">
							<Select
								aria-label={t`Source`}
								className="w-full sm:w-44"
								value={source}
								disabled={saving}
								onValueChange={(value) => value && changeSource(String(value))}
								items={sources}
							/>
							{!isCustomSource && (
								<div className="relative flex-1">
									<MagnifyingGlass
										className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-kumo-subtle"
										aria-hidden="true"
									/>
									<Input
										aria-label={t`Search`}
										placeholder={t`Search`}
										value={search}
										autoFocus={focusOnOpen}
										disabled={saving}
										onChange={(event) => setSearch(event.target.value)}
										className="w-full ps-9"
									/>
								</div>
							)}
						</div>

						<div className="h-80 overflow-y-auto rounded-lg ring ring-kumo-line">
							{isCustomSource ? (
								<div className="grid gap-4 p-3">
									<form
										ref={customFormRef}
										noValidate
										onSubmit={stageCustom}
										className="grid gap-4"
									>
										<Input
											ref={labelRef}
											label={t`Label`}
											autoFocus={focusOnOpen}
											value={customLabel}
											disabled={saving}
											onChange={(event) => setCustomLabel(event.target.value)}
											error={customErrors.label && t(customErrors.label)}
											aria-invalid={customErrors.label ? true : undefined}
										/>
										{sourceKind === "custom" && (
											<LinkField
												key={linkSession}
												label={t`Link`}
												link={customLink}
												onChange={(link) => {
													if (link.kind === "target" && customLabel.trim() === "") {
														setCustomLabel(link.target.title);
													}
													setCustomLink(link);
												}}
												locale={menuLocale}
												disabled={saving}
												openable={false}
												error={customErrors.url && t(customErrors.url)}
											/>
										)}
										<div>
											<Button
												type="submit"
												variant="secondary"
												disabled={saving}
												icon={<Plus aria-hidden="true" />}
											>
												{sourceKind === "heading" ? t`Add another heading` : t`Add another link`}
											</Button>
										</div>
									</form>
									{stagedHere.length > 0 && (
										<div className="-mx-3 border-t border-kumo-line">
											{stagedHere.map((entry) => (
												<PickRow
													key={entry.key}
													row={{ key: entry.key, title: entry.title, detail: entry.detail }}
													checked
													disabled={saving}
													onToggle={() => toggle(entry)}
												/>
											))}
										</div>
									)}
								</div>
							) : isLoadingList ? (
								<SkeletonRows />
							) : listError ? (
								<ListMessage>{t`Couldn't load this list.`}</ListMessage>
							) : rows.length === 0 ? (
								<ListMessage>
									{debouncedSearch
										? t`Nothing matches “${debouncedSearch}”.`
										: t`Nothing here yet.`}
								</ListMessage>
							) : (
								<>
									{rows.map((row) => (
										<PickRow
											key={row.key}
											row={row}
											checked={stagedKeys.has(row.key)}
											disabled={saving}
											onToggle={() => toggle(row)}
										/>
									))}
									{sourceKind === "collection" && contentQuery.hasNextPage && (
										<div className="p-3 text-center">
											<Button
												variant="secondary"
												size="sm"
												loading={contentQuery.isFetchingNextPage}
												onClick={() => void contentQuery.fetchNextPage()}
											>
												{t`Load more`}
											</Button>
										</div>
									)}
								</>
							)}
						</div>

						<div className="flex items-center gap-3">
							<span className="shrink-0 text-base text-kumo-subtle">{t`Add to`}</span>
							<Select
								aria-label={t`Add to`}
								className="min-w-0 flex-1 sm:w-56 sm:flex-none"
								value={parentValue}
								disabled={saving}
								onValueChange={(value) => setParentId(value ? String(value) : TOP_LEVEL)}
								items={Object.fromEntries(
									parentOptions.map((option) => [option.value, option.label]),
								)}
							>
								{parentOptions.map((option) => (
									<Select.Option key={option.value} value={option.value}>
										<span
											className="block truncate"
											style={{ paddingInlineStart: option.depth * (INDENT_WIDTH / 2) }}
										>
											<bdi>{option.label}</bdi>
										</span>
									</Select.Option>
								))}
							</Select>
							<span className="ms-auto shrink-0 text-base text-kumo-subtle tabular-nums">
								{plural(count, { one: "# selected", other: "# selected" })}
							</span>
						</div>
						<DialogError message={getMutationError(addMutation.error)} />
					</div>
				</LayerDialog.Body>
				<LayerDialog.Actions dismissLabel={t`Cancel`}>
					<LayerDialog.Action disabled={count === 0 || saving} loading={saving} onClick={submit}>
						{count === 0
							? t`Add items`
							: plural(count, { one: "Add # item", other: "Add # items" })}
					</LayerDialog.Action>
				</LayerDialog.Actions>
			</LayerDialog.Content>
		</LayerDialog.Root>
	);
}
