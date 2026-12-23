import { Button } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import * as React from "react";

import { isFallbackTerm, useEntryTaxonomies, useEntryTermsIn } from "../../lib/entry-terms.js";
import { inlineLabel } from "../../lib/inline-label.js";
import { matchTermNames, splitTermNames, termExactMatches } from "../../lib/taxonomy-match.js";
import {
	flattenTerms,
	termListQuery,
	type FlatTaxonomyTerm,
	type TaxonomyDef,
	type TaxonomyTerm,
} from "../../lib/taxonomy-queries.js";
import { cn } from "../../lib/utils.js";
import { placeLike } from "./token-changes.js";
import { TokenField, type TokenCreate, type TokenOption } from "./TokenField.js";

export interface HeaderTermsProps {
	/** Null shows every taxonomy the collection has on one line. */
	taxonomy: string | null;
	variant: "line" | "row";
	/** The property row's visible label, for `row`. */
	labelledBy?: string;
}

/** The height of a line of chips, held while the entry's terms are on their way. */
const PENDING_LINE = "min-h-6 pointer-coarse:min-h-8";

interface TermLists {
	/** Each taxonomy's terms, flattened, or null until they have been read. */
	lists: (FlatTaxonomyTerm[] | null)[];
	failed: boolean;
}

function combineTermLists(results: UseQueryResult<TaxonomyTerm[]>[]): TermLists {
	return {
		lists: results.map(({ data }) => (data ? flattenTerms(data) : null)),
		failed: results.some(({ data, isError }) => !data && isError),
	};
}

/**
 * The entry's terms where its page shows them, edited in place. It shares its state with the
 * settings panel's Taxonomies section through `EntryTermsProvider`.
 */
export const HeaderTerms = React.memo(function HeaderTerms({
	taxonomy,
	variant,
	labelledBy,
}: HeaderTermsProps) {
	const { t, i18n } = useLingui();
	const entry = useEntryTaxonomies();
	const taxonomies = React.useMemo(
		() => entry.taxonomies.filter(({ name }) => taxonomy === null || name === taxonomy),
		[entry.taxonomies, taxonomy],
	);
	const entryTerms = useEntryTermsIn(taxonomies.map(({ name }) => name));
	const queryClient = useQueryClient();
	const [opened, setOpened] = React.useState(false);
	const { lists, failed } = useQueries({
		queries: taxonomies.map(({ name }) => ({
			...termListQuery(name, entry.entryLocale),
			enabled: entry.canEdit && opened,
		})),
		combine: combineTermLists,
	});

	/** Every term shown or looked up here, which can be chosen without the lists. */
	const knownRef = React.useRef(new Map<string, { taxonomy: string; term: TaxonomyTerm }>());
	taxonomies.forEach(({ name }, index) => {
		for (const term of entryTerms[index]!.chosen) {
			knownRef.current.set(term.id, { taxonomy: name, term });
		}
	});

	/**
	 * The order the chips were last left in, with the removed ones still in it, so one that comes
	 * back goes where it was.
	 */
	const [places, setPlaces] = React.useState<readonly string[]>([]);
	// A term added in any taxonomy goes last on the line, so the chips before it stay put.
	const placeOf = new Map(places.map((id, index) => [id, index]));
	const tokens = entryTerms
		.flatMap(({ chosen, additions }, index) =>
			chosen.map(({ id, label, slug }) => ({
				id,
				label,
				slug,
				group: taxonomies[index]!.name,
				added: additions.get(id) ?? 0,
			})),
		)
		.toSorted(
			(a, b) =>
				(placeOf.get(a.id) ?? Infinity) - (placeOf.get(b.id) ?? Infinity) || a.added - b.added,
		);

	if (!entry.taxonomiesLoaded || entryTerms.some((terms) => !terms.loaded)) {
		return <div className={PENDING_LINE} />;
	}
	if (taxonomies.length === 0) return null;
	const unresolved = entryTerms.reduce((count, terms) => count + terms.unresolved.length, 0);
	if (tokens.length === 0 && unresolved === 0 && !entry.canEdit && variant === "line") return null;
	const knownEmpty = unresolved === 0 && !entryTerms.some((terms) => terms.unknown);

	const grouped = taxonomies.length > 1;
	const optionsIn = (terms: readonly (readonly FlatTaxonomyTerm[] | null)[]) =>
		taxonomies.flatMap(({ name }, index) =>
			(terms[index] ?? []).map(({ term, depth, parent }): TokenOption => ({
				id: term.id,
				label: term.label,
				group: name,
				depth,
				hint: isFallbackTerm(term, entry.entryLocale)
					? t`${term.locale.toUpperCase()} fallback`
					: undefined,
				parent: parent?.label,
				slug: term.slug,
			})),
		);

	/** Its answer can come once another entry is open. `handleChange` still changes this one's terms. */
	const find = async () => {
		const read = await Promise.all(
			taxonomies.map(({ name }) =>
				queryClient.ensureQueryData(termListQuery(name, entry.entryLocale)),
			),
		);
		const terms = read.map((list) => flattenTerms(list));
		taxonomies.forEach(({ name }, index) => {
			for (const { term } of terms[index]!) knownRef.current.set(term.id, { taxonomy: name, term });
		});
		return optionsIn(terms);
	};

	const listOf = (type: Intl.ListFormatType, values: string[]) =>
		new Intl.ListFormat(i18n.locale, { type }).format(values);
	const singular = ({ label, labelSingular }: TaxonomyDef) =>
		inlineLabel(labelSingular || label, i18n.locale);

	const createIn = (definition: TaxonomyDef, index: number): TokenCreate => {
		return {
			id: definition.name,
			plan: (query, known, adding) => {
				const { existing, missing } = matchTermNames(
					splitTermNames(query, !definition.hierarchical),
					known.filter(({ group }) => group === definition.name),
				);
				const added = existing.filter(({ id }) => !entryTerms[index]!.selectedIds.has(id));
				const names = missing.filter(
					(name) => !adding.some((other) => termExactMatches({ label: other }, name)),
				);
				const place = definition.label;
				if (existing.length + missing.length > 1 && added.length + names.length > 0) {
					const list = listOf("conjunction", [...added.map((term) => term.label), ...names]);
					return {
						label: grouped ? t`Add ${list} to ${place}` : t`Add ${list}`,
						names,
						ids: added.map((term) => term.id),
					};
				}
				if (names.length === 0) return null;
				return { label: grouped ? t`Create “${names[0]!}” in ${place}` : undefined, names };
			},
			create: (name, wanted) => entryTerms[index]!.create([name], { wanted }),
		};
	};

	const handleChange = (ids: string[]) => {
		const wanted = new Set(ids);
		const order = [...places, ...tokens.map(({ id }) => id).filter((id) => !placeOf.has(id))];
		setPlaces(
			order.reduce<string[]>(
				(next, id) => (next.includes(id) ? next : placeLike(next, id, order)),
				ids,
			),
		);
		taxonomies.forEach(({ name }, index) => {
			const terms = entryTerms[index]!;
			const termOf = (id: string) => {
				const listed = lists[index]?.find(({ term }) => term.id === id);
				const known = knownRef.current.get(id);
				return listed?.term ?? (known?.taxonomy === name ? known.term : undefined);
			};
			terms.change({
				remove: terms.chosen.filter((term) => !wanted.has(term.id)).map((term) => term.id),
				add: ids.flatMap((id) => (terms.selectedIds.has(id) ? [] : (termOf(id) ?? []))),
			});
		});
	};

	const retryLists = () => {
		for (const { name } of taxonomies) {
			const { queryKey } = termListQuery(name, entry.entryLocale);
			void queryClient.refetchQueries({ queryKey, exact: true, type: "active" });
		}
	};

	return (
		<div
			data-emdash-outside="terms"
			role={labelledBy ? "group" : undefined}
			aria-labelledby={labelledBy}
			className={cn("min-w-0", unresolved > 0 && "flex flex-wrap items-center gap-1.5")}
		>
			<TokenField
				label={
					taxonomies.length > 2
						? t`Terms`
						: listOf(
								"conjunction",
								taxonomies.map(({ label }) => label),
							)
				}
				addLabel={
					taxonomies.length > 2
						? t`Add terms`
						: t`Add ${listOf("disjunction", taxonomies.map(singular))}`
				}
				emptyLabel={variant === "row" && knownEmpty ? t`Empty` : undefined}
				tokens={tokens}
				options={optionsIn(lists)}
				find={find}
				groups={grouped ? taxonomies.map(({ name, label }) => ({ id: name, label })) : undefined}
				onChange={handleChange}
				create={
					entry.canManageTaxonomies
						? taxonomies
								.map((definition, index) => ({ definition, create: createIn(definition, index) }))
								.toSorted(
									(a, b) => Number(a.definition.hierarchical) - Number(b.definition.hierarchical),
								)
								.map(({ create }) => create)
						: undefined
				}
				search={failed ? { status: "error", onRetry: retryLists } : undefined}
				readOnly={!entry.canEdit}
				loading={!failed && lists.some((list) => list === null)}
				onOpen={() => setOpened(true)}
			/>
			{unresolved > 0 && (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="-ms-1.5 h-6 w-auto max-w-[calc(100%+0.375rem)] rounded-md px-1.5 text-[13px] leading-5 font-normal text-kumo-subtle hover:text-kumo-default pointer-coarse:h-8"
					onClick={entry.showInSettings}
				>
					<span dir="auto" className="min-w-0 truncate">
						{plural(unresolved, {
							one: "# term in another language",
							other: "# terms in other languages",
						})}
					</span>
				</Button>
			)}
		</div>
	);
});
