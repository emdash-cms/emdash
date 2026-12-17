import { Input, Select, Switch } from "@cloudflare/kumo";
import { findDarkVariantErrors, type Element } from "@emdash-cms/blocks";
import { useLingui } from "@lingui/react/macro";
import * as React from "react";

import { BlockKitMediaPickerField } from "./BlockKitMediaPickerField";

interface BlockKitFieldWidgetProps {
	label: string;
	/** The id of a label drawn outside the widget, which then draws none of its own. */
	labelledBy?: string;
	elements: Element[];
	value: unknown;
	onChange: (value: unknown) => void;
}

/**
 * Renders Block Kit elements as a field widget for sandboxed plugins.
 * Decomposes a JSON value into per-element values keyed by action_id,
 * and recomposes on change.
 */
export function BlockKitFieldWidget({
	label,
	labelledBy,
	elements,
	value,
	onChange,
}: BlockKitFieldWidgetProps) {
	const obj = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

	// Use a ref to avoid stale closure -- rapid changes to different elements
	// would otherwise lose updates because each callback spreads from a stale obj.
	const objRef = React.useRef(obj);
	objRef.current = obj;

	const handleElementChange = React.useCallback(
		(actionId: string, elementValue: unknown) => {
			objRef.current = { ...objRef.current, [actionId]: elementValue };
			onChange(objRef.current);
		},
		[onChange],
	);

	const handleElementChangeMany = React.useCallback(
		(patch: Record<string, unknown>) => {
			objRef.current = { ...objRef.current, ...patch };
			onChange(objRef.current);
		},
		[onChange],
	);

	// Filter out elements without action_id -- they can't be mapped to values
	const validElements = elements.filter((el) => el.action_id);
	const invalidDarkIndices = React.useMemo(
		() => new Set(findDarkVariantErrors(validElements).map((issue) => issue.index)),
		[validElements],
	);

	return (
		<div role={labelledBy ? "group" : undefined} aria-labelledby={labelledBy}>
			{!labelledBy && (
				<span className="text-base font-medium leading-5 text-kumo-default">{label}</span>
			)}
			<div className={labelledBy ? "space-y-3" : "mt-2 space-y-3"}>
				{validElements.map((el, index) => {
					const darkActionId =
						el.type === "media_picker" && el.dark_action_id && !invalidDarkIndices.has(index)
							? el.dark_action_id
							: undefined;
					return (
						<BlockKitFieldElement
							key={el.action_id}
							element={el}
							value={obj[el.action_id]}
							darkActionId={darkActionId}
							darkValue={darkActionId ? obj[darkActionId] : undefined}
							onChange={handleElementChange}
							onChangeMany={handleElementChangeMany}
						/>
					);
				})}
			</div>
		</div>
	);
}

function BlockKitFieldElement({
	element,
	value,
	darkActionId,
	darkValue,
	onChange,
	onChangeMany,
}: {
	element: Element;
	value: unknown;
	darkActionId?: string;
	darkValue?: unknown;
	onChange: (actionId: string, value: unknown) => void;
	onChangeMany?: (patch: Record<string, unknown>) => void;
}) {
	const { t } = useLingui();
	switch (element.type) {
		case "text_input":
			return (
				<Input
					label={element.label}
					placeholder={element.placeholder}
					value={typeof value === "string" ? value : ""}
					onChange={(e) => onChange(element.action_id, e.target.value)}
				/>
			);
		case "number_input":
			return (
				<Input
					label={element.label}
					type="number"
					step="any"
					min={element.min}
					max={element.max}
					value={typeof value === "number" ? String(value) : ""}
					onChange={(e) => {
						const n = Number(e.target.value);
						onChange(element.action_id, e.target.value && Number.isFinite(n) ? n : undefined);
					}}
				/>
			);
		case "toggle":
			return (
				<Switch
					label={element.label}
					checked={!!value}
					onCheckedChange={(checked) => onChange(element.action_id, checked)}
				/>
			);
		case "select": {
			const options = Array.isArray(element.options) ? element.options : [];
			return (
				<Select
					label={element.label}
					value={typeof value === "string" ? value : ""}
					onValueChange={(v) => onChange(element.action_id, v ?? "")}
					items={{
						"": t`Select...`,
						...Object.fromEntries(options.map((opt) => [opt.value, opt.label])),
					}}
				/>
			);
		}
		case "media_picker":
			return (
				<BlockKitMediaPickerField
					actionId={element.action_id}
					label={element.label}
					placeholder={element.placeholder}
					mimeTypeFilter={element.mime_type_filter}
					value={value}
					onChange={onChange}
					darkActionId={darkActionId}
					darkValue={darkValue}
					onChangeMany={onChangeMany}
				/>
			);
		default:
			return (
				<div className="text-xs leading-4 text-kumo-subtle">
					{t`Unsupported widget element type: ${(element as { type: string }).type}`}
				</div>
			);
	}
}
