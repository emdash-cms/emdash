import { plural } from "@lingui/core/macro";
import type { Editor } from "@tiptap/react";
import * as React from "react";

import {
	headerGap,
	type HeaderBlock,
	type HeaderGap,
	type HeaderMetaPart,
	headerRuleIndex,
} from "../../lib/editor-layout.js";
import { useEntryTaxonomies } from "../../lib/entry-terms.js";
import { cn } from "../../lib/utils.js";
import { focusDocumentStart } from "../editor/BlockCommands.js";
import { useEditorMetrics } from "../PortableTextEditor.js";
import {
	PROPERTY_CONTROL_CELL,
	PROPERTY_LABEL,
	PROPERTY_LABEL_CELL,
	PROPERTY_LIST,
	PROPERTY_ROW,
} from "./FieldFrame.js";
import { moveThroughHeader } from "./header-keyboard.js";
import { HeaderBylines, type HeaderBylinesProps } from "./HeaderBylines.js";
import { HeaderDate, type HeaderDateProps } from "./HeaderDate.js";
import { HeaderTerms } from "./HeaderTerms.js";

export type HeaderFieldRole = "title" | "lead" | "image" | "property";

export interface EditorLayoutHeaderProps {
	blocks: readonly HeaderBlock[];
	renderField: (field: string, role: HeaderFieldRole) => React.ReactNode;
	/** The content's direction, which the header reads in whatever the admin's is. */
	dir: "ltr" | "rtl";
	bylines: HeaderBylinesProps;
	date: HeaderDateProps;
	bodyEditor: Editor | null;
}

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
 * The header: the title and what the template's page shows above the body, in that order, edited
 * where it shows. Reading time shows once there is something to read.
 */
export function EditorLayoutHeader({
	blocks,
	renderField,
	dir,
	bylines,
	date,
	bodyEditor,
}: EditorLayoutHeaderProps) {
	const headerRef = React.useRef<HTMLDivElement>(null);
	const empty = useEmptyBlocks(headerRef, blocks);
	const drawn = blocks.filter((block, index) => !empty.has(blockKey(block, index)));
	const ruleIndex = headerRuleIndex(drawn.map((block) => block.kind));
	// Undo and the roles people had belong to one entry, so its controls start over with another.
	const { entryKey } = date;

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
								<TermsRow
									key={`terms:${row.taxonomy}`}
									taxonomy={row.taxonomy}
									entryKey={entryKey}
								/>
							),
						)}
					</div>
				);
			case "terms":
				return <HeaderTerms key={entryKey} taxonomy={block.taxonomy} variant="line" />;
			case "meta":
				return (
					<MetaLine parts={block.parts} bylines={bylines} date={date} bodyEditor={bodyEditor} />
				);
		}
	};

	return (
		<div
			ref={headerRef}
			dir={dir}
			data-emdash-editor-header=""
			className="@container/header grid grid-cols-[minmax(0,1fr)]"
			onKeyDown={(event) =>
				moveThroughHeader(event, () => {
					if (!bodyEditor) return false;
					focusDocumentStart(bodyEditor);
					return true;
				})
			}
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
							className={cn("empty:hidden", above && GAP[headerGap(above.kind, block.kind)])}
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

/** A taxonomy among property rows: its label, then its terms. The row holds its place while they load. */
function TermsRow({ taxonomy, entryKey }: { taxonomy: string; entryKey: string }) {
	const { taxonomies, taxonomiesLoaded } = useEntryTaxonomies();
	const label = taxonomies.find(({ name }) => name === taxonomy)?.label;
	const labelId = React.useId();
	if (label === undefined && taxonomiesLoaded) return null;
	return (
		<div className={PROPERTY_ROW}>
			<div className={cn(PROPERTY_LABEL_CELL, "min-h-5")}>
				<span id={labelId} dir="auto" title={label} className={PROPERTY_LABEL}>
					{label}
				</span>
			</div>
			<div
				className={cn(
					PROPERTY_CONTROL_CELL,
					"flex min-h-8 items-center self-start px-2 py-1 @md/header:pointer-coarse:py-0",
				)}
			>
				<HeaderTerms key={entryKey} taxonomy={taxonomy} variant="row" labelledBy={labelId} />
			</div>
		</div>
	);
}

/**
 * Consecutive bylines, date and reading time on one line. Reading time turns up with the first word
 * typed, so on its own it never starts the line, which would push the page down. A line made only
 * of reading time keeps its height instead.
 */
function MetaLine({
	parts,
	bylines,
	date,
	bodyEditor,
}: {
	parts: readonly HeaderMetaPart[];
	bylines: HeaderBylinesProps;
	date: HeaderDateProps;
	bodyEditor: Editor | null;
}) {
	const minutes = useEditorMetrics(parts.includes("readingTime") ? bodyEditor : null).readingTime;
	const items: { key: string; node: React.ReactNode }[] = [];
	for (const part of parts) {
		if (part === "bylines") {
			if (bylines.canEdit || bylines.credits.length > 0 || bylines.inferred) {
				items.push({ key: part, node: <HeaderBylines key={date.entryKey} {...bylines} /> });
			}
		} else if (part === "publishedAt") {
			items.push({ key: part, node: <HeaderDate {...date} /> });
		} else if (minutes > 0) {
			items.push({
				key: part,
				node: (
					<bdi className="tabular-nums">
						{plural(minutes, { one: "# min read", other: "# min read" })}
					</bdi>
				),
			});
		}
	}
	const started = items.some(({ key }) => key !== "readingTime");
	if (!started && parts.some((part) => part !== "readingTime")) return null;
	return (
		// Each separator hangs in the gap before its part, so when a part wraps to a new line the
		// clipped start edge hides its separator instead of leaving one at the end of the line above.
		// The padding leaves room for the wash and focus ring around a part at either edge.
		<div className="-mx-1.5 flex min-h-7 flex-wrap items-center gap-x-5 overflow-x-clip px-1.5 text-base leading-5 text-kumo-subtle">
			{items.map((item, index) => (
				<span key={item.key} className="relative flex min-w-0 items-center">
					{index > 0 && (
						<span aria-hidden="true" className="absolute -start-5 w-5 text-center">
							·
						</span>
					)}
					{item.node}
				</span>
			))}
		</div>
	);
}
