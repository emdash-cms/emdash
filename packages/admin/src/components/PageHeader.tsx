import type * as React from "react";

import { cn } from "../lib/utils.js";

interface PageHeaderProps {
	title: string;
	/** Sits beside the title, such as a locale switcher. */
	titleAddon?: React.ReactNode;
	description?: string;
	actions?: React.ReactNode;
	/** A `PageTabs` element, on its own row under the title. */
	tabs?: React.ReactNode;
	className?: string;
}

export function PageHeader({
	title,
	titleAddon,
	description,
	actions,
	tabs,
	className,
}: PageHeaderProps) {
	return (
		<header className={cn("grid min-w-0 gap-4", className)}>
			<div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1">
				<div className="flex min-h-9 min-w-0 items-center gap-4">
					<h1 className="min-w-0 text-2xl font-semibold leading-tight">{title}</h1>
					{titleAddon}
				</div>
				{actions && <div className="flex shrink-0 justify-end gap-2">{actions}</div>}
				{description && (
					<p className="col-span-2 text-sm leading-5 text-pretty text-kumo-subtle">{description}</p>
				)}
			</div>
			{tabs && <div className="min-w-0">{tabs}</div>}
		</header>
	);
}
