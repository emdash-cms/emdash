import * as React from "react";

/**
 * Draws a content field in the settings panel. The editor provides it, so the memoized panel
 * re-renders only its fields as values change.
 */
export const EditorFieldRenderContext = React.createContext<
	((field: string) => React.ReactNode) | null
>(null);

/** A settings panel section's fields, drawn by the editor. */
export function LayoutPanelFields({ fields }: { fields: readonly string[] }) {
	const renderField = React.useContext(EditorFieldRenderContext);
	if (!renderField) return null;
	return (
		<div className="grid gap-4">
			{fields.map((field) => (
				<React.Fragment key={field}>{renderField(field)}</React.Fragment>
			))}
		</div>
	);
}
