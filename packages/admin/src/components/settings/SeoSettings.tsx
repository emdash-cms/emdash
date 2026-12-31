/**
 * SEO Settings sub-page
 *
 * Title separator, search engine verification codes, robots.txt, and the
 * AI training opt-out.
 */

import {
	Banner,
	Button,
	Field,
	Input,
	InputArea,
	Label,
	Loader,
	Switch,
	useKumoToastManager,
} from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import { Upload, WarningCircle, X } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import {
	fetchSettings,
	fetchSiteDomain,
	updateSettings,
	type MediaItem,
	type SiteSettingsUpdate,
} from "../../lib/api";
import { ApiResponseError } from "../../lib/api/client.js";
import { IndexNowSettings } from "../IndexNow.js";
import { MediaPickerModal } from "../MediaPickerModal";
import { SaveButton } from "../SaveButton.js";
import { SettingRow, SettingsFrame, SettingsSection } from "./SettingsLayout.js";

function seoSettingsSnapshot(settings: SiteSettingsUpdate) {
	return JSON.stringify({
		titleSeparator: settings.seo?.titleSeparator ?? "",
		defaultOgImage: settings.seo?.defaultOgImage ?? null,
		authorUrlPattern: settings.seo?.authorUrlPattern ?? "",
		googleVerification: settings.seo?.googleVerification ?? "",
		bingVerification: settings.seo?.bingVerification ?? "",
		robotsTxt: settings.seo?.robotsTxt ?? "",
		disallowAiTraining: settings.seo?.disallowAiTraining === true,
	});
}

export function SeoSettings() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();

	const {
		data: settings,
		isLoading,
		error: loadError,
	} = useQuery({
		queryKey: ["settings"],
		queryFn: fetchSettings,
		staleTime: Infinity,
	});
	const { data: siteDomain, isSuccess: siteDomainLoaded } = useQuery({
		queryKey: ["site-domain"],
		queryFn: fetchSiteDomain,
	});

	const [formData, setFormData] = React.useState<SiteSettingsUpdate>({});
	const [savedFormData, setSavedFormData] = React.useState<SiteSettingsUpdate>({});
	const [ogImagePickerOpen, setOgImagePickerOpen] = React.useState(false);

	React.useEffect(() => {
		if (settings) {
			setFormData(settings);
			setSavedFormData(settings);
		}
	}, [settings]);

	const isDirty = React.useMemo(
		() => seoSettingsSnapshot(formData) !== seoSettingsSnapshot(savedFormData),
		[formData, savedFormData],
	);

	const saveMutation = useMutation({
		mutationFn: (data: SiteSettingsUpdate) => updateSettings(data),
		onSuccess: (_savedSettings, submittedSettings) => {
			setSavedFormData(submittedSettings);
			void queryClient.invalidateQueries({ queryKey: ["settings"] });
			toastManager.add({ title: t`SEO settings saved`, variant: "success", timeout: 3000 });
		},
		onError: (error) => {
			toastManager.add({
				title: t`Failed to save settings`,
				description:
					error instanceof ApiResponseError &&
					error.code === "VALIDATION_ERROR" &&
					error.details?.field === "seo.authorUrlPattern"
						? t`Use a path like ${"/authors/{slug}/"} or ${"/authors/{id}/"}, or leave the field empty.`
						: error instanceof Error
							? error.message
							: t`An error occurred`,
				variant: "error",
				timeout: 3000,
			});
		},
	});

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		saveMutation.mutate(formData);
	};

	const handleSeoChange = (key: string, value: unknown) => {
		setFormData((prev) => ({
			...prev,
			seo: {
				...prev.seo,
				[key]: value,
			},
		}));
	};

	const handleDefaultOgImageSelect = (media: MediaItem) => {
		setFormData((prev) => ({
			...prev,
			seo: {
				...prev.seo,
				defaultOgImage: { mediaId: media.id, alt: media.alt || "", url: media.url },
			},
		}));
		setOgImagePickerOpen(false);
	};

	const handleDefaultOgImageRemove = () => {
		setFormData((prev) => ({
			...prev,
			seo: { ...prev.seo, defaultOgImage: null },
		}));
	};

	const title = t`SEO Settings`;
	const description = t`Search engine optimization and verification`;

	const saveAction = (
		<SaveButton
			type="submit"
			form="seo-settings-form"
			isDirty={isDirty}
			isSaving={saveMutation.isPending}
			announce={!isLoading}
		/>
	);

	if (isLoading) {
		return (
			<SettingsFrame title={title} description={description} actions={saveAction}>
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

	if (loadError && settings === undefined) {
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
			<form id="seo-settings-form" onSubmit={handleSubmit} className="grid gap-8">
				{!formData.url?.trim() && siteDomainLoaded && !siteDomain?.configuredUrl && (
					<Banner
						variant="alert"
						title={t`Site URL is not set`}
						description={t`Canonical links, sitemaps, and structured data fall back to the request host until a Site URL is configured in General Settings.`}
					/>
				)}
				<SettingsSection title={t`Search Engine Optimization`}>
					<SettingRow>
						<Input
							label={t`Title Separator`}
							value={formData.seo?.titleSeparator ?? ""}
							placeholder="|"
							onChange={(e) => handleSeoChange("titleSeparator", e.target.value)}
							description={t`Character between page title and site name (e.g., "My Post | My Site")`}
						/>
					</SettingRow>
					<SettingRow>
						<Input
							dir="ltr"
							label={t`Author Archive URL Pattern`}
							value={formData.seo?.authorUrlPattern ?? ""}
							placeholder="/authors/{slug}/"
							onChange={(e) => handleSeoChange("authorUrlPattern", e.target.value)}
							description={t`Public path pattern for author archive pages used in structured data (supports ${"{slug}"} and ${"{id}"}). Leave empty to use each byline's website URL.`}
						/>
					</SettingRow>
					<SettingRow>
						<Field
							label={t`Default Social Image`}
							description={t`Used as the fallback Open Graph image when a page has none. Recommended size: 1200×630.`}
						>
							{/* A missing URL can represent an orphaned media reference, so mediaId remains the configured-state signal. */}
							{formData.seo?.defaultOgImage?.mediaId ? (
								<div className="grid gap-3">
									{formData.seo.defaultOgImage.url ? (
										<img
											src={formData.seo.defaultOgImage.url}
											alt={formData.seo.defaultOgImage.alt || t`Default social image`}
											className="emdash-media-transparency-grid h-32 max-w-full rounded border border-kumo-line object-contain p-2"
										/>
									) : (
										<div
											className="flex min-h-32 items-start gap-2 rounded border border-dashed border-kumo-line bg-kumo-tint px-3 py-2 text-sm leading-5 text-kumo-subtle"
											role="status"
										>
											<span className="flex h-5 shrink-0 items-center" aria-hidden="true">
												<WarningCircle className="h-4 w-4" />
											</span>
											<span>{t`The referenced image is no longer available. Pick a new one or remove the reference.`}</span>
										</div>
									)}
									<div className="flex flex-wrap gap-3">
										<Button
											type="button"
											variant="outline"
											size="sm"
											icon={<Upload />}
											onClick={() => setOgImagePickerOpen(true)}
										>
											{t`Change Image`}
										</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											icon={<X />}
											onClick={handleDefaultOgImageRemove}
										>
											{t`Remove`}
										</Button>
									</div>
								</div>
							) : (
								<Button
									type="button"
									variant="outline"
									icon={<Upload />}
									onClick={() => setOgImagePickerOpen(true)}
								>
									{t`Select Image`}
								</Button>
							)}
						</Field>
					</SettingRow>
				</SettingsSection>

				<SettingsSection title={t`Search Engine Verification`}>
					<SettingRow>
						<Input
							dir="ltr"
							label={t`Google Verification`}
							value={formData.seo?.googleVerification || ""}
							onChange={(e) => handleSeoChange("googleVerification", e.target.value)}
							description={t`Meta tag content for Google Search Console verification`}
						/>
					</SettingRow>
					<SettingRow>
						<Input
							dir="ltr"
							label={t`Bing Verification`}
							value={formData.seo?.bingVerification || ""}
							onChange={(e) => handleSeoChange("bingVerification", e.target.value)}
							description={t`Meta tag content for Bing Webmaster Tools verification`}
						/>
					</SettingRow>
				</SettingsSection>

				<IndexNowSettings />
				<SettingsSection title={t`robots.txt`}>
					<SettingRow>
						<InputArea
							dir="ltr"
							label={t`robots.txt`}
							value={formData.seo?.robotsTxt || ""}
							onChange={(e) => handleSeoChange("robotsTxt", e.target.value)}
							rows={5}
							description={t`Custom robots.txt content. Leave empty to use the default.`}
						/>
					</SettingRow>
					<SettingRow className="flex items-start justify-between gap-6">
						<div className="grid gap-1">
							<Label htmlFor="seo-disallow-ai-training">{t`Disallow AI training`}</Label>
							<p id="seo-disallow-ai-training-description" className="text-sm text-kumo-subtle">
								{t`Adds rules to robots.txt that ask AI crawlers not to use this site for training. Search engines can still index it.`}
							</p>
						</div>
						<Switch
							id="seo-disallow-ai-training"
							className="shrink-0"
							checked={formData.seo?.disallowAiTraining === true}
							onCheckedChange={(checked) => handleSeoChange("disallowAiTraining", checked)}
							aria-label={t`Disallow AI training`}
							aria-describedby="seo-disallow-ai-training-description"
						/>
					</SettingRow>
				</SettingsSection>

				<div className="flex justify-end">
					<SaveButton
						type="submit"
						isDirty={isDirty}
						isSaving={saveMutation.isPending}
						announce={false}
					/>
				</div>
			</form>

			{/* Local raster images produce resolvable stored references suitable for social-card scrapers. */}
			<MediaPickerModal
				open={ogImagePickerOpen}
				onOpenChange={setOgImagePickerOpen}
				onSelect={handleDefaultOgImageSelect}
				mimeTypeFilters={["image/jpeg", "image/png", "image/webp", "image/gif"]}
				localOnly
				title={t`Select default social image`}
			/>
		</SettingsFrame>
	);
}

export default SeoSettings;
