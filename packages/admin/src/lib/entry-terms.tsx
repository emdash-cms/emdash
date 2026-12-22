/**
 * The terms of the entry in the editor. Each taxonomy has one state, which the page header and
 * the settings panel both show and change, so a change in one shows in the other at once and is
 * saved once.
 */

import { useKumoToastManager } from "@cloudflare/kumo/components/toast";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { QueryObserver, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as React from "react";

import { isListConflict } from "./api/client.js";
import type { ContentItem } from "./api/content.js";
import { createTerm, createTermTranslation } from "./api/taxonomies.js";
import { ListSaver } from "./co-editing/outside-lists.js";
import { useStableCallback } from "./hooks.js";
import { inlineLabel } from "./inline-label.js";
import {
	entryTermsKey,
	fetchEntryTerms,
	setEntryTerms,
	taxonomyDefsQuery,
	termListQuery,
	useApplicableTaxonomies,
	type EntryTermsResponse,
	type TaxonomyDef,
	type TaxonomyTerm,
	type UnresolvedAssignment,
} from "./taxonomy-queries.js";

/** How many times a change is rebased on the entry's latest terms before its failure shows. */
const SAVE_ATTEMPTS = 3;
/** Saves closer together than this are one burst, confirmed once. */
const BURST_MS = 5000;

const NO_TERMS: readonly TaxonomyTerm[] = [];
const NO_ASSIGNMENTS: readonly UnresolvedAssignment[] = [];

/** An entry's terms in one taxonomy, as the editor shows them. */
export interface EntryTerms {
	/** The chosen terms' ids, with an assignment this locale can't show by its first translation. */
	readonly selectedIds: ReadonlySet<string>;
	/** The chosen terms this locale can show, in the order they were chosen. */
	readonly chosen: readonly TaxonomyTerm[];
	/** Orders terms from several taxonomies by when they were added; 0 is the entry as it opened. */
	readonly additions: ReadonlyMap<string, number>;
	/** The assignments this locale can't show, until they are removed. */
	readonly unresolved: readonly UnresolvedAssignment[];
	/** The entry's locale, as the server resolved it. */
	readonly locale: string | undefined;
	/** False until the entry's terms have been read. */
	readonly loaded: boolean;
}

export interface EntryTermsActions {
	/** Adds and removes terms. An entry that exists saves the change at once. */
	change: (change: { add?: readonly TaxonomyTerm[]; remove?: readonly string[] }) => void;
	/**
	 * Creates a term per name in the entry's locale, and chooses them together with `matched`.
	 * Rejects when a name couldn't be created, once the others are chosen.
	 */
	create: (names: readonly string[], matched?: readonly TaxonomyTerm[]) => Promise<void>;
	/** Gives an assignment this locale can't show a term in it. */
	translate: (assignment: UnresolvedAssignment) => Promise<void>;
}

/** The terms chosen for an entry before its first save, by taxonomy name. */
export type NewEntryTerms = Readonly<Record<string, readonly TaxonomyTerm[]>>;

interface EntryIdentity {
	readonly collection: string;
	/** Absent until the entry's first save. */
	readonly entryId: string | undefined;
	readonly taxonomy: string;
	readonly entryLocale: string | undefined;
}

interface EntryTermsReports {
	changed: (taxonomy: string, terms: readonly TaxonomyTerm[]) => void;
	saved: (taxonomy: string) => void;
	failed: (taxonomy: string, error: unknown) => void;
}

/** The entry's assignments as the editor selects them: an unresolved one by its first translation. */
function assignedIds({
	terms,
	unresolved,
}: Pick<EntryTermsResponse, "terms"> & Partial<EntryTermsResponse>): string[] {
	return [
		...terms.map((term) => term.id),
		...(unresolved ?? NO_ASSIGNMENTS).flatMap(({ translations }) => translations[0]?.id ?? []),
	];
}

/** `next` with the ids `shown` already has kept in their places, so nothing on screen moves. */
function keepPlaces(shown: readonly string[], next: readonly string[]): string[] {
	const wanted = new Set(next);
	const placed = shown.filter((id) => wanted.has(id));
	const seen = new Set(placed);
	return [...placed, ...next.filter((id) => !seen.has(id))];
}

let lastAddition = 0;

/**
 * One entry's terms in one taxonomy. It outlives the components that show it, so a save on its
 * way finishes after they unmount. Another editor can change the terms at any time, so each
 * change is rebased on the entry's latest terms and sent one at a time.
 */
class EntryTermsStore implements EntryTermsActions {
	readonly #queryClient: QueryClient;
	readonly #entry: EntryIdentity;
	readonly #reports: EntryTermsReports;
	readonly #observer: QueryObserver<EntryTermsResponse> | null;
	readonly #listeners = new Set<() => void>();
	/** Every term seen on the entry, chosen or created, which names it before the lists reload. */
	readonly #known = new Map<string, TaxonomyTerm>();
	readonly #additions = new Map<string, number>();
	#stopReading: (() => void) | null = null;
	#latest: EntryTermsResponse | undefined;
	#readFailed = false;
	#shown: readonly string[] = [];
	/** What was shown before the change that isn't saved yet. */
	#beforeChange: readonly string[] = [];
	#saver = this.#createSaver();
	#snapshot: EntryTerms;

	constructor(queryClient: QueryClient, entry: EntryIdentity, reports: EntryTermsReports) {
		this.#queryClient = queryClient;
		this.#entry = entry;
		this.#reports = reports;
		const { collection, entryId, taxonomy, entryLocale } = entry;
		this.#observer = entryId
			? new QueryObserver<EntryTermsResponse>(queryClient, {
					queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
					queryFn: () => fetchEntryTerms(collection, entryId, taxonomy),
				})
			: null;
		this.#snapshot = this.#takeSnapshot();
		this.#read();
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		if (this.#observer && !this.#stopReading) {
			this.#stopReading = this.#observer.subscribe(() => this.#read());
			this.#read();
		}
		return () => {
			this.#listeners.delete(listener);
			if (this.#listeners.size > 0) return;
			this.#stopReading?.();
			this.#stopReading = null;
		};
	};

	readonly getSnapshot = (): EntryTerms => this.#snapshot;

	readonly change: EntryTermsActions["change"] = ({ add = NO_TERMS, remove = [] }) => {
		const removed = new Set(remove);
		const next = this.#shown.filter((id) => !removed.has(id));
		for (const term of add) {
			this.#known.set(term.id, term);
			if (next.includes(term.id)) continue;
			next.push(term.id);
			this.#additions.set(term.id, ++lastAddition);
		}
		const before = this.#shown;
		if (next.length === before.length && next.every((id, index) => id === before[index])) return;
		if (!this.#saver.unsent) this.#beforeChange = before;
		this.#show(next);
		this.#reports.changed(this.#entry.taxonomy, this.#snapshot.chosen);
		if (this.#entry.entryId) this.#saver.change(before);
	};

	readonly create: EntryTermsActions["create"] = async (names, matched = NO_TERMS) => {
		const { taxonomy, entryLocale } = this.#entry;
		const created: TaxonomyTerm[] = [];
		const failed: string[] = [];
		let firstError: unknown;
		for (const name of names) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- the server numbers a taken slug from the terms before it
				const term = await createTerm(taxonomy, {
					label: name,
					...(entryLocale ? { locale: entryLocale } : {}),
				});
				created.push({ ...term, children: term.children ?? [] });
			} catch (error) {
				failed.push(name);
				firstError ??= error;
			}
		}
		if (created.length > 0) {
			const { queryKey } = termListQuery(taxonomy, entryLocale);
			const createdIds = new Set(created.map((term) => term.id));
			this.#queryClient.setQueryData(
				queryKey,
				(terms) => terms && [...terms.filter((term) => !createdIds.has(term.id)), ...created],
			);
			void this.#queryClient.invalidateQueries({
				queryKey: ["taxonomy-terms", taxonomy, entryLocale],
			});
		}
		this.change({ add: [...matched, ...created] });
		if (failed.length === 0) return;
		if (created.length === 0 && matched.length === 0 && firstError instanceof Error) {
			throw firstError;
		}
		throw new Error(i18n._(msg`Failed to create ${failed.join(", ")}`));
	};

	readonly translate: EntryTermsActions["translate"] = async (assignment) => {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		const source = assignment.translations[0];
		const { locale } = this.#snapshot;
		if (!source || !locale || !entryId) {
			throw new Error(i18n._(msg`A source and target locale are required`));
		}
		await createTermTranslation(taxonomy, source.slug, { locale }, { locale: source.locale });
		void this.#queryClient.invalidateQueries({
			queryKey: ["taxonomy-terms", taxonomy, entryLocale],
		});
		void this.#queryClient.invalidateQueries({
			queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
		});
	};

	#createSaver(): ListSaver<string> {
		return new ListSaver<string>({
			key: (id) => id,
			shown: () => [...this.#shown],
			save: (build) => this.#save(build),
			settled: (saved) => (saved ? this.#keepSaved(saved) : this.#rollBack()),
		});
	}

	async #save(build: (latest: readonly string[], complete: boolean) => string[]): Promise<void> {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) throw new Error("No entry ID");
		for (let attempt = 1; ; attempt++) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- a retry rebases on a fresh read
				const latest = await this.#queryClient.fetchQuery({
					queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
					queryFn: () => fetchEntryTerms(collection, entryId, taxonomy),
					staleTime: 0,
				});
				this.#learn(latest);
				const latestIds = assignedIds(latest);
				// oxlint-disable-next-line no-await-in-loop -- one attempt at a time
				await setEntryTerms(collection, entryId, taxonomy, build(latestIds, true), latestIds);
				return;
			} catch (error) {
				if (isListConflict(error) && attempt < SAVE_ATTEMPTS) continue;
				this.#reports.failed(taxonomy, error);
				throw error;
			}
		}
	}

	#keepSaved(saved: readonly string[]): void {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) return;
		this.#showNew(keepPlaces(this.#shown, saved));
		// A component that mounts before the refetch lands starts from what was saved.
		const savedIds = new Set(saved);
		const queryKey = entryTermsKey(collection, entryId, taxonomy, entryLocale);
		this.#queryClient.setQueryData<EntryTermsResponse>(
			queryKey,
			(latest) =>
				latest && {
					...latest,
					terms: saved.flatMap((id) => this.#known.get(id) ?? []),
					unresolved: (latest.unresolved ?? []).filter(({ translations }) =>
						savedIds.has(translations[0]?.id ?? ""),
					),
				},
		);
		void this.#queryClient.invalidateQueries({ queryKey });
		this.#reports.saved(taxonomy);
	}

	/** Shows the entry's terms again after a failed save, with nothing left to send. */
	#rollBack(): void {
		this.#saver = this.#createSaver();
		this.#show(
			this.#latest ? keepPlaces(this.#beforeChange, assignedIds(this.#latest)) : this.#beforeChange,
		);
		this.#reports.changed(this.#entry.taxonomy, this.#snapshot.chosen);
	}

	/** Takes in the entry's terms as last read, with a change still on its way on top. */
	#read(): void {
		const result = this.#observer?.getCurrentResult();
		if (!result) return;
		if (result.data && result.data !== this.#latest) {
			const opening = this.#latest === undefined;
			this.#learn(result.data);
			const next = keepPlaces(
				this.#shown,
				this.#saver.adopt(assignedIds(result.data), this.#shown),
			);
			if (opening) for (const id of next) if (!this.#additions.has(id)) this.#additions.set(id, 0);
			this.#showNew(next);
		} else if (result.isError !== this.#readFailed) {
			this.#readFailed = result.isError;
			this.#show(this.#shown);
		}
	}

	#learn(latest: EntryTermsResponse): void {
		this.#latest = latest;
		for (const term of latest.terms) this.#known.set(term.id, term);
	}

	/** Shows ids that may include another editor's terms, which go after the ones already here. */
	#showNew(ids: readonly string[]): void {
		for (const id of ids) if (!this.#additions.has(id)) this.#additions.set(id, ++lastAddition);
		this.#show(ids);
	}

	#show(ids: readonly string[]): void {
		this.#shown = ids;
		this.#snapshot = this.#takeSnapshot();
		for (const listener of this.#listeners) listener();
	}

	#takeSnapshot(): EntryTerms {
		const selectedIds = new Set(this.#shown);
		return {
			selectedIds,
			chosen: this.#shown.flatMap((id) => this.#known.get(id) ?? []),
			additions: new Map(this.#additions),
			unresolved: (this.#latest?.unresolved ?? NO_ASSIGNMENTS).filter(({ translations }) =>
				selectedIds.has(translations[0]?.id ?? ""),
			),
			locale: this.#latest?.entryLocale ?? this.#entry.entryLocale,
			loaded: !this.#observer || this.#latest !== undefined || this.#readFailed,
		};
	}
}

interface EntryTermsContextValue {
	/** The taxonomies the entry's collection takes, labelled for its locale. */
	readonly taxonomies: readonly TaxonomyDef[];
	/** False until the site's taxonomies have been read. */
	readonly taxonomiesLoaded: boolean;
	readonly entryLocale: string | undefined;
	readonly canEdit: boolean;
	readonly canManageTaxonomies: boolean;
	readonly store: (taxonomy: string) => EntryTermsStore;
}

const EntryTermsContext = React.createContext<EntryTermsContextValue | null>(null);

export interface EntryTermsProviderProps {
	collection: string;
	/** Absent until the entry's first save; the terms chosen before it go to `onChange` only. */
	entryId?: string;
	/** The entry's locale. Terms are read, chosen and created in it. */
	entryLocale?: string;
	/** The site's default locale, whose label a taxonomy uses when it has none in the entry's. */
	defaultLocale?: string;
	canEdit: boolean;
	/** Whether the person can create terms. Assigning one doesn't need it. */
	canManageTaxonomies: boolean;
	/** Whether the entry is on the site, where a saved change shows without a publish. */
	isLive: boolean;
	/** The terms in one taxonomy after each change made here. */
	onChange?: (taxonomy: string, terms: readonly TaxonomyTerm[]) => void;
	children: React.ReactNode;
}

/** Holds the entry's terms for everything inside it that shows them. */
export function EntryTermsProvider({
	collection,
	entryId,
	entryLocale,
	defaultLocale,
	canEdit,
	canManageTaxonomies,
	isLive,
	onChange,
	children,
}: EntryTermsProviderProps) {
	const { t, i18n: lingui } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const taxonomies = useApplicableTaxonomies(collection, entryLocale, defaultLocale);
	const taxonomiesLoaded = !useQuery(taxonomyDefsQuery).isPending;
	const taxonomyLabel = (name: string) =>
		taxonomies.find((taxonomy) => taxonomy.name === name)?.label ?? name;

	const changed = useStableCallback((taxonomy: string, terms: readonly TaxonomyTerm[]) =>
		onChange?.(taxonomy, terms),
	);
	const burstRef = React.useRef({ lastSave: -Infinity, taxonomies: [] as string[], toast: "" });
	const saved = useStableCallback((taxonomy: string) => {
		const burst = burstRef.current;
		const now = Date.now();
		if (now - burst.lastSave >= BURST_MS) burst.taxonomies = [];
		burst.lastSave = now;
		if (!isLive || burst.taxonomies.includes(taxonomy)) return;
		burst.taxonomies.push(taxonomy);
		const labels = new Intl.ListFormat(lingui.locale, { type: "conjunction" });
		const title = t`${labels.format(burst.taxonomies.map(taxonomyLabel))} updated`;
		if (burst.taxonomies.length > 1) {
			toastManager.update(burst.toast, { title });
			return;
		}
		burst.toast = toastManager.add({
			title,
			description: t`Saved immediately; term changes do not wait for Publish changes.`,
		});
	});
	const failed = useStableCallback((taxonomy: string, error: unknown) => {
		toastManager.add({
			title: t`Failed to update ${inlineLabel(taxonomyLabel(taxonomy), lingui.locale)}`,
			description: error instanceof Error ? error.message : t`An error occurred`,
			variant: "error",
		});
	});

	/** Kept across entries, so returning to one whose save is still on its way shows its change. */
	const savedEntryStoresRef = React.useRef(new Map<string, EntryTermsStore>());
	const store = React.useMemo(() => {
		const stores = entryId ? savedEntryStoresRef.current : new Map<string, EntryTermsStore>();
		return (taxonomy: string): EntryTermsStore => {
			const identity = JSON.stringify([collection, entryId, taxonomy, entryLocale]);
			let existing = stores.get(identity);
			if (!existing) {
				existing = new EntryTermsStore(
					queryClient,
					{ collection, entryId, taxonomy, entryLocale },
					{ changed, saved, failed },
				);
				stores.set(identity, existing);
			}
			return existing;
		};
	}, [collection, entryId, entryLocale, queryClient, changed, saved, failed]);

	const value = React.useMemo<EntryTermsContextValue>(
		() => ({
			taxonomies,
			taxonomiesLoaded,
			entryLocale,
			canEdit,
			canManageTaxonomies,
			store,
		}),
		[taxonomies, taxonomiesLoaded, entryLocale, canEdit, canManageTaxonomies, store],
	);
	return <EntryTermsContext.Provider value={value}>{children}</EntryTermsContext.Provider>;
}

/** Whether an `EntryTermsProvider` is around this component. */
export function useHasEntryTerms(): boolean {
	return React.useContext(EntryTermsContext) !== null;
}

/** The taxonomies of the entry in the editor, and what the person can do with its terms. */
export function useEntryTaxonomies(): Omit<EntryTermsContextValue, "store"> {
	const context = React.useContext(EntryTermsContext);
	if (!context) throw new Error("An entry's terms need an EntryTermsProvider");
	return context;
}

export type EntryTaxonomyTerms = EntryTerms & EntryTermsActions;

/** The entry's terms in each of `taxonomies`, in that order. */
export function useEntryTermsIn(taxonomies: readonly string[]): readonly EntryTaxonomyTerms[] {
	const context = React.useContext(EntryTermsContext);
	if (!context) throw new Error("An entry's terms need an EntryTermsProvider");
	const { store } = context;
	const names = JSON.stringify(taxonomies);
	const combined = React.useMemo(() => {
		const stores = (JSON.parse(names) as string[]).map(store);
		let states: readonly EntryTerms[] = [];
		let terms: readonly EntryTaxonomyTerms[] = [];
		return {
			subscribe: (listener: () => void) => {
				const stops = stores.map((entry) => entry.subscribe(listener));
				return () => {
					for (const stop of stops) stop();
				};
			},
			getSnapshot: () => {
				const next = stores.map((entry) => entry.getSnapshot());
				if (next.length !== states.length || next.some((state, index) => state !== states[index])) {
					states = next;
					terms = stores.map(({ change, create, translate }, index) => ({
						...next[index]!,
						change,
						create,
						translate,
					}));
				}
				return terms;
			},
		};
	}, [names, store]);
	return React.useSyncExternalStore(combined.subscribe, combined.getSnapshot, combined.getSnapshot);
}

/** The entry's terms in one taxonomy. */
export function useEntryTerms(taxonomy: string): EntryTaxonomyTerms {
	const names = React.useMemo(() => [taxonomy], [taxonomy]);
	return useEntryTermsIn(names)[0]!;
}

/** Whether a term stands in for one the entry's locale doesn't have. */
export function isFallbackTerm(term: TaxonomyTerm, entryLocale: string | undefined): boolean {
	return entryLocale !== undefined && term.locale.toLowerCase() !== entryLocale.toLowerCase();
}

/**
 * The terms a create request assigns, as term slugs by taxonomy. The server looks each slug up
 * in the new entry's locale, so a term from another locale waits for `settleNewEntryTerms`.
 */
export function newEntryTaxonomies(
	terms: NewEntryTerms,
	entryLocale: string | undefined,
): Record<string, string[]> | undefined {
	const taxonomies = Object.entries(terms).flatMap(([taxonomy, chosen]) => {
		const slugs = chosen
			.filter((term) => !isFallbackTerm(term, entryLocale))
			.map((term) => term.slug);
		return slugs.length > 0 ? [[taxonomy, slugs] as const] : [];
	});
	return taxonomies.length > 0 ? Object.fromEntries(taxonomies) : undefined;
}

/**
 * Finishes a new entry's terms once the create request has made it: assigns the ones the request
 * couldn't name, and caches them all, so the editor opens on them. Rejects when some couldn't be
 * assigned; the entry exists either way.
 */
export async function settleNewEntryTerms(
	queryClient: QueryClient,
	collection: string,
	entry: ContentItem,
	terms: NewEntryTerms,
	entryLocale: string | undefined,
): Promise<void> {
	const locale = entry.locale ?? undefined;
	let failure: unknown;
	await Promise.all(
		Object.entries(terms).map(async ([taxonomy, chosen]) => {
			let assigned = chosen;
			if (chosen.some((term) => isFallbackTerm(term, entryLocale))) {
				try {
					await setEntryTerms(
						collection,
						entry.id,
						taxonomy,
						chosen.map((term) => term.id),
					);
				} catch (error) {
					failure ??= error;
					assigned = chosen.filter((term) => !isFallbackTerm(term, entryLocale));
				}
			}
			if (assigned.length === 0) return;
			queryClient.setQueryData<EntryTermsResponse>(
				entryTermsKey(collection, entry.id, taxonomy, locale),
				{
					terms: [...assigned],
					unresolved: [],
					entryLocale: locale ?? assigned[0]!.locale,
					defaultLocale: locale ?? assigned[0]!.locale,
					implicitDefaultLocale: false,
				},
				// Already stale, so the editor reads the entry's terms as well.
				{ updatedAt: 0 },
			);
		}),
	);
	if (failure !== undefined) throw failure;
}
