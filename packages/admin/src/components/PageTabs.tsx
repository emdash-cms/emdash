import { Tabs } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import type { Icon } from "@phosphor-icons/react";
import { isValidElement, type ReactElement } from "react";

import { cn } from "../lib/utils.js";

export interface PageTab<T extends string> {
	value: T;
	label: string;
	/** A Phosphor icon, or an element such as a provider logo sized to 16px. */
	icon?: Icon | ReactElement;
	/** Shown after the label. Leave unset to show no count. */
	count?: number | string;
	/** Reserves the count's width while it loads, so later tabs don't shift. */
	countPending?: boolean;
}

export interface PageTabsProps<T extends string> {
	tabs: readonly PageTab<T>[];
	value: T;
	onValueChange: (value: T) => void;
	className?: string;
}

/**
 * The admin's page-level view switcher: Kumo's segmented tabs with a label, an optional icon and an
 * optional count. Place it in `PageHeader`'s `tabs` slot.
 */
export function PageTabs<T extends string>({
	tabs,
	value,
	onValueChange,
	className,
}: PageTabsProps<T>) {
	const { t } = useLingui();
	return (
		<Tabs
			variant="segmented"
			value={value}
			onValueChange={(next) => {
				const tab = tabs.find((item) => item.value === next);
				if (tab) onValueChange(tab.value);
			}}
			labels={{ scrollStart: t`Scroll to earlier tabs`, scrollEnd: t`Scroll to later tabs` }}
			className={cn("w-full max-w-full sm:w-fit", className)}
			listClassName="w-full"
			tabs={tabs.map((tab) => {
				const selected = tab.value === value;
				return {
					value: tab.value,
					className: "flex-1 justify-center sm:flex-none",
					label: (
						<span className="flex items-center gap-1.5">
							{renderIcon(tab.icon)}
							{tab.label}
							{(tab.count !== undefined || tab.countPending) && (
								<span
									className={cn(
										"inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-kumo-line px-1 pt-px text-xs leading-none font-medium tabular-nums",
										selected ? "text-kumo-default" : "text-kumo-subtle",
									)}
								>
									{tab.count ?? <span className="invisible">0</span>}
								</span>
							)}
						</span>
					),
				};
			})}
		/>
	);
}

function renderIcon(icon: Icon | ReactElement | undefined) {
	if (!icon) return null;
	if (isValidElement(icon)) return icon;
	const TabIcon = icon;
	return <TabIcon className="size-4 shrink-0" aria-hidden="true" />;
}
