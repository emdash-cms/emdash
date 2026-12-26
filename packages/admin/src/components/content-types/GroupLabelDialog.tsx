import { Input, LayerDialog } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import * as React from "react";

import { focusesFieldOnOpen, guardUnsavedInput, revealErrors } from "../../lib/dialog-form.js";

const MAX_LABEL_LENGTH = 100;

export interface GroupLabelRequest {
	readonly mode: "create" | "rename";
	readonly label: string;
}

export interface GroupLabelDialogProps {
	/** What the dialog asks for, or null while it's closed. */
	request: GroupLabelRequest | null;
	onClose: () => void;
	/**
	 * Runs once the dialog has finished closing. The page takes input while the dialog fades out, so
	 * `focusIsFree` is false when something outside the dialog, such as an open menu, has focus.
	 */
	onClosed?: (focusIsFree: boolean) => void;
	onSubmit: (label: string) => void;
}

function codePointLength(text: string): number {
	let length = 0;
	for (const _character of text) length++;
	return length;
}

/** Asks for a new group's label, or a new label for a group. */
export function GroupLabelDialog({ request, onClose, onClosed, onSubmit }: GroupLabelDialogProps) {
	const { t } = useLingui();
	// The last request, which the dialog keeps showing while it closes.
	const [shown, setShown] = React.useState(request);
	const [label, setLabel] = React.useState(request?.label ?? "");
	const [submitted, setSubmitted] = React.useState(false);
	if (request && request !== shown) {
		setShown(request);
		setLabel(request.label);
		setSubmitted(false);
	}
	const formRef = React.useRef<HTMLFormElement>(null);
	const formId = React.useId();
	const isRename = shown?.mode === "rename";

	const trimmed = label.trim();
	const length = codePointLength(trimmed);
	const problem =
		length === 0
			? t`Enter a label.`
			: length > MAX_LABEL_LENGTH
				? t`Use 100 characters or fewer.`
				: undefined;
	const labelError = submitted ? problem : undefined;

	const submit = (event: React.FormEvent) => {
		event.preventDefault();
		if (problem) {
			revealErrors(formRef.current, () => setSubmitted(true));
			return;
		}
		onSubmit(trimmed);
		onClose();
	};

	return (
		<LayerDialog.Root
			open={request !== null}
			onOpenChangeComplete={(open: boolean) => {
				if (open) return;
				const focused = document.activeElement;
				const dialog = formRef.current?.closest('[role="dialog"]');
				onClosed?.(!focused || focused === document.body || !!dialog?.contains(focused));
			}}
			{...guardUnsavedInput(label !== (shown?.label ?? ""), (nextOpen) => {
				if (!nextOpen) onClose();
			})}
		>
			<LayerDialog.Content size="sm">
				<LayerDialog.Title>{isRename ? t`Rename group` : t`New group`}</LayerDialog.Title>
				<LayerDialog.Description>
					{isRename
						? t`The group keeps its ID, so personal sidebar layouts still find it.`
						: t`Fields in a group show together under its label.`}
				</LayerDialog.Description>
				<LayerDialog.Body>
					<form ref={formRef} id={formId} onSubmit={submit} noValidate>
						<Input
							label={t`Label`}
							value={label}
							onChange={(event) => setLabel(event.target.value)}
							error={labelError}
							aria-invalid={labelError ? true : undefined}
							required
							autoFocus={focusesFieldOnOpen()}
						/>
					</form>
				</LayerDialog.Body>
				<LayerDialog.Actions dismissLabel={t`Cancel`}>
					<LayerDialog.Action type="submit" form={formId}>
						{isRename ? t`Rename` : t`Add group`}
					</LayerDialog.Action>
				</LayerDialog.Actions>
			</LayerDialog.Content>
		</LayerDialog.Root>
	);
}
