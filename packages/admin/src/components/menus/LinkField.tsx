import { Button, Combobox } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { X } from "@phosphor-icons/react";
import * as React from "react";

import { cn } from "../../lib/utils.js";
import { ContentStatusLabel } from "../ContentStatusBadge.js";
import { RouterLinkButton } from "../RouterLinkButton.js";
import {
	useMenuItemTarget,
	type MenuItemLinkFields,
	type MenuItemSource,
} from "./menu-item-target.js";
import { type MenuLink, targetFields, type LinkTarget } from "./menu-link.js";
import { MenuItemKindIcon, ProblemBadge } from "./MenuItemRow.js";
import {
	useLinkMatch,
	useLinkSuggestions,
	type LinkSuggestion,
	type LinkSuggestionGroup,
} from "./use-link-suggestions.js";

/** Opens the entry or taxonomy an item links to, where a draft can be published or a term edited. */
function SourceLink({ source, name }: { source: MenuItemSource; name: string }) {
	const { t } = useLingui();
	const style = { variant: "ghost", size: "sm", "aria-label": t`Open ${name}` } as const;
	return source.type === "entry" ? (
		<RouterLinkButton
			to="/content/$collection/$id"
			params={{ collection: source.collection, id: source.id }}
			search={{ locale: source.locale }}
			{...style}
		>
			{t`Open`}
		</RouterLinkButton>
	) : (
		<RouterLinkButton to="/taxonomies/$taxonomy" params={{ taxonomy: source.taxonomy }} {...style}>
			{t`Open`}
		</RouterLinkButton>
	);
}

/** What an item links to, with its path and status, and a way to pick something else. */
function TargetSummary({
	fields,
	locale,
	openable,
	disabled,
	onChange,
	changeRef,
}: {
	fields: MenuItemLinkFields;
	locale?: string;
	openable: boolean;
	disabled?: boolean;
	onChange: () => void;
	changeRef: React.Ref<HTMLButtonElement>;
}) {
	const { t } = useLingui();
	const target = useMenuItemTarget(fields, locale);
	const primary = target.title ?? target.destination;
	const secondary = target.title && target.destination !== target.title ? target.destination : "";
	return (
		<div className="@container/menu-items flex min-h-10 items-center gap-2.5 rounded-lg py-1 ps-3 pe-1 ring ring-kumo-line">
			<MenuItemKindIcon target={target} />
			<span className="min-w-0 truncate text-base">{primary || " "}</span>
			{secondary &&
				(target.destinationIsUrl ? (
					<bdi dir="ltr" className="min-w-0 flex-1 truncate text-base text-kumo-subtle">
						{secondary}
					</bdi>
				) : (
					<span className="min-w-0 flex-1 truncate text-base text-kumo-subtle">{secondary}</span>
				))}
			<span className="ms-auto flex shrink-0 items-center gap-1">
				{target.problem && (
					<span className="me-1.5">
						<ProblemBadge problem={target.problem} />
					</span>
				)}
				{openable && target.source && <SourceLink source={target.source} name={primary} />}
				<Button
					ref={changeRef}
					variant="ghost"
					size="sm"
					disabled={disabled}
					aria-label={t`Change link`}
					onClick={onChange}
				>
					{t`Change`}
				</Button>
			</span>
		</div>
	);
}

function SuggestionRow({ suggestion }: { suggestion: LinkSuggestion }) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			<span className="min-w-0 shrink-0 truncate max-w-[60%]">{suggestion.title}</span>
			{suggestion.detail && (
				<bdi dir="ltr" className="min-w-0 flex-1 truncate text-kumo-subtle">
					{suggestion.detail}
				</bdi>
			)}
			{suggestion.status && (
				<span className="ms-auto shrink-0 text-kumo-subtle">
					<ContentStatusLabel state={suggestion.status} />
				</span>
			)}
		</span>
	);
}

/** Input padding that keeps typed text clear of the buttons drawn over its end. */
function inputEndPadding(chevron: boolean, keep: boolean) {
	if (chevron && keep) return "[&_input]:pe-16";
	if (chevron) return undefined;
	return keep ? "[&_input]:pe-10" : "[&_input]:pe-3";
}

/**
 * A menu item's link. Typing searches the site's entries, terms and listing
 * pages; picking one links the item to it, so the link follows the entry's
 * slug and URL pattern. Anything else typed is kept as a URL, and a URL that
 * already goes to something on the site offers to link to it directly.
 *
 * Change on a linked item searches without letting go of the link: the item
 * keeps it until something else is picked or typed, and the X button or
 * Escape goes back to it.
 */
export function LinkField({
	label,
	link,
	onChange,
	locale,
	description,
	error,
	required,
	disabled,
	autoFocus,
	openable = true,
	browsable = false,
}: {
	label: string;
	link: MenuLink;
	onChange: (link: MenuLink) => void;
	locale?: string;
	description?: string;
	error?: string;
	required?: boolean;
	disabled?: boolean;
	autoFocus?: boolean;
	/** Whether the summary offers to open the entry or taxonomy it links to. */
	openable?: boolean;
	/**
	 * Whether the field shows a chevron and, when opened before anything is
	 * typed, lists recent entries and the listing pages. Leave it off where
	 * another control already lists the site's content.
	 */
	browsable?: boolean;
}) {
	const { t } = useLingui();
	const labelId = React.useId();
	const inputRef = React.useRef<HTMLInputElement>(null);
	const changeRef = React.useRef<HTMLButtonElement>(null);
	const focusNext = React.useRef<"input" | "change" | null>(null);
	const [open, setOpen] = React.useState(false);
	const [searching, setSearching] = React.useState(false);
	const [replacing, setReplacing] = React.useState<LinkTarget | null>(null);
	const url = link.kind === "url" ? link.url : "";
	const groups = useLinkSuggestions(url, locale, searching, browsable);
	const match = useLinkMatch(url, locale);
	const showsSummary = link.kind === "target" && replacing === null;
	const popupOpen = open && groups.length > 0;

	React.useEffect(() => {
		const element = focusNext.current === "change" ? changeRef.current : inputRef.current;
		if (!focusNext.current || !element) return;
		focusNext.current = null;
		element.focus();
	}, [showsSummary]);

	const pick = (target: LinkTarget) => {
		focusNext.current = "change";
		setOpen(false);
		setReplacing(null);
		onChange({ kind: "target", target });
	};

	const keepCurrent = () => {
		if (!replacing) return;
		focusNext.current = "change";
		setOpen(false);
		setReplacing(null);
		onChange({ kind: "target", target: replacing });
	};

	const matchName = match?.title;

	if (showsSummary) {
		return (
			<div className="grid gap-1.5" role="group" aria-labelledby={labelId}>
				<span id={labelId} className="text-base font-medium">
					{label}
				</span>
				<TargetSummary
					fields={targetFields(link.target)}
					locale={locale}
					openable={openable}
					disabled={disabled}
					changeRef={changeRef}
					onChange={() => {
						focusNext.current = "input";
						setReplacing(link.target);
						if (browsable) {
							setSearching(true);
							setOpen(true);
						}
					}}
				/>
			</div>
		);
	}

	return (
		<div className="grid gap-2">
			<Combobox<LinkSuggestion>
				label={label}
				description={description}
				error={error}
				required={required}
				disabled={disabled}
				items={groups}
				filter={null}
				value={null}
				inputValue={url}
				onInputValueChange={(value, details) => {
					// Base UI also rewrites the input on blur, Escape and picks; only typing changes the URL.
					if (details.reason !== "input-change") return;
					setSearching(true);
					onChange(
						replacing && value.trim() === ""
							? { kind: "target", target: replacing }
							: { kind: "url", url: value },
					);
				}}
				onValueChange={(suggestion) => {
					if (suggestion && !Array.isArray(suggestion)) pick(suggestion.target);
				}}
				itemToStringLabel={(suggestion) => suggestion.title}
				isItemEqualToValue={(item, value) => item.key === value.key}
				open={popupOpen}
				onOpenChange={(next) => {
					setOpen(next);
					if (next) setSearching(true);
				}}
			>
				{/* The field holds a URL, so its buttons sit on the right in every language. */}
				<div
					dir="ltr"
					className={cn(
						"relative",
						!browsable && "[&_[data-kumo-part=trigger]]:hidden",
						inputEndPadding(browsable, replacing !== null),
					)}
				>
					<Combobox.TriggerInput
						ref={inputRef}
						name="url"
						autoFocus={autoFocus}
						placeholder={t`Search your site, or enter a URL`}
						aria-invalid={error ? true : undefined}
						showOptionsLabel={t`Show pages`}
						onKeyDown={(event) => {
							if (event.key !== "Escape" || !replacing || popupOpen) return;
							event.preventDefault();
							event.stopPropagation();
							keepCurrent();
						}}
					/>
					{replacing && (
						<Button
							variant="ghost"
							shape="square"
							size="sm"
							className={cn("absolute top-1/2 -translate-y-1/2", browsable ? "end-8" : "end-1.5")}
							icon={<X aria-hidden="true" />}
							aria-label={t`Keep current link`}
							disabled={disabled}
							onClick={keepCurrent}
						/>
					)}
				</div>
				<Combobox.Content>
					<Combobox.List>
						{(group: LinkSuggestionGroup) => (
							<Combobox.Group key={group.label} items={group.items}>
								<Combobox.GroupLabel>{group.label}</Combobox.GroupLabel>
								<Combobox.Collection>
									{(suggestion: LinkSuggestion) => (
										<Combobox.Item key={suggestion.key} value={suggestion}>
											<SuggestionRow suggestion={suggestion} />
										</Combobox.Item>
									)}
								</Combobox.Collection>
							</Combobox.Group>
						)}
					</Combobox.List>
				</Combobox.Content>
			</Combobox>
			{match && (
				<div
					className={cn(
						"flex items-center gap-3 rounded-lg bg-kumo-tint px-3 py-2 text-base",
						"max-sm:flex-col max-sm:items-start",
					)}
				>
					<span className="min-w-0 flex-1 text-pretty">
						{t`This URL goes to ${matchName}. Link to it instead, and the menu keeps working when its URL changes.`}
					</span>
					<Button
						variant="secondary"
						size="sm"
						className="shrink-0"
						disabled={disabled}
						onClick={() => pick(match.target)}
					>
						{t`Link to it`}
					</Button>
				</div>
			)}
		</div>
	);
}
