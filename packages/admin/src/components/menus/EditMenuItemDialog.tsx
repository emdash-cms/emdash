import { Input, LayerDialog, Switch, useKumoToastManager } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { updateMenuItem, type MenuItem, type UpdateMenuItemInput } from "../../lib/api";
import {
	focusesFieldOnOpen,
	guardUnsavedInput,
	revealErrors,
	useSingleFlight,
} from "../../lib/dialog-form.js";
import { DialogError, getMutationError } from "../DialogError.js";
import { HelpLabel } from "../FieldHelpLabel.js";
import { UnsavedChangesGuard } from "../UnsavedChangesGuard.js";
import { LinkField } from "./LinkField.js";
import { labelProblem, urlProblem } from "./menu-item-form.js";
import { getMenuItemKind } from "./menu-item-target.js";
import { linkFromItem, linkUpdate, sameLink, type MenuLink } from "./menu-link.js";

interface EditValues {
	label: string;
	link: MenuLink;
	newTab: boolean;
	cssClasses: string;
}

function toEditValues(item: MenuItem | null): EditValues {
	return {
		label: item?.label ?? "",
		link: item ? linkFromItem(item) : { kind: "url", url: "" },
		newTab: item?.target === "_blank",
		cssClasses: item?.cssClasses ?? "",
	};
}

function sameValues(a: EditValues, b: EditValues) {
	return (
		a.label === b.label &&
		sameLink(a.link, b.link) &&
		a.newTab === b.newTab &&
		a.cssClasses === b.cssClasses
	);
}

/** Mount with a new `key` each time it opens, so it starts from the item's saved values. */
export function EditMenuItemDialog({
	item,
	menuName,
	menuLocale,
	onClose,
}: {
	item: MenuItem | null;
	menuName: string;
	menuLocale?: string;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const formId = React.useId();
	const [values, setValues] = React.useState(() => toEditValues(item));
	const [submitted, setSubmitted] = React.useState(false);
	const [focusLabel] = React.useState(focusesFieldOnOpen);
	const lastItem = React.useRef(item);
	if (item) lastItem.current = item;

	const mutation = useMutation({
		mutationFn: ({ itemId, input }: { itemId: string; input: UpdateMenuItemInput }) =>
			updateMenuItem(menuName, itemId, input, { locale: menuLocale }),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["menu", menuName] });
			onClose();
			toastManager.add({
				title: t`Item updated`,
				description: t`Menu item has been updated.`,
			});
		},
	});
	const submit = useSingleFlight((args: { itemId: string; input: UpdateMenuItemInput }) =>
		mutation.mutateAsync(args),
	);

	const current = lastItem.current;
	const isHeading = current ? getMenuItemKind(current) === "heading" : false;
	const url = values.link.kind === "url" ? values.link.url.trim() : "";
	const problems = {
		label: labelProblem(values.label),
		url: values.link.kind === "url" && (url || !isHeading) ? urlProblem(url) : undefined,
	};
	const errors: Partial<typeof problems> = submitted ? problems : {};
	const initial = toEditValues(current);
	const dirty = !!current && !sameValues(values, initial);
	const setField = <K extends keyof EditValues>(field: K, value: EditValues[K]) =>
		setValues((previous) => ({ ...previous, [field]: value }));

	const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!current || mutation.isPending) return;
		if (problems.label || problems.url) {
			revealErrors(event.currentTarget, () => setSubmitted(true));
			return;
		}
		const cssClasses = values.cssClasses.trim();
		submit({
			itemId: current.id,
			input: {
				label: values.label,
				...(sameLink(values.link, initial.link) ? {} : linkUpdate(values.link)),
				target: values.newTab === initial.newTab ? undefined : values.newTab ? "_blank" : "",
				cssClasses: cssClasses === initial.cssClasses ? undefined : cssClasses,
			},
		});
	};

	return (
		<LayerDialog.Root
			open={item !== null}
			{...guardUnsavedInput(dirty, (open) => {
				if (!open) onClose();
			})}
			dismissDisabled={mutation.isPending}
		>
			<LayerDialog.Content>
				<LayerDialog.Title>{t`Edit menu item`}</LayerDialog.Title>
				<LayerDialog.Description>{t`Change how this item shows in the menu.`}</LayerDialog.Description>
				<LayerDialog.Body>
					{current && (
						<form id={formId} noValidate onSubmit={handleSubmit} className="grid gap-5">
							<Input
								label={t`Label`}
								name="label"
								required
								autoFocus={focusLabel}
								value={values.label}
								onChange={(event) => setField("label", event.target.value)}
								error={errors.label && t(errors.label)}
								aria-invalid={errors.label ? true : undefined}
							/>
							<LinkField
								label={t`Link`}
								link={values.link}
								onChange={(link) => setField("link", link)}
								locale={menuLocale}
								browsable
								required={!isHeading}
								description={
									isHeading && values.link.kind === "url"
										? t`Add a URL or pick a page to turn this heading into a link.`
										: undefined
								}
								error={errors.url && t(errors.url)}
							/>
							{(!isHeading || values.link.kind === "target" || url !== "") && (
								<Switch
									label={t`Open in new tab`}
									checked={values.newTab}
									onCheckedChange={(checked) => setField("newTab", checked)}
								/>
							)}
							<Input
								label={
									<HelpLabel
										help={t`Separate class names with spaces. Themes can use them to style the link.`}
									>
										{t`CSS classes`}
									</HelpLabel>
								}
								aria-label={t`CSS classes`}
								name="cssClasses"
								dir="ltr"
								value={values.cssClasses}
								onChange={(event) => setField("cssClasses", event.target.value)}
							/>
							<DialogError message={getMutationError(mutation.error)} />
						</form>
					)}
					<UnsavedChangesGuard when={item !== null && dirty} />
				</LayerDialog.Body>
				<LayerDialog.Actions dismissLabel={t`Cancel`}>
					<LayerDialog.Action type="submit" form={formId} disabled={mutation.isPending}>
						{mutation.isPending ? t`Saving...` : t`Save`}
					</LayerDialog.Action>
				</LayerDialog.Actions>
			</LayerDialog.Content>
		</LayerDialog.Root>
	);
}
