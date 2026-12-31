import { InputGroup } from "@cloudflare/kumo";
import { MagnifyingGlass } from "@phosphor-icons/react";
import type * as React from "react";

import { cn } from "../lib/utils.js";

interface TableToolbarProps {
	children: React.ReactNode;
	trailing?: React.ReactNode;
	className?: string;
}

/**
 * The search and filters above a list, in a tray that shares its edges with the DataTable below.
 * The search fills the first row, and the filters and `trailing` wrap below it when they don't fit.
 * On a phone, the filters also stretch to fill the rows they wrap onto.
 */
export function TableToolbar({ children, trailing, className }: TableToolbarProps) {
	return (
		<div
			className={cn(
				"flex flex-wrap items-center gap-2 rounded-xl bg-kumo-elevated p-2 ring ring-kumo-line max-sm:[&>:not([data-toolbar-trailing])]:grow max-sm:[&>*>[role=combobox]]:w-full",
				className,
			)}
		>
			{children}
			{trailing && (
				<div data-toolbar-trailing className="ms-auto flex shrink-0 items-center gap-2">
					{trailing}
				</div>
			)}
		</div>
	);
}

/**
 * For a filter in the tray that opens a popover rather than a `Select`: gives its secondary
 * `Button` the fill of the `Select` triggers beside it.
 */
export const tableToolbarFilterButtonClass =
	"bg-kumo-control font-normal disabled:bg-kumo-control/50 data-[state=open]:bg-kumo-control";

interface TableToolbarSearchProps {
	value: string;
	onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
	placeholder: string;
	"aria-label": string;
	size?: React.ComponentProps<typeof InputGroup>["size"];
	maxLength?: number;
	className?: string;
	inputRef?: React.Ref<HTMLInputElement>;
}

export function TableToolbarSearch({
	value,
	onChange,
	placeholder,
	"aria-label": ariaLabel,
	size = "base",
	maxLength,
	className,
	inputRef,
}: TableToolbarSearchProps) {
	return (
		<InputGroup size={size} className={cn("min-w-0 grow basis-full sm:basis-64", className)}>
			<InputGroup.Addon>
				<MagnifyingGlass className="h-4 w-4" aria-hidden="true" />
			</InputGroup.Addon>
			<InputGroup.Input
				ref={inputRef}
				type="search"
				placeholder={placeholder}
				aria-label={ariaLabel}
				value={value}
				onChange={onChange}
				maxLength={maxLength}
			/>
		</InputGroup>
	);
}
