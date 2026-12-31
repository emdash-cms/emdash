import { useLingui } from "@lingui/react/macro";
import * as React from "react";

import type { BylineCreditInput, BylineSummary } from "../../lib/api";
import { type BylineDirectory, useBylineSearch } from "../../lib/byline-directory.js";
import { BylineFormDialog, type BylineFormValues, isSameByline } from "../BylineFormDialog.js";
import { BylineAvatar } from "../ContentBylines.js";
import { TokenField, type TokenForm, type TokenOption } from "./TokenField.js";

/** The page of bylines the editor loads holds this many, so a full one may leave some out. */
const BYLINE_PAGE_SIZE = 100;

export interface HeaderBylinesProps {
	credits: readonly BylineCreditInput[];
	/** The automatic byline, shown while `credits` is empty. */
	inferred: BylineSummary | null;
	directory: BylineDirectory;
	/** The first page of bylines the editor already loads. */
	options: readonly BylineSummary[];
	/** `options` is still on its way. */
	loading?: boolean;
	/** Reads `options` again. Set only after reading them failed. */
	onRetry?: () => void;
	entryLocale: string | null;
	canEdit: boolean;
	onChange: (next: BylineCreditInput[]) => void;
	onQuickCreate?: (values: BylineFormValues) => Promise<BylineSummary>;
	/** Shows the settings panel's Bylines section, for roles and profiles. */
	onOpenSettings: () => void;
}

function toOption({ id, displayName, slug }: BylineSummary): TokenOption {
	return { id, label: displayName, slug };
}

/** The people readers see credited, picked, ordered and removed where the page shows them. */
export const HeaderBylines = React.memo(function HeaderBylines({
	credits,
	inferred,
	directory,
	options,
	loading,
	onRetry,
	entryLocale,
	canEdit,
	onChange,
	onQuickCreate,
	onOpenSettings,
}: HeaderBylinesProps) {
	const { t, i18n } = useLingui();
	const [query, setQuery] = React.useState("");
	const [formOpen, setFormOpen] = React.useState(false);
	const [newName, setNewName] = React.useState("");
	const search = useBylineSearch(query, entryLocale);
	const searching = query.trim() !== "";
	const searched = searching && search.status === "idle";
	const optionsFailed = !searching && onRetry !== undefined;
	const listed = searched ? search.results : options;
	const rows = React.useMemo(() => {
		const { compare } = new Intl.Collator(i18n.locale);
		return listed.map(toOption).toSorted((a, b) => compare(a.label, b.label));
	}, [i18n.locale, listed]);

	const editableRef = React.useRef(false);
	React.useLayoutEffect(() => {
		editableRef.current = canEdit;
		return () => {
			editableRef.current = false;
		};
	}, [canEdit]);
	/** Everyone found for a name typed before the search had its answer. */
	const foundRef = React.useRef(new Map<string, BylineSummary>());
	const find = async (name: string) => {
		const found = await search.find(name);
		// The page may show another entry by now, whose bylines `onChange` would change.
		if (!editableRef.current) throw new Error();
		for (const byline of found) foundRef.current.set(byline.id, byline);
		return found.map(toOption);
	};

	const bylineOf = (id: string) =>
		directory.get(id) ??
		listed.find((byline) => byline.id === id) ??
		foundRef.current.get(id) ??
		(inferred?.id === id ? inferred : undefined);

	/** Everyone credited here so far, so someone who comes back has their role again. */
	const creditedRef = React.useRef(new Map<string, BylineCreditInput>());
	for (const credit of credits) creditedRef.current.set(credit.bylineId, credit);

	const change = (ids: string[]) => {
		const before = credits.map((credit) => credit.bylineId);
		// Undo can bring back someone who leaves, once nothing else on the page names them.
		for (const id of new Set([...before, ...ids])) {
			const byline = before.includes(id) && ids.includes(id) ? undefined : bylineOf(id);
			if (byline) directory.remember(byline);
		}
		onChange(ids.map((id) => creditedRef.current.get(id) ?? { bylineId: id, roleLabel: null }));
	};

	/** Hands the byline the form creates to the menu's row that opened it. */
	const createdRef = React.useRef((_id: string) => {});
	const create: TokenForm[] = onQuickCreate
		? [
				{
					id: "byline",
					plan: (name, known) =>
						known.some(({ label, slug = "" }) => isSameByline({ displayName: label, slug }, name))
							? null
							: { names: [name] },
					openForm: (name) =>
						new Promise((resolve) => {
							createdRef.current = resolve;
							setNewName(name);
							setFormOpen(true);
						}),
				},
			]
		: [];

	return (
		<div data-emdash-outside="bylines" className="flex min-w-0">
			<TokenField
				label={t`Bylines`}
				addLabel={t`Add byline`}
				variant="person"
				tokens={credits.map(({ bylineId }) => {
					const byline = directory.get(bylineId);
					return byline ? toOption(byline) : { id: bylineId, label: t`Unknown byline` };
				})}
				automatic={
					credits.length === 0 && inferred
						? [
								{
									...toOption(inferred),
									note: t`Automatic, from the entry's owner. Once you add another byline, you can remove this one.`,
								},
							]
						: undefined
				}
				options={rows}
				find={find}
				loading={loading}
				search={{
					query,
					onQueryChange: setQuery,
					status: optionsFailed ? "error" : search.status,
					onRetry: optionsFailed ? onRetry : search.retry,
					truncated: searched ? search.truncated : options.length >= BYLINE_PAGE_SIZE,
				}}
				renderLead={(option) => {
					const byline = bylineOf(option.id);
					return byline ? <BylineAvatar byline={byline} /> : null;
				}}
				sortable
				readOnly={!canEdit}
				create={create}
				onChange={change}
				link={{ label: t`Roles and profiles`, onClick: onOpenSettings }}
			/>
			{onQuickCreate && canEdit && (
				<BylineFormDialog
					open={formOpen}
					onOpenChange={setFormOpen}
					bylineId={null}
					initialDisplayName={newName}
					onSubmit={onQuickCreate}
					onSaved={(byline) => {
						setFormOpen(false);
						directory.remember(byline);
						createdRef.current(byline.id);
					}}
					createLabel={t`Create and add`}
				/>
			)}
		</div>
	);
});
