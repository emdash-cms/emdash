import { Button } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import * as React from "react";

import type { BylineCreditInput, BylineSummary } from "../../lib/api";
import { type BylineDirectory, useBylineSearch } from "../../lib/byline-directory.js";
import { BylineFormDialog, type BylineFormValues, isSameByline } from "../BylineFormDialog.js";
import { BylineAvatar } from "../ContentBylines.js";
import { type TokenCreate, TokenField, type TokenOption } from "./TokenField.js";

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

function toOption(byline: BylineSummary): TokenOption {
	return { id: byline.id, label: byline.displayName };
}

/** Rows for the menu, where people with the same name are told apart by their slugs. */
function toRows(bylines: readonly BylineSummary[]): TokenOption[] {
	const seen = new Map<string, number>();
	for (const { displayName } of bylines) seen.set(displayName, (seen.get(displayName) ?? 0) + 1);
	return bylines.map((byline) => ({
		...toOption(byline),
		hint: seen.get(byline.displayName) === 1 ? undefined : byline.slug,
	}));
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
	const { t } = useLingui();
	const [query, setQuery] = React.useState("");
	const [formOpen, setFormOpen] = React.useState(false);
	const [newName, setNewName] = React.useState("");
	const search = useBylineSearch(query, entryLocale);
	const searching = query.trim() !== "";
	const searched = searching && search.status === "idle";
	const optionsFailed = !searching && onRetry !== undefined;
	const listed = searched ? search.results : options;

	const bylineOf = (id: string) =>
		directory.get(id) ??
		listed.find((byline) => byline.id === id) ??
		(inferred?.id === id ? inferred : undefined);

	/** Everyone credited here so far, so someone who comes back has their role again. */
	const creditedRef = React.useRef(new Map<string, BylineCreditInput>());
	for (const credit of credits) creditedRef.current.set(credit.bylineId, credit);

	const change = (ids: string[]) => {
		const current = new Set(credits.map((credit) => credit.bylineId));
		for (const id of ids) {
			const byline = current.has(id) ? undefined : bylineOf(id);
			if (byline) directory.remember(byline);
		}
		onChange(ids.map((id) => creditedRef.current.get(id) ?? { bylineId: id, roleLabel: null }));
	};

	/** Hands the byline the form creates to the menu's row that opened it. */
	const createdRef = React.useRef((_id: string) => {});
	const create: TokenCreate[] = onQuickCreate
		? [
				{
					id: "byline",
					plan: (name) =>
						listed.some((byline) => isSameByline(byline, name))
							? null
							: { label: t`Create “${name}”`, names: [name] },
					create: (name) =>
						new Promise((resolve) => {
							createdRef.current = resolve;
							setNewName(name);
							setFormOpen(true);
						}),
					inDialog: true,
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
				locked={
					credits.length === 0 && inferred
						? [
								{
									...toOption(inferred),
									note: t`Automatic, from the entry's owner. Choosing a byline replaces it.`,
								},
							]
						: undefined
				}
				options={toRows(listed)}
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
				footer={
					<Button
						variant="ghost"
						size="sm"
						className="h-8 w-full justify-start rounded px-2 text-[13px] font-normal text-kumo-subtle hover:text-kumo-default"
						onClick={onOpenSettings}
					>
						{t`Roles and profiles`}
					</Button>
				}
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
