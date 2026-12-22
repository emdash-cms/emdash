import { useLingui } from "@lingui/react/macro";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import * as React from "react";

import { isFallbackTerm, useEntryTaxonomies, useEntryTermsIn } from "../../lib/entry-terms.js";
import { inlineLabel } from "../../lib/inline-label.js";
import { matchTermNames, splitTermNames } from "../../lib/taxonomy-match.js";
import {
	flattenTerms,
	termListQuery,
	type FlatTaxonomyTerm,
	type TaxonomyDef,
	type TaxonomyTerm,
} from "../../lib/taxonomy-queries.js";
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
	/** The menu's search text while the terms couldn't be read, when there is nothing to filter. */
	const [failedQuery, setFailedQuery] = React.useState("");
	const { lists, failed } = useQueries({
		queries: taxonomies.map(({ name }) => ({
			...termListQuery(name, entry.entryLocale),
			enabled: entry.canEdit && opened,
		})),
		combine: combineTermLists,
	});

	// A term added in any taxonomy goes last on the line, so the chips before it stay put.
	const tokens = entryTerms
		.flatMap(({ chosen, additions }) =>
			chosen.map(({ id, label }) => ({ id, label, added: additions.get(id) ?? 0 })),
		)
		.toSorted((a, b) => a.added - b.added);

	if (!entry.taxonomiesLoaded || entryTerms.some((terms) => !terms.loaded)) {
		return <div className={PENDING_LINE} />;
	}
	if (taxonomies.length === 0) return null;
	if (tokens.length === 0 && !entry.canEdit && variant === "line") return null;

	const grouped = taxonomies.length > 1;
	const options = taxonomies.flatMap(({ name }, index) =>
		(lists[index] ?? []).map(({ term, depth, parent }): TokenOption => ({
			id: term.id,
			label: term.label,
			group: grouped ? name : undefined,
			depth,
			hint: isFallbackTerm(term, entry.entryLocale)
				? t`${term.locale.toUpperCase()} fallback`
				: parent?.label,
		})),
	);

	const names = (type: Intl.ListFormatType, values: string[]) =>
		new Intl.ListFormat(i18n.locale, { type }).format(values);
	const singular = ({ label, labelSingular }: TaxonomyDef) =>
		inlineLabel(labelSingular || label, i18n.locale);

	const createIn = (definition: TaxonomyDef, index: number): TokenCreate => {
		const sort = (query: string) =>
			matchTermNames(
				splitTermNames(query, !definition.hierarchical),
				(lists[index] ?? []).map(({ term }) => term),
			);
		return {
			id: definition.name,
			hint: grouped ? definition.label : undefined,
			label: (query) => {
				const { existing, missing } = sort(query);
				const added = existing.filter((term) => !entryTerms[index]!.selectedIds.has(term.id));
				if (existing.length + missing.length > 1 && added.length + missing.length > 0) {
					return t`Add ${names("conjunction", [...added.map((term) => term.label), ...missing])}`;
				}
				return missing[0] ? t`Create “${missing[0]}”` : null;
			},
			create: (query) => {
				const { existing, missing } = sort(query);
				return entryTerms[index]!.create(missing, existing);
			},
		};
	};

	const handleChange = (ids: string[]) => {
		const wanted = new Set(ids);
		entryTerms.forEach((terms, index) => {
			terms.change({
				remove: terms.chosen.filter((term) => !wanted.has(term.id)).map((term) => term.id),
				add: (lists[index] ?? [])
					.map(({ term }) => term)
					.filter((term) => wanted.has(term.id) && !terms.selectedIds.has(term.id)),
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
			className="min-w-0"
		>
			<TokenField
				label={names(
					"conjunction",
					taxonomies.map(({ label }) => label),
				)}
				addLabel={
					taxonomies.length > 2
						? t`Add terms`
						: t`Add ${names("disjunction", taxonomies.map(singular))}`
				}
				emptyLabel={variant === "row" ? t`Empty` : undefined}
				tokens={tokens}
				options={options}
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
				search={
					failed
						? {
								query: failedQuery,
								onQueryChange: setFailedQuery,
								status: "error",
								onRetry: retryLists,
							}
						: undefined
				}
				readOnly={!entry.canEdit}
				loading={!failed && lists.some((list) => list === null)}
				onOpen={() => setOpened(true)}
			/>
		</div>
	);
});
