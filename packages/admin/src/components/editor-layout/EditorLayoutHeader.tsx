import { Button } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import * as React from "react";

import type { HeaderBlock, HeaderMetaPart } from "../../lib/editor-layout.js";
import { useApplicableTaxonomies, useEntryTerms } from "../../lib/taxonomy-queries.js";
import { cn } from "../../lib/utils.js";
import { calculateReadingTime } from "../PortableTextEditor.js";
import { PROPERTY_LABEL, PROPERTY_ROW } from "./FieldFrame.js";

export type HeaderFieldRole = "title" | "lead" | "image" | "property";

export interface HeaderByline {
	id: string;
	name: string;
}

export interface EditorLayoutHeaderProps {
	blocks: readonly HeaderBlock[];
	renderField: (field: string, role: HeaderFieldRole) => React.ReactNode;
	collection: string;
	entryId?: string;
	entryLocale?: string;
	defaultLocale?: string;
	bylines: readonly HeaderByline[];
	/** Whether the person has the Bylines section to edit them in. */
	bylinesLinked: boolean;
	/** The publication date, or the scheduled one. */
	date: { value: string; scheduled: boolean } | null;
	bodyEditor: Editor | null;
	/** Shows a settings panel section or control by its settings alias. */
	onReveal: (target: string) => void;
}

const CHIP = "h-6 w-auto max-w-full px-2 text-[13px] font-normal";

/**
 * The header: the title and what the template's page shows above the body, in that order. A
 * field always shows because the header is its only place; a part shows only when it has a
 * value, except a terms row among property rows.
 */
export function EditorLayoutHeader({
	blocks,
	renderField,
	collection,
	entryId,
	entryLocale,
	defaultLocale,
	bylines,
	bylinesLinked,
	date,
	bodyEditor,
	onReveal,
}: EditorLayoutHeaderProps) {
	const terms = { collection, entryId, entryLocale, defaultLocale, onReveal };
	return (
		<div
			data-emdash-editor-header=""
			className="@container/header grid grid-cols-[minmax(0,1fr)] gap-4"
		>
			{blocks.map((block, index) => {
				switch (block.kind) {
					case "title":
					case "lead":
					case "image":
						return (
							<React.Fragment key={block.field}>
								{renderField(block.field, block.kind)}
							</React.Fragment>
						);
					case "properties":
						return (
							<div key={`properties:${index}`} className="grid gap-0.5">
								{block.rows.map((row) => {
									if (row.kind === "field") {
										return (
											<React.Fragment key={row.field}>
												{renderField(row.field, "property")}
											</React.Fragment>
										);
									}
									return (
										<TermsRow key={`terms:${row.taxonomy}`} taxonomy={row.taxonomy} {...terms} />
									);
								})}
							</div>
						);
					case "terms":
						return (
							<TermsLine
								key={`terms:${block.taxonomy ?? ""}:${index}`}
								taxonomy={block.taxonomy}
								{...terms}
							/>
						);
					case "meta":
						return (
							<MetaLine
								key={`meta:${index}`}
								parts={block.parts}
								bylines={bylines}
								bylinesLinked={bylinesLinked}
								date={date}
								bodyEditor={bodyEditor}
								onReveal={onReveal}
							/>
						);
				}
			})}
		</div>
	);
}

interface TermsSource {
	collection: string;
	entryId?: string;
	entryLocale?: string;
	defaultLocale?: string;
	onReveal: (target: string) => void;
}

function TermChips({
	terms,
	onReveal,
}: {
	terms: readonly { id: string; label: string }[];
	onReveal: (target: string) => void;
}) {
	return (
		<>
			{terms.map((term) => (
				<Button
					key={term.id}
					type="button"
					variant="secondary"
					size="xs"
					className={CHIP}
					onClick={() => onReveal("taxonomies")}
				>
					<span dir="auto" title={term.label} className="min-w-0 truncate">
						{term.label}
					</span>
				</Button>
			))}
		</>
	);
}

/**
 * A terms part among property rows: always shown. With no terms it says Empty, linking to the
 * Taxonomies section once the entry exists to add them to.
 */
function TermsRow({
	taxonomy,
	collection,
	entryId,
	entryLocale,
	defaultLocale,
	onReveal,
}: TermsSource & { taxonomy: string }) {
	const { t } = useLingui();
	const label = useApplicableTaxonomies(collection, entryLocale, defaultLocale).find(
		(candidate) => candidate.name === taxonomy,
	)?.label;
	const entryTerms = useEntryTerms(collection, entryId, taxonomy, entryLocale);
	const labelId = React.useId();
	if (label === undefined) return null;
	return (
		<div className={PROPERTY_ROW} role="group" aria-labelledby={labelId}>
			<div className="flex min-h-8 min-w-0 items-start">
				<span id={labelId} dir="auto" title={label} className={PROPERTY_LABEL}>
					{label}
				</span>
			</div>
			<div className="flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 px-2 py-1">
				{entryTerms.length > 0 ? (
					<TermChips terms={entryTerms} onReveal={onReveal} />
				) : entryId === undefined ? (
					<span className="text-kumo-placeholder">{t`Empty`}</span>
				) : (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="-my-1 -ms-2 h-8 px-2 font-normal text-kumo-placeholder"
						onClick={() => onReveal("taxonomies")}
					>
						{t`Empty`}
					</Button>
				)}
			</div>
		</div>
	);
}

/** One line of chips for the entry's terms in `taxonomy`, or in every taxonomy when null, shown only when it has any. */
function TermsLine({ taxonomy, ...source }: TermsSource & { taxonomy: string | null }) {
	const taxonomies = useApplicableTaxonomies(
		source.collection,
		source.entryLocale,
		source.defaultLocale,
	)
		.map((candidate) => candidate.name)
		.filter((name) => taxonomy === null || name === taxonomy);
	const [counts, setCounts] = React.useState<Record<string, number>>({});
	const report = React.useCallback((name: string, count: number) => {
		setCounts((current) => (current[name] === count ? current : { ...current, [name]: count }));
	}, []);
	const shown = taxonomies.some((name) => (counts[name] ?? 0) > 0);
	return (
		<div className={cn("flex flex-wrap items-center gap-1.5", !shown && "hidden")}>
			{taxonomies.map((name) => (
				<TaxonomyChips key={name} taxonomy={name} onCount={report} {...source} />
			))}
		</div>
	);
}

function TaxonomyChips({
	taxonomy,
	collection,
	entryId,
	entryLocale,
	onReveal,
	onCount,
}: TermsSource & { taxonomy: string; onCount: (taxonomy: string, count: number) => void }) {
	const entryTerms = useEntryTerms(collection, entryId, taxonomy, entryLocale);
	React.useEffect(
		() => onCount(taxonomy, entryTerms.length),
		[entryTerms.length, onCount, taxonomy],
	);
	return <TermChips terms={entryTerms} onReveal={onReveal} />;
}

function useReadingTime(editor: Editor | null): number {
	const text = useEditorState({
		editor,
		selector: (context) => context.editor?.getText() ?? "",
	});
	return calculateReadingTime(text ?? "");
}

/** Consecutive bylines, date and reading time on one line, each shown only when it has a value. */
function MetaLine({
	parts,
	bylines,
	bylinesLinked,
	date,
	bodyEditor,
	onReveal,
}: {
	parts: readonly HeaderMetaPart[];
	bylines: readonly HeaderByline[];
	bylinesLinked: boolean;
	date: { value: string; scheduled: boolean } | null;
	bodyEditor: Editor | null;
	onReveal: (target: string) => void;
}) {
	const { t, i18n } = useLingui();
	const minutes = useReadingTime(parts.includes("readingTime") ? bodyEditor : null);
	const items: { key: string; node: React.ReactNode }[] = [];
	for (const part of parts) {
		if (part === "bylines" && bylines.length > 0) {
			let next = 0;
			const names = new Intl.ListFormat(i18n.locale, { type: "conjunction" })
				.formatToParts(bylines.map((byline) => byline.name))
				.map((piece, index) => {
					if (piece.type === "literal") {
						return (
							<span key={`literal-${index}`} className="-mx-1 whitespace-pre">
								{piece.value}
							</span>
						);
					}
					const byline = bylines[next++];
					if (!byline) return null;
					return bylinesLinked ? (
						<Button
							key={byline.id}
							type="button"
							variant="ghost"
							size="xs"
							className="h-auto min-h-7 w-auto max-w-full whitespace-normal px-1 text-start text-sm font-normal text-kumo-default"
							onClick={() => onReveal("bylines")}
						>
							<span dir="auto" className="min-w-0 [overflow-wrap:anywhere]">
								{byline.name}
							</span>
						</Button>
					) : (
						<span key={byline.id} dir="auto" className="px-1 text-kumo-default">
							{byline.name}
						</span>
					);
				});
			items.push({
				key: part,
				node: <span className="flex flex-wrap items-center">{names}</span>,
			});
		} else if (part === "publishedAt" && date) {
			const formatted = i18n.date(date.value, { dateStyle: "medium" });
			items.push({
				key: part,
				node: (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="h-7 px-1 text-sm font-normal text-kumo-subtle"
						onClick={() => onReveal("publishedAt")}
					>
						{date.scheduled ? t`Scheduled for ${formatted}` : formatted}
					</Button>
				),
			});
		} else if (part === "readingTime" && minutes > 0) {
			items.push({
				key: part,
				node: (
					<span className="px-1 tabular-nums">
						{plural(minutes, { one: "# min read", other: "# min read" })}
					</span>
				),
			});
		}
	}
	if (items.length === 0) return null;
	return (
		// Each separator hangs in the gap before its part, so when a part wraps to a new line the
		// clipped start edge hides its separator instead of leaving one at the end of the line above.
		<div className="-ms-1 flex min-h-7 flex-wrap items-center gap-x-3 overflow-x-clip text-sm text-kumo-subtle [overflow-clip-margin:2px]">
			{items.map((item, index) => (
				<span key={item.key} className="relative flex min-w-0 items-center">
					{index > 0 && (
						<span aria-hidden="true" className="absolute -start-3 w-3 text-center">
							·
						</span>
					)}
					{item.node}
				</span>
			))}
		</div>
	);
}
