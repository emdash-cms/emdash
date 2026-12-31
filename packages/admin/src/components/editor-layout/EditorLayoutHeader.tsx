import { Button } from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Editor } from "@tiptap/react";
import * as React from "react";

import {
	headerGap,
	type HeaderBlock,
	type HeaderGap,
	type HeaderMetaPart,
	headerRuleIndex,
} from "../../lib/editor-layout.js";
import { useApplicableTaxonomies, useEntryTerms } from "../../lib/taxonomy-queries.js";
import { cn, formatDate } from "../../lib/utils.js";
import { useEditorMetrics } from "../PortableTextEditor.js";
import {
	PROPERTY_CONTROL_CELL,
	PROPERTY_LABEL,
	PROPERTY_LABEL_CELL,
	PROPERTY_LIST,
	PROPERTY_ROW,
} from "./FieldFrame.js";

export type HeaderFieldRole = "title" | "lead" | "image" | "property";

export interface HeaderByline {
	id: string;
	name: string;
}

export interface EditorLayoutHeaderProps {
	blocks: readonly HeaderBlock[];
	renderField: (field: string, role: HeaderFieldRole) => React.ReactNode;
	/** The content's direction, which the header reads in whatever the admin's is. */
	dir: "ltr" | "rtl";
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

const GAP: Record<HeaderGap, string> = { 8: "mt-2", 12: "mt-3", 16: "mt-4", 24: "mt-6" };

function blockKey(block: HeaderBlock, index: number): string {
	switch (block.kind) {
		case "title":
		case "lead":
		case "image":
			return `${block.kind}:${block.field}`;
		case "terms":
			return `terms:${block.taxonomy ?? ""}:${index}`;
		default:
			return `${block.kind}:${index}`;
	}
}

const NONE_EMPTY: ReadonlySet<string> = new Set();

/**
 * The keys of the blocks that draw nothing, such as a terms line without terms. Only a block's
 * own component knows, so this reads what it rendered.
 */
function useEmptyBlocks(
	headerRef: React.RefObject<HTMLDivElement | null>,
	blocks: readonly HeaderBlock[],
): ReadonlySet<string> {
	const [empty, setEmpty] = React.useState(NONE_EMPTY);
	React.useLayoutEffect(() => {
		const elements = [
			...(headerRef.current?.querySelectorAll<HTMLElement>(":scope > [data-header-block]") ?? []),
		];
		const read = () => {
			const next = elements.flatMap((element) =>
				element.hasChildNodes() ? [] : [element.dataset.headerBlock ?? ""],
			);
			setEmpty((current) =>
				current.size === next.length && next.every((key) => current.has(key))
					? current
					: new Set(next),
			);
		};
		read();
		const observer = new MutationObserver(read);
		for (const element of elements) observer.observe(element, { childList: true });
		return () => observer.disconnect();
	}, [headerRef, blocks]);
	return empty;
}

/**
 * The header: the title and what the template's page shows above the body, in that order. A
 * field always shows because the header is its only place; a part shows only when it has a
 * value, except a terms row among property rows.
 */
export function EditorLayoutHeader({
	blocks,
	renderField,
	dir,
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
	const headerRef = React.useRef<HTMLDivElement>(null);
	const empty = useEmptyBlocks(headerRef, blocks);
	const drawn = blocks.filter((block, index) => !empty.has(blockKey(block, index)));
	const ruleIndex = headerRuleIndex(drawn.map((block) => block.kind));

	const renderBlock = (block: HeaderBlock) => {
		switch (block.kind) {
			case "title":
			case "lead":
			case "image":
				return renderField(block.field, block.kind);
			case "properties":
				return (
					<div className={PROPERTY_LIST}>
						{block.rows.map((row) =>
							row.kind === "field" ? (
								<React.Fragment key={row.field}>
									{renderField(row.field, "property")}
								</React.Fragment>
							) : (
								<TermsRow key={`terms:${row.taxonomy}`} taxonomy={row.taxonomy} {...terms} />
							),
						)}
					</div>
				);
			case "terms":
				return <TermsLine taxonomy={block.taxonomy} {...terms} />;
			case "meta":
				return (
					<MetaLine
						parts={block.parts}
						bylines={bylines}
						bylinesLinked={bylinesLinked}
						date={date}
						bodyEditor={bodyEditor}
						onReveal={onReveal}
					/>
				);
		}
	};

	return (
		<div
			ref={headerRef}
			dir={dir}
			data-emdash-editor-header=""
			className="@container/header grid grid-cols-[minmax(0,1fr)]"
		>
			{blocks.map((block, index) => {
				const key = blockKey(block, index);
				const place = drawn.indexOf(block);
				const above = drawn[place - 1];
				return (
					<React.Fragment key={key}>
						{place > 0 && place === ruleIndex && <HeaderRule />}
						<div
							data-header-block={key}
							className={cn(
								"empty:hidden",
								block.kind === "terms" && "flex flex-wrap items-center gap-1.5",
								above && GAP[headerGap(above.kind, block.kind)],
							)}
						>
							{renderBlock(block)}
						</div>
					</React.Fragment>
				);
			})}
			{ruleIndex === drawn.length && <HeaderRule />}
		</div>
	);
}

/** Closes the header's text, above the image that ends it or the page. */
function HeaderRule() {
	return <hr className="mt-6 border-kumo-line" />;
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
			<div className={PROPERTY_LABEL_CELL}>
				<span id={labelId} dir="auto" title={label} className={PROPERTY_LABEL}>
					{label}
				</span>
			</div>
			<div
				className={cn(
					PROPERTY_CONTROL_CELL,
					"flex min-h-8 flex-wrap items-center gap-1.5 self-start px-2 py-1",
				)}
			>
				{entryId === undefined ? (
					<span className="text-kumo-placeholder">{t`Empty`}</span>
				) : !entryTerms ? null : entryTerms.length > 0 ? (
					<TermChips terms={entryTerms} onReveal={onReveal} />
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

/** The chips of the entry's terms in `taxonomy`, or in every taxonomy when null. */
function TermsLine({ taxonomy, ...source }: TermsSource & { taxonomy: string | null }) {
	return useApplicableTaxonomies(source.collection, source.entryLocale, source.defaultLocale)
		.filter(({ name }) => taxonomy === null || name === taxonomy)
		.map(({ name }) => <TaxonomyChips key={name} taxonomy={name} {...source} />);
}

function TaxonomyChips({
	taxonomy,
	collection,
	entryId,
	entryLocale,
	onReveal,
}: TermsSource & { taxonomy: string }) {
	const entryTerms = useEntryTerms(collection, entryId, taxonomy, entryLocale);
	return <TermChips terms={entryTerms ?? []} onReveal={onReveal} />;
}

/**
 * Consecutive bylines, date and reading time on one line, each shown only when it has a value.
 * Reading time turns up with the first word typed, so on its own it never starts the line, which
 * would push the page down. A line made only of reading time keeps its height instead.
 */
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
	const minutes = useEditorMetrics(parts.includes("readingTime") ? bodyEditor : null).readingTime;
	const formatted = formatDate(date?.value, i18n.locale, { dateStyle: "medium" });
	const starts = parts.some(
		(part) => (part === "bylines" && bylines.length > 0) || (part === "publishedAt" && formatted),
	);
	if (!starts && parts.some((part) => part !== "readingTime")) return null;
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
							className="h-auto min-h-7 w-auto max-w-full whitespace-normal px-1 text-start text-base leading-5 font-normal text-kumo-default"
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
		} else if (part === "publishedAt" && formatted) {
			items.push({
				key: part,
				node: (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="h-7 px-1 text-base leading-5 font-normal text-kumo-subtle"
						onClick={() => onReveal("publishedAt")}
					>
						<bdi>{date?.scheduled ? t`Scheduled for ${formatted}` : formatted}</bdi>
					</Button>
				),
			});
		} else if (part === "readingTime" && minutes > 0) {
			items.push({
				key: part,
				node: (
					<bdi className="px-1 tabular-nums">
						{plural(minutes, { one: "# min read", other: "# min read" })}
					</bdi>
				),
			});
		}
	}
	return (
		// Each separator hangs in the gap before its part, so when a part wraps to a new line the
		// clipped start edge hides its separator instead of leaving one at the end of the line above.
		// The padding leaves room for a focus ring at either edge.
		<div className="-ms-1.5 -me-0.5 flex min-h-7 flex-wrap items-center gap-x-3 overflow-x-clip px-0.5 text-base leading-5 text-kumo-subtle">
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
