import * as React from "react";

import { resolveEditor, type EditorSectionId, type ListLayout } from "../lib/admin-layout.js";

export interface ContentSettingsSectionProps {
	id: EditorSectionId;
	/** The id of the section's heading, which names it. */
	labelledBy?: string;
	children: React.ReactNode;
}

/** Bylines positions its Add button against it. */
export function ContentSettingsSection({ id, labelledBy, children }: ContentSettingsSectionProps) {
	return (
		<section
			className="relative border-t first:border-t-0 bg-kumo-base"
			data-settings-section={id}
			aria-labelledby={labelledBy}
		>
			{children}
		</section>
	);
}

/**
 * Renders the `ContentSettingsSection` children in the user's order, without
 * the ones they hid. Children only decide which sections this entry has; the
 * default order comes from `admin-layout.ts`, not from their JSX order.
 * Sections in `shown` render even when the user hid them.
 */
export function ContentSettingsSections({
	layout,
	shown,
	children,
}: {
	layout: ListLayout;
	shown?: ReadonlySet<string>;
	children: React.ReactNode;
}) {
	const sections = React.Children.toArray(children)
		.filter((child): child is React.ReactElement<ContentSettingsSectionProps> =>
			React.isValidElement<ContentSettingsSectionProps>(child),
		)
		.map((element) => ({ id: element.props.id, element }));

	return (
		<>
			{resolveEditor(sections, layout, shown).map(({ id, element }) =>
				React.cloneElement(element, { key: id }),
			)}
		</>
	);
}
