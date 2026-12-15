/**
 * Fonts sub-page
 *
 * The fonts the visual builder offers in typography. A font is an identifier
 * such as `inter`, the name of a `--font-inter` variable the site loads, never
 * a typed font name.
 */

import { Banner, Button, Input, Loader } from "@cloudflare/kumo";
import { FONT_ID } from "@emdash-cms/visual-builder/document";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import { FONT_LIST_KEY, fetchFontList, saveFontList } from "../../lib/api/visual-builder.js";
import { SaveButton } from "../SaveButton.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

export function FontSettings() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const {
		data: list,
		isLoading,
		error: loadError,
	} = useQuery({ queryKey: FONT_LIST_KEY, queryFn: fetchFontList });

	const [fonts, setFonts] = React.useState<string[]>([]);
	const [draft, setDraft] = React.useState("");
	const [draftError, setDraftError] = React.useState<string | null>(null);

	React.useEffect(() => {
		if (list) setFonts(list.fonts);
	}, [list]);

	const isDirty = list !== undefined && fonts.join(",") !== list.fonts.join(",");

	const saveMutation = useMutation({
		mutationFn: (next: readonly string[]) => saveFontList(next),
		onSuccess: (saved) => {
			queryClient.setQueryData(FONT_LIST_KEY, saved);
			setFonts(saved.fonts);
		},
	});

	const addFont = () => {
		const id = draft.trim();
		if (!FONT_ID.test(id)) {
			setDraftError(
				t`A font is a lowercase identifier such as "inter", the name of a font the site loads. It is not a font name.`,
			);
			return;
		}
		setDraftError(null);
		setDraft("");
		setFonts((current) => (current.includes(id) ? current : [...current, id]));
	};

	const title = t`Fonts`;
	const description = t`The fonts the page builder offers for text.`;

	const saveAction = (
		<SaveButton
			type="submit"
			form="font-settings-form"
			isDirty={isDirty}
			isSaving={saveMutation.isPending}
			announce={!isLoading}
		/>
	);

	if (isLoading) {
		return (
			<SettingsFrame title={title} description={description}>
				<div
					className="flex items-center gap-2 rounded-xl border border-kumo-line bg-kumo-base px-4 py-4 text-sm text-kumo-subtle"
					role="status"
				>
					<Loader size="sm" />
					<span>{t`Loading settings...`}</span>
				</div>
			</SettingsFrame>
		);
	}

	if (loadError && list === undefined) {
		return (
			<SettingsFrame title={title} description={description}>
				<Banner
					variant="error"
					title={t`An error occurred`}
					description={loadError instanceof Error ? loadError.message : t`An error occurred`}
					role="alert"
				/>
			</SettingsFrame>
		);
	}

	return (
		<SettingsFrame title={title} description={description} actions={saveAction}>
			<form
				id="font-settings-form"
				className="grid gap-8"
				onSubmit={(e) => {
					e.preventDefault();
					saveMutation.mutate(fonts);
				}}
			>
				<SettingsSection
					title={t`Page builder fonts`}
					description={t`Until you save a list, the builder offers the fonts the site loads, then sans-serif and serif. sans-serif and serif always work. Any other font must be loaded by the site as a --font-<name> variable.`}
				>
					{fonts.map((id) => (
						<SettingRow key={id} className="flex items-center justify-between gap-3">
							<span className="font-mono text-sm" dir="ltr" translate="no">
								{id}
							</span>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								aria-label={t`Remove font ${id}`}
								onClick={() => setFonts((current) => current.filter((f) => f !== id))}
							>
								{t`Remove`}
							</Button>
						</SettingRow>
					))}
					<SettingRow className="grid gap-3">
						<div className="flex items-end gap-2">
							<div className="min-w-0 flex-1">
								<Input
									dir="ltr"
									label={t`Add a font`}
									placeholder="inter"
									value={draft}
									error={draftError ?? undefined}
									onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
										setDraft(e.target.value);
										setDraftError(null);
									}}
									onKeyDown={(e: React.KeyboardEvent) => {
										if (e.key === "Enter") {
											e.preventDefault();
											addFont();
										}
									}}
								/>
							</div>
							<Button type="button" variant="secondary" onClick={addFont}>
								{t`Add font`}
							</Button>
						</div>
						{list?.custom || isDirty ? (
							<div>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={saveMutation.isPending}
									onClick={() => saveMutation.mutate([])}
								>
									{t`Use the default list`}
								</Button>
							</div>
						) : null}
					</SettingRow>
				</SettingsSection>

				{saveMutation.error ? (
					<Banner
						variant="error"
						title={t`Failed to save the font list`}
						description={
							saveMutation.error instanceof Error ? saveMutation.error.message : t`An error occurred`
						}
						role="alert"
					/>
				) : null}
			</form>
		</SettingsFrame>
	);
}

export default FontSettings;
