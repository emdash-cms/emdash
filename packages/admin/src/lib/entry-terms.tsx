/**
 * The terms of the entry in the editor. Each taxonomy has one state, which the page header and
 * the settings panel both show and change, so a change in one shows in the other at once and is
 * saved once.
 */

import { useKumoToastManager } from "@cloudflare/kumo/components/toast";
import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	QueryObserver,
	useQueries,
	useQuery,
	useQueryClient,
	type QueryClient,
	type UseQueryResult,
} from "@tanstack/react-query";
import * as React from "react";

import { ApiResponseError, isConnectionError, isListConflict } from "./api/client.js";
import type { ContentItem } from "./api/content.js";
import { createTerm, createTermTranslation } from "./api/taxonomies.js";
import { ListSaver } from "./co-editing/outside-lists.js";
import { useStableCallback } from "./hooks.js";
import { inlineLabel } from "./inline-label.js";
import {
	entryTermsKey,
	fetchEntryTerms,
	flattenTerms,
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
/** How long an entry that has loaded waits for its header's terms before it opens without them. */
const HEADER_TERMS_WAIT_MS = 1000;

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
	/** False until the entry's terms have been read, or can't be. */
	readonly loaded: boolean;
	/** Whether they couldn't be read, so that showing none doesn't mean the entry has none. */
	readonly unknown: boolean;
}

export interface CreateTermsOptions {
	/** Terms to choose together with the new ones. */
	matched?: readonly TaxonomyTerm[];
	/** Asked about each new term once it exists. One that's no longer wanted isn't chosen. */
	wanted?: (id: string) => boolean;
}

export interface EntryTermsActions {
	/** Adds and removes terms. An entry that exists saves the change at once. */
	change: (change: { add?: readonly TaxonomyTerm[]; remove?: readonly string[] }) => void;
	/**
	 * Creates a term per name in the entry's locale and chooses them. Rejects when a name couldn't be
	 * created, once the others are chosen.
	 */
	create: (names: readonly string[], options?: CreateTermsOptions) => Promise<void>;
	/** Gives an assignment this locale can't show a term in it. */
	translate: (assignment: UnresolvedAssignment) => Promise<void>;
}

/** The terms chosen for an entry that doesn't exist yet. */
export interface NewEntryTerms {
	/**
	 * Makes the entry with `create`, which takes term slugs by taxonomy as the create request does,
	 * or undefined with none to name. Resolves with the entry once it's made, while the terms that
	 * request couldn't name and any chosen or created since are saved. The entry's editor shows them.
	 */
	readonly createEntry: (
		create: (taxonomies: Record<string, string[]> | undefined) => Promise<ContentItem>,
	) => Promise<ContentItem>;
}

interface EntryIdentity {
	readonly collection: string;
	/** Absent until the entry's first save. */
	readonly entryId: string | undefined;
	readonly taxonomy: string;
	readonly entryLocale: string | undefined;
}

/** A change that was taken back because it couldn't be saved. */
interface FailedChange {
	/** The labels of the terms it added and removed, without any the entry's locale can't name. */
	readonly added: readonly string[];
	readonly removed: readonly string[];
	/** How many terms it changed, named or not. */
	readonly size: number;
	readonly error: unknown;
	/** Makes the change again. Absent when its terms no longer exist. */
	readonly retry?: () => void;
}

/** What happened to a saved entry's terms names the entry, which may no longer be the open one. */
interface EntryTermsReports {
	changed: (taxonomy: string, terms: readonly TaxonomyTerm[]) => void;
	saved: (entryId: string, taxonomy: string) => void;
	failed: (entryId: string, taxonomy: string, change: FailedChange) => void;
	/** Whenever `unsent` may have changed. */
	unsentChanged: () => void;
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

/** Whether a request named something that no longer exists. */
function isMissing(error: unknown): boolean {
	return error instanceof ApiResponseError && error.status === 404;
}

/** `next` with the ids `shown` already has kept in their places, so nothing on screen moves. */
function keepPlaces(shown: readonly string[], next: readonly string[]): string[] {
	const wanted = new Set(next);
	const placed = shown.filter((id) => wanted.has(id));
	const seen = new Set(placed);
	return [...placed, ...next.filter((id) => !seen.has(id))];
}

let lastAddition = 0;
/** The stores of the entry last created here, which its editor goes on with. */
let createdStores: ReadonlyMap<string, EntryTermsStore> = new Map();

/** The stores whose changes are still on their way, wherever the person has gone since. */
const unsentStores = new Set<EntryTermsStore>();

function askBeforeUnload(event: BeforeUnloadEvent): void {
	event.preventDefault();
}

/**
 * One entry's terms in one taxonomy. It outlives the components that show it, so a save on its
 * way finishes after they unmount. Another editor can change the terms at any time, so each
 * change is rebased on the entry's latest terms and sent one at a time.
 */
class EntryTermsStore implements EntryTermsActions {
	readonly #queryClient: QueryClient;
	#entry: EntryIdentity;
	#reports: EntryTermsReports;
	/** Whether it began before the entry existed, so that it knows the entry's terms unread. */
	readonly #startedNew: boolean;
	#observer: QueryObserver<EntryTermsResponse> | null;
	readonly #listeners = new Set<() => void>();
	/** Every term seen on the entry, chosen or created, which names it before the lists reload. */
	readonly #known = new Map<string, TaxonomyTerm>();
	readonly #additions = new Map<string, number>();
	#stopReading: (() => void) | null = null;
	#latest: EntryTermsResponse | undefined;
	#readFailed = false;
	#shown: readonly string[] = [];
	/** What was shown before the change that isn't saved yet, without the ones already saved. */
	#beforeChange: readonly string[] = [];
	#saveError: unknown;
	/** The ids the last failed save sent that the taxonomy's list doesn't have. */
	#unlisted: ReadonlySet<string> = new Set();
	#creating = 0;
	#saver = this.#createSaver();
	#snapshot: EntryTerms;

	constructor(queryClient: QueryClient, entry: EntryIdentity, reports: EntryTermsReports) {
		this.#queryClient = queryClient;
		this.#entry = entry;
		this.#reports = reports;
		this.#startedNew = entry.entryId === undefined;
		this.#observer = this.#createObserver();
		this.#snapshot = this.#takeSnapshot();
		this.#read();
	}

	#createObserver(): QueryObserver<EntryTermsResponse> | null {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) return null;
		return new QueryObserver<EntryTermsResponse>(this.#queryClient, {
			queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
			queryFn: () => fetchEntryTerms(collection, entryId, taxonomy),
		});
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

	get taxonomy(): string {
		return this.#entry.taxonomy;
	}

	/** Whether a change to a saved entry is still on its way. */
	get unsent(): boolean {
		return this.#entry.entryId !== undefined && (this.#saver.unsent || this.#creating > 0);
	}

	/** Whether it holds the terms of the entry `entryId`, as `queryClient` reads them. */
	isOf(queryClient: QueryClient, collection: string, entryId: string): boolean {
		return (
			this.#queryClient === queryClient &&
			this.#entry.collection === collection &&
			this.#entry.entryId === entryId
		);
	}

	/** Reports to another editor, once that one shows the entry. */
	reportTo(reports: EntryTermsReports): void {
		this.#reports = reports;
	}

	/** Closing or reloading the tab asks first for as long as a change is on its way. */
	#unsentChanged(): void {
		if (this.unsent) unsentStores.add(this);
		else unsentStores.delete(this);
		if (unsentStores.size > 0) window.addEventListener("beforeunload", askBeforeUnload);
		else window.removeEventListener("beforeunload", askBeforeUnload);
		this.#reports.unsentChanged();
	}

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

	readonly create: EntryTermsActions["create"] = async (names, options = {}) => {
		this.#creating++;
		this.#unsentChanged();
		try {
			await this.#create(names, options);
		} finally {
			this.#creating--;
			this.#unsentChanged();
		}
	};

	async #create(
		names: readonly string[],
		{ matched = NO_TERMS, wanted = () => true }: CreateTermsOptions,
	): Promise<void> {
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
		this.change({ add: [...matched, ...created.filter((term) => wanted(term.id))] });
		if (failed.length === 0) return;
		if (created.length === 0 && matched.length === 0 && firstError instanceof Error) {
			throw firstError;
		}
		const list = new Intl.ListFormat(i18n.locale, { type: "conjunction" });
		throw new Error(i18n._(msg`Failed to create ${list.format(failed)}`));
	}

	/**
	 * Moves the terms chosen before the entry existed onto it. `assigned` is what its create
	 * request gave it, so what differs from that is saved now, and each later change at once.
	 */
	handOver(entry: ContentItem, assigned: readonly TaxonomyTerm[]): void {
		this.#entry = { ...this.#entry, entryId: entry.id, entryLocale: entry.locale ?? undefined };
		this.#observer = this.#createObserver();
		this.#cacheAssigned(assigned);
		const before = assigned.map((term) => term.id);
		const shown = new Set(this.#shown);
		if (shown.size !== before.length || !before.every((id) => shown.has(id))) {
			this.#beforeChange = before;
			this.#saver.change(before);
		}
		this.#unsentChanged();
	}

	/** Caches the terms the entry was created with, already stale, so its editor opens on them. */
	#cacheAssigned(assigned: readonly TaxonomyTerm[]): void {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId || assigned.length === 0) return;
		const locale = entryLocale ?? assigned[0]!.locale;
		this.#queryClient.setQueryData<EntryTermsResponse>(
			entryTermsKey(collection, entryId, taxonomy, entryLocale),
			{
				terms: [...assigned],
				unresolved: [],
				entryLocale: locale,
				defaultLocale: locale,
				implicitDefaultLocale: false,
			},
			{ updatedAt: 0 },
		);
	}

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
			changed: () => this.#unsentChanged(),
		});
	}

	async #save(build: (latest: readonly string[], complete: boolean) => string[]): Promise<void> {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) throw new Error("No entry ID");
		const sent = this.#shown;
		for (let attempt = 1; ; attempt++) {
			let next: readonly string[] = [];
			try {
				// oxlint-disable-next-line no-await-in-loop -- a retry rebases on a fresh read
				const latest = await this.#queryClient.fetchQuery({
					queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
					queryFn: () => fetchEntryTerms(collection, entryId, taxonomy),
					staleTime: 0,
				});
				this.#learn(latest);
				const latestIds = assignedIds(latest);
				next = build(latestIds, true);
				// oxlint-disable-next-line no-await-in-loop -- one attempt at a time
				await setEntryTerms(collection, entryId, taxonomy, next, latestIds);
				this.#cacheSaved(latest, next);
				this.#beforeChange = sent;
				return;
			} catch (error) {
				if (isListConflict(error) && attempt < SAVE_ATTEMPTS) continue;
				this.#saveError = error;
				// oxlint-disable-next-line no-await-in-loop -- the last attempt
				this.#unlisted = isMissing(error) ? await this.#findUnlisted(next) : new Set();
				throw error;
			}
		}
	}

	/**
	 * Which of the terms with these ids are gone from the list the menu shows. A term that stood in
	 * from another locale is listed by its translation once it has one.
	 */
	async #findUnlisted(ids: readonly string[]): Promise<ReadonlySet<string>> {
		const { taxonomy, entryLocale } = this.#entry;
		try {
			const terms = await this.#queryClient.fetchQuery({
				...termListQuery(taxonomy, entryLocale),
				staleTime: 0,
			});
			const listed = new Set(
				flattenTerms(terms).flatMap(({ term }) => [term.id, term.translationGroup]),
			);
			return new Set(
				ids.filter(
					(id) => !listed.has(id) && !listed.has(this.#known.get(id)?.translationGroup ?? id),
				),
			);
		} catch {
			return new Set();
		}
	}

	/**
	 * Caches what a save left on the entry, for a component that mounts before the next read and
	 * for a later change that fails.
	 */
	#cacheSaved(latest: EntryTermsResponse, saved: readonly string[]): void {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) return;
		const savedIds = new Set(saved);
		this.#latest = {
			...latest,
			terms: saved.flatMap((id) => this.#known.get(id) ?? []),
			unresolved: (latest.unresolved ?? []).filter(({ translations }) =>
				savedIds.has(translations[0]?.id ?? ""),
			),
		};
		this.#queryClient.setQueryData(
			entryTermsKey(collection, entryId, taxonomy, entryLocale),
			this.#latest,
		);
	}

	#keepSaved(saved: readonly string[]): void {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) return;
		this.#showNew(keepPlaces(this.#shown, saved));
		void this.#queryClient.invalidateQueries({
			queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
		});
		this.#reports.saved(entryId, taxonomy);
	}

	/**
	 * Shows the entry's terms again after a failed save, with nothing left to send. A term that no
	 * longer exists fails alone, and the rest of the change is sent without it.
	 */
	#rollBack(): void {
		const { collection, entryId, taxonomy, entryLocale } = this.#entry;
		if (!entryId) return;
		const wanted = this.#shown;
		const before = this.#beforeChange;
		const add = wanted.flatMap((id) => (before.includes(id) ? [] : (this.#known.get(id) ?? [])));
		const remove = before.filter((id) => !wanted.includes(id));
		this.#saver = this.#createSaver();
		// An assignment this locale can't show isn't listed either, so only what was added counts.
		const deleted = add.filter(({ id }) => this.#unlisted.has(id));
		if (deleted.length > 0) {
			this.#reports.failed(entryId, taxonomy, {
				added: deleted.map(({ label }) => label),
				removed: [],
				size: deleted.length,
				error: this.#saveError,
			});
			if (add.length + remove.length > deleted.length) {
				const deletedIds = new Set(deleted.map(({ id }) => id));
				this.#show(wanted.filter((id) => !deletedIds.has(id)));
				this.#reports.changed(taxonomy, this.#snapshot.chosen);
				this.#saver.change(before);
				return;
			}
		}
		this.#show(this.#latest ? keepPlaces(before, assignedIds(this.#latest)) : before);
		this.#reports.changed(taxonomy, this.#snapshot.chosen);
		// A change taken back before it could be saved leaves nothing to report.
		if (deleted.length === 0 && add.length + remove.length > 0) {
			this.#reports.failed(entryId, taxonomy, {
				added: add.map(({ label }) => label),
				removed: remove.flatMap((id) => this.#known.get(id)?.label ?? []),
				size: add.length + remove.length,
				error: this.#saveError,
				retry: () => this.change({ add, remove }),
			});
		}
		// The save can have reached the server without its answer reaching the editor.
		void this.#queryClient.invalidateQueries({
			queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
		});
	}

	/** Takes in the entry's terms as last read, with a change still on its way on top. */
	#read(): void {
		const result = this.#observer?.getCurrentResult();
		if (!result) return;
		if (result.data && result.data !== this.#latest) {
			const opening = !this.#startedNew && this.#latest === undefined;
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
		const known = this.#startedNew || this.#latest !== undefined;
		return {
			selectedIds,
			chosen: this.#shown.flatMap((id) => this.#known.get(id) ?? []),
			additions: new Map(this.#additions),
			unresolved: (this.#latest?.unresolved ?? NO_ASSIGNMENTS).filter(({ translations }) =>
				selectedIds.has(translations[0]?.id ?? ""),
			),
			locale: this.#latest?.entryLocale ?? this.#entry.entryLocale,
			loaded: known || this.#readFailed,
			unknown: !known && this.#readFailed,
		};
	}
}

/**
 * Whether a create request may have been refused for a term it named: one deleted or renamed since
 * it was chosen. A refused field comes with details.
 */
function mayBeAboutTerms(error: unknown): boolean {
	return error instanceof ApiResponseError && error.code === "VALIDATION_ERROR" && !error.details;
}

/** The terms of an entry until its first save makes it. They can still change while it does. */
class NewEntry implements NewEntryTerms {
	readonly stores = new Map<string, EntryTermsStore>();
	/** Set once the entry is made. A taxonomy first shown after that is that entry's from the start. */
	created: Pick<EntryIdentity, "entryId" | "entryLocale"> | undefined;
	readonly #locale: string | undefined;

	constructor(locale: string | undefined) {
		this.#locale = locale;
	}

	readonly createEntry: NewEntryTerms["createEntry"] = async (create) => {
		// The server looks each slug up in the new entry's locale, so a term that stands in from
		// another locale is saved by its id once the entry exists.
		const named = new Map(
			Array.from(this.stores.values(), (store) => [
				store,
				store.getSnapshot().chosen.filter((term) => !isFallbackTerm(term, this.#locale)),
			]),
		);
		const slugs = [...named].flatMap(([{ taxonomy }, terms]) =>
			terms.length > 0 ? [[taxonomy, terms.map((term) => term.slug)] as const] : [],
		);
		let entry: ContentItem;
		try {
			entry = await create(slugs.length > 0 ? Object.fromEntries(slugs) : undefined);
		} catch (error) {
			if (slugs.length === 0 || !mayBeAboutTerms(error)) throw error;
			// Saved by id instead: that still finds a renamed term, and only the terms fail if one is gone.
			entry = await create(undefined);
			named.clear();
		}
		this.created = { entryId: entry.id, entryLocale: entry.locale ?? undefined };
		createdStores = this.stores;
		for (const store of this.stores.values()) store.handOver(entry, named.get(store) ?? []);
		return entry;
	};
}

/** What a report about an entry's terms says of the entry. */
interface ReportedEntry {
	readonly isLive: boolean;
	readonly taxonomyLabel: (taxonomy: string) => string;
}

/**
 * Follows the focus until `forget`, to find where it was before a toast took it. The toast's
 * button goes away with the toast, which would leave the focus nowhere.
 */
function rememberFocus() {
	const focused: Element[] = [];
	const remember = (element: EventTarget | null) => {
		if (!(element instanceof Element)) return;
		// A menu closes when the toast is pressed, and what opened it stays.
		const menu = element.closest('[role="dialog"][id]');
		const opener = menu && document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`);
		if (opener) focused.push(opener);
		focused.push(element);
	};
	const onFocusIn = (event: FocusEvent) => remember(event.target);
	remember(document.activeElement);
	document.addEventListener("focusin", onFocusIn);
	return {
		forget: () => document.removeEventListener("focusin", onFocusIn),
		/** The last element still on the page that had the focus outside `toasts`. */
		outside: (toasts: Element | null) =>
			focused.findLast(
				(element): element is HTMLElement =>
					element instanceof HTMLElement && element.isConnected && !toasts?.contains(element),
			),
	};
}

interface EntryTermsContextValue {
	/** The taxonomies the entry's collection takes, labelled for its locale. */
	readonly taxonomies: readonly TaxonomyDef[];
	/** False until the site's taxonomies have been read. */
	readonly taxonomiesLoaded: boolean;
	readonly entryLocale: string | undefined;
	readonly canEdit: boolean;
	readonly canManageTaxonomies: boolean;
	/** Shows the entry's terms in the settings panel, which holds the ones this locale can't show. */
	readonly showInSettings: () => void;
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
	/** Whether a change to a saved entry's terms is still on its way. */
	onUnsentChange?: (unsent: boolean) => void;
	/** Opens the settings panel on the entry's terms. */
	onShowInSettings?: () => void;
	/** The terms of an entry that has no `entryId`, for its first save. */
	newEntryRef?: React.Ref<NewEntryTerms>;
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
	onUnsentChange,
	onShowInSettings,
	newEntryRef,
	children,
}: EntryTermsProviderProps) {
	const { t, i18n: lingui } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const taxonomies = useApplicableTaxonomies(collection, entryLocale, defaultLocale);
	const taxonomiesLoaded = !useQuery(taxonomyDefsQuery).isPending;
	const shownEntry: ReportedEntry = {
		isLive,
		taxonomyLabel: (name) => taxonomies.find((taxonomy) => taxonomy.name === name)?.label ?? name,
	};
	/** Each entry as it was last open here, for a save that finishes once another one is. */
	const entriesRef = React.useRef(new Map<string, ReportedEntry>());
	if (entryId) entriesRef.current.set(entryId, shownEntry);
	const reportedEntry = (id: string) => entriesRef.current.get(id) ?? shownEntry;

	const changed = useStableCallback((taxonomy: string, terms: readonly TaxonomyTerm[]) =>
		onChange?.(taxonomy, terms),
	);
	const burstRef = React.useRef({
		entryId: "",
		lastSave: -Infinity,
		confirmed: [] as string[],
		/** The toast on screen, with the taxonomies it names. */
		toast: null as { id: string; taxonomies: string[] } | null,
	});
	const saved = useStableCallback((savedId: string, taxonomy: string) => {
		const burst = burstRef.current;
		const { isLive: savedLive, taxonomyLabel } = reportedEntry(savedId);
		const now = Date.now();
		if (burst.entryId !== savedId || now - burst.lastSave >= BURST_MS) {
			burst.confirmed = [];
			burst.toast = null;
		}
		burst.entryId = savedId;
		burst.lastSave = now;
		if (!savedLive || burst.confirmed.includes(taxonomy)) return;
		burst.confirmed.push(taxonomy);
		const named = [...(burst.toast?.taxonomies ?? []), taxonomy];
		const labels = new Intl.ListFormat(lingui.locale, { type: "conjunction" });
		const title = t`${labels.format(named.map(taxonomyLabel))} updated`;
		if (burst.toast) {
			burst.toast.taxonomies = named;
			toastManager.update(burst.toast.id, { title, timeout: BURST_MS });
			return;
		}
		const toast = { id: "", taxonomies: named };
		toast.id = toastManager.add({
			title,
			description: t`Saved immediately; term changes do not wait for Publish changes.`,
			onClose: () => {
				if (burst.toast === toast) burst.toast = null;
			},
		});
		burst.toast = toast;
	});
	const failed = useStableCallback(
		(failedId: string, taxonomy: string, { added, removed, size, error, retry }: FailedChange) => {
			const names = new Intl.ListFormat(lingui.locale, { type: "conjunction" });
			const label = inlineLabel(reportedEntry(failedId).taxonomyLabel(taxonomy), lingui.locale);
			let title = t`Couldn’t update ${label}`;
			if (added.length === size) title = t`Couldn’t add ${names.format(added)}`;
			else if (removed.length === size) title = t`Couldn’t remove ${names.format(removed)}`;
			if (!retry) {
				const description = plural(size, {
					one: "The term no longer exists.",
					other: "The terms no longer exist.",
				});
				toastManager.add({ title, description, variant: "error" });
				return;
			}
			let description = t`An error occurred`;
			if (isConnectionError(error)) description = t`Check your connection.`;
			else if (error instanceof Error) description = error.message;
			const focus = rememberFocus();
			const id: string = toastManager.add({
				title,
				description,
				variant: "error",
				onRemove: focus.forget,
				actions: [
					{
						children: t`Try again`,
						variant: "secondary",
						size: "sm",
						onClick: ({ currentTarget }: React.MouseEvent) => {
							const before = focus.outside(currentTarget.closest('[role="region"]'));
							toastManager.close(id);
							retry();
							before?.focus({ preventScroll: true });
						},
					},
				],
			});
		},
	);

	/** Kept across entries, so returning to one whose save is still on its way shows its change. */
	const savedEntryStoresRef = React.useRef(new Map<string, EntryTermsStore>());
	const unsentChanged = useStableCallback(() =>
		onUnsentChange?.([...savedEntryStoresRef.current.values()].some((entry) => entry.unsent)),
	);
	const reports = React.useMemo<EntryTermsReports>(
		() => ({ changed, saved, failed, unsentChanged }),
		[changed, saved, failed, unsentChanged],
	);
	const { store, newEntry } = React.useMemo(() => {
		const unsaved = new NewEntry(entryLocale);
		const stores = entryId ? savedEntryStoresRef.current : unsaved.stores;
		const identityOf = (taxonomy: string) =>
			JSON.stringify([collection, entryId, taxonomy, entryLocale]);
		// Another editor of this entry can have closed with a change still on its way, and the page
		// it was created on with a name still being looked up.
		for (const kept of [...unsentStores, ...createdStores.values()]) {
			if (!entryId || !kept.isOf(queryClient, collection, entryId)) continue;
			const identity = identityOf(kept.taxonomy);
			if (!stores.has(identity)) stores.set(identity, kept);
		}
		return {
			newEntry: unsaved,
			store: (taxonomy: string): EntryTermsStore => {
				const identity = identityOf(taxonomy);
				let existing = stores.get(identity);
				if (!existing) {
					existing = new EntryTermsStore(
						queryClient,
						{ collection, taxonomy, ...(unsaved.created ?? { entryId, entryLocale }) },
						reports,
					);
					stores.set(identity, existing);
				}
				return existing;
			},
		};
	}, [collection, entryId, entryLocale, queryClient, reports]);
	React.useEffect(() => {
		for (const entry of savedEntryStoresRef.current.values()) entry.reportTo(reports);
		unsentChanged();
	}, [store, reports, unsentChanged]);
	React.useImperativeHandle(newEntryRef, () => newEntry, [newEntry]);

	const showInSettings = useStableCallback(() => onShowInSettings?.());
	const value = React.useMemo<EntryTermsContextValue>(
		() => ({
			taxonomies,
			taxonomiesLoaded,
			entryLocale,
			canEdit,
			canManageTaxonomies,
			showInSettings,
			store,
		}),
		[
			taxonomies,
			taxonomiesLoaded,
			entryLocale,
			canEdit,
			canManageTaxonomies,
			showInSettings,
			store,
		],
	);
	return <EntryTermsContext.Provider value={value}>{children}</EntryTermsContext.Provider>;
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

function anyPending(results: UseQueryResult<EntryTermsResponse>[]): boolean {
	return results.some(({ isPending }) => isPending);
}

/**
 * Reads the terms of an entry's header while the entry itself loads. The header holds one line for
 * terms on their way, so an editor that opened before them would move the text down as they
 * arrive. True once the editor can open, and from then on for that entry.
 */
export function useHeaderTermsRead({
	collection,
	entryId,
	entryLocale,
	taxonomies,
	entryRead,
}: {
	collection: string;
	entryId: string;
	/** The entry's locale, or the one it's expected in until it has loaded. */
	entryLocale: string | undefined;
	/** The taxonomies the header shows. */
	taxonomies: readonly string[];
	entryRead: boolean;
}): boolean {
	const definitionsPending = useQuery({
		...taxonomyDefsQuery,
		enabled: taxonomies.length > 0,
	}).isPending;
	const termsPending = useQueries({
		queries: taxonomies.map((taxonomy) => ({
			queryKey: entryTermsKey(collection, entryId, taxonomy, entryLocale),
			queryFn: () => fetchEntryTerms(collection, entryId, taxonomy),
			enabled: entryRead || entryLocale !== undefined,
		})),
		combine: anyPending,
	});
	const pending = taxonomies.length > 0 && (definitionsPending || termsPending);
	const entry = JSON.stringify([collection, entryId]);
	const [openedEntry, setOpenedEntry] = React.useState<string>();
	const opened = openedEntry === entry;
	const canOpen = entryRead && !pending;
	if (canOpen && !opened) setOpenedEntry(entry);
	React.useEffect(() => {
		if (!entryRead || opened) return;
		const timer = setTimeout(setOpenedEntry, HEADER_TERMS_WAIT_MS, entry);
		return () => clearTimeout(timer);
	}, [entry, entryRead, opened]);
	return opened || canOpen;
}

/** Whether a term stands in for one the entry's locale doesn't have. */
export function isFallbackTerm(term: TaxonomyTerm, entryLocale: string | undefined): boolean {
	return entryLocale !== undefined && term.locale.toLowerCase() !== entryLocale.toLowerCase();
}
