import { Combobox, inputVariants } from "@cloudflare/kumo";
import { useLingui } from "@lingui/react/macro";
import {
	Gear,
	ShareNetwork,
	MagnifyingGlass,
	Shield,
	Globe,
	GlobeSimple,
	Key,
	Envelope,
	DownloadSimple,
	ArrowsClockwise,
	ArrowsLeftRight,
	CaretDown,
	Images,
	SidebarSimple,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { fetchManifest } from "../lib/api";
import { useCan } from "../lib/permissions.js";
import { SUPPORTED_LOCALES } from "../locales/index.js";
import { useLocale } from "../locales/useLocale.js";
import { SettingsNavRow, SettingsSection } from "./settings/SettingsLayout.js";

/**
 * Settings hub page — links to all settings sub-pages.
 */
export function Settings() {
	const { can } = useCan();
	const { data: manifest } = useQuery({
		queryKey: ["manifest"],
		queryFn: fetchManifest,
	});

	const { t } = useLingui();
	const { locale, setLocale } = useLocale();
	const showSecuritySettings = manifest?.authMode === "passkey";
	const canManageSettings = can("settings:manage");
	const canManageBackups = can("backups:manage");
	const canTransfer = can("transfer:export") || can("transfer:import");
	const selectedLocale = SUPPORTED_LOCALES.find((option) => option.code === locale) ?? null;

	return (
		<div className="max-w-4xl pb-6">
			<header>
				<h1 className="text-2xl font-semibold leading-tight text-balance">{t`Settings`}</h1>
			</header>

			<div className="mt-6 grid gap-8">
				{canManageSettings ? (
					<SettingsSection title={t`Site`}>
						<SettingsNavRow
							to="/settings/general"
							icon={<Gear className="h-5 w-5" />}
							title={t`General`}
							description={t`Site identity, logo, favicon, and reading preferences`}
						/>
						<SettingsNavRow
							to="/settings/social"
							icon={<ShareNetwork className="h-5 w-5" />}
							title={t`Social Links`}
							description={t`Social media profile links`}
						/>
						<SettingsNavRow
							to="/settings/seo"
							icon={<MagnifyingGlass className="h-5 w-5" />}
							title={t`SEO`}
							description={t`Search engine optimization and verification`}
						/>
						<SettingsNavRow
							to="/settings/cache"
							icon={<ArrowsClockwise className="h-5 w-5" />}
							title={t`Cache`}
							description={t`Refresh cached pages and object cache entries`}
						/>
					</SettingsSection>
				) : null}

				{can("schema:manage") ? (
					<SettingsSection title={t`Media`}>
						<SettingsNavRow
							to="/settings/media-usage"
							icon={<Images className="h-5 w-5" />}
							title={t`Media usage tracking`}
							description={t`Track where media is used across your content`}
						/>
					</SettingsSection>
				) : null}

				{showSecuritySettings && (
					<SettingsSection title={t`Security Settings`}>
						<SettingsNavRow
							to="/settings/security"
							icon={<Shield className="h-5 w-5" />}
							title={t`Security`}
							description={t`Manage your passkeys and authentication`}
						/>
						{can("users:read") ? (
							<SettingsNavRow
								to="/settings/allowed-domains"
								icon={<Globe className="h-5 w-5" />}
								title={t`Self-Signup Domains`}
								description={t`Allow users from specific domains to sign up`}
							/>
						) : null}
					</SettingsSection>
				)}

				{can("auth:manage_api_tokens") ? (
					<SettingsSection title={t`API Tokens`}>
						<SettingsNavRow
							to="/settings/api-tokens"
							icon={<Key className="h-5 w-5" />}
							title={t`API Tokens`}
							description={t`Create personal access tokens for programmatic API access`}
						/>
					</SettingsSection>
				) : null}

				{canManageSettings || canManageBackups || canTransfer ? (
					<SettingsSection title={t`Email Settings`}>
						{canManageSettings ? (
							<SettingsNavRow
								to="/settings/email"
								icon={<Envelope className="h-5 w-5" />}
								title={t`Email`}
								description={t`View email provider status and send test emails`}
							/>
						) : null}
						{canManageBackups ? (
							<SettingsNavRow
								to="/settings/backups"
								icon={<DownloadSimple className="h-5 w-5" />}
								title={t`Backups`}
								description={t`Download backups and schedule automatic backups to storage`}
							/>
						) : null}
						{canTransfer ? (
							<SettingsNavRow
								to="/settings/transfer"
								icon={<ArrowsLeftRight className="h-5 w-5" />}
								title={t`Transfer`}
								description={t`Move this site to another EmDash installation, or import a site package`}
							/>
						) : null}
					</SettingsSection>
				) : null}

				<SettingsSection title={t`Personal`}>
					<SettingsNavRow
						to="/settings/sidebars"
						icon={<SidebarSimple className="h-5 w-5" />}
						title={t`Sidebars`}
						description={t`Choose what the navigation and editor sidebars show, and in what order`}
					/>
					{SUPPORTED_LOCALES.length > 1 && (
						<div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
							<div className="flex min-w-0 items-center gap-3">
								<span
									className="flex h-5 w-5 shrink-0 items-center justify-center text-kumo-subtle"
									aria-hidden="true"
								>
									<GlobeSimple className="h-5 w-5" />
								</span>
								<div className="min-w-0">
									<p className="text-base font-medium leading-5">{t`Language`}</p>
									<p className="mt-0.5 text-sm leading-5 text-pretty text-kumo-subtle">
										{t`Choose your preferred admin language`}
									</p>
								</div>
							</div>
							<Combobox
								items={SUPPORTED_LOCALES}
								value={selectedLocale}
								isItemEqualToValue={(option, value) => option.code === value.code}
								itemToStringValue={(option) => option.label}
								onValueChange={(option) => option && setLocale(option.code)}
							>
								<Combobox.Trigger
									aria-label={t`Language`}
									className={`${inputVariants()} relative flex w-full items-center pe-8 text-start whitespace-nowrap sm:w-auto sm:min-w-48 sm:max-w-72 sm:shrink-0`}
								>
									<Combobox.Value>
										{(option) => (
											<span className="min-w-0 truncate">{option?.label ?? t`Select`}</span>
										)}
									</Combobox.Value>
									<Combobox.Icon className="absolute end-2 top-1/2 flex -translate-y-1/2 items-center text-kumo-subtle">
										<CaretDown className="h-4 w-4" aria-hidden="true" />
									</Combobox.Icon>
								</Combobox.Trigger>
								<Combobox.Content>
									<Combobox.Input aria-label={t`Search`} placeholder={t`Search`} />
									<Combobox.Empty>{t`No results found`}</Combobox.Empty>
									<Combobox.List style={{ maxHeight: "16.5rem" }}>
										{(option) => (
											<Combobox.Item key={option.code} value={option}>
												{option.label}
											</Combobox.Item>
										)}
									</Combobox.List>
								</Combobox.Content>
							</Combobox>
						</div>
					)}
				</SettingsSection>
			</div>
		</div>
	);
}

export default Settings;
