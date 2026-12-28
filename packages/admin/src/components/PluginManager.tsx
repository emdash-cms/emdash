/**
 * Plugin Manager Component
 *
 * Displays list of configured plugins with enable/disable controls.
 * Extended with marketplace features: source badges, update checking,
 * update/uninstall for marketplace-installed plugins.
 */

import {
	Badge,
	Button,
	Checkbox,
	Link as KumoLink,
	SkeletonLine,
	Switch,
	useKumoToastManager,
} from "@cloudflare/kumo";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
	Gear,
	FileText,
	SquaresFour,
	WebhooksLogo,
	CaretDown,
	ArrowsClockwise,
	Storefront,
	Trash,
	ShieldCheck,
	Robot,
} from "@phosphor-icons/react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";

import {
	fetchPlugins,
	enablePlugin,
	disablePlugin,
	setPluginMcpEnabled,
	type PluginInfo,
	type AdminManifest,
	CAPABILITY_LABELS,
} from "../lib/api";
import { useCurrentUser } from "../lib/api/current-user.js";
import {
	checkPluginUpdates,
	MarketplaceUpdateEscalationError,
	MarketplaceUpdateMcpConsentRequiredError,
	PluginMcpConsentRequiredError,
	updateMarketplacePlugin,
	uninstallMarketplacePlugin,
	type PluginUpdateInfo,
	type PluginMcpConsentTool,
	type UpdatePluginOpts,
} from "../lib/api/marketplace.js";
import {
	RegistryMcpConsentRequiredError,
	RegistryUpdateEscalationError,
	uninstallRegistryPlugin,
	updateRegistryPlugin,
	type RegistryUpdateOpts,
	type RegistryRecordVerificationSummary,
} from "../lib/api/registry.js";
import { safeIconUrl } from "../lib/url.js";
import { cn, formatDate } from "../lib/utils.js";
import { ADMIN_NAV_ICONS } from "./admin-navigation-icons.js";
import { CaretNext } from "./ArrowIcons.js";
import { CapabilityConsentDialog } from "./CapabilityConsentDialog.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { getMutationError } from "./DialogError.js";
import { RegistryPluginIdentity, useRegistryPluginIdentity } from "./RegistryPluginIdentity.js";
import { RouterLinkButton } from "./RouterLinkButton.js";

export function RegistryInstallMessage() {
	return (
		<Trans>
			Browse the{" "}
			<Link to="/plugins/registry" className="text-kumo-link hover:underline">
				registry
			</Link>{" "}
			to install plugins.
		</Trans>
	);
}

const ROLE_ADMIN = 50;

const PLUGIN_INSTALL_DOCS_URL = "https://docs.emdashcms.com/plugins/installing/";

export function PluginInstallDocsMessage() {
	return (
		<Trans>
			Learn how to install plugins in the{" "}
			<KumoLink href={PLUGIN_INSTALL_DOCS_URL} target="_blank" rel="noreferrer">
				documentation
				<KumoLink.ExternalIcon />
			</KumoLink>
			.
		</Trans>
	);
}

export interface PluginManagerProps {
	/** Admin manifest — used to check if registry discovery is available */
	manifest?: AdminManifest;
}

export function PluginManager({ manifest }: PluginManagerProps) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();
	const hasRegistry = !!manifest?.registry;
	const canInstallFromRegistry = hasRegistry && manifest?.sandboxEnabled === true;
	const { data: currentUser } = useCurrentUser();
	const canManage = (currentUser?.role ?? 0) >= ROLE_ADMIN;

	const {
		data: plugins,
		isLoading,
		error,
	} = useQuery({
		queryKey: ["plugins"],
		queryFn: fetchPlugins,
	});

	const {
		data: updates,
		refetch: refetchUpdates,
		isFetching: isCheckingUpdates,
	} = useQuery({
		queryKey: ["plugin-updates"],
		queryFn: checkPluginUpdates,
		enabled: false, // Only fetch on demand
	});

	const enableMutation = useMutation({
		mutationFn: enablePlugin,
		onSuccess: (plugin) => {
			void queryClient.invalidateQueries({ queryKey: ["plugins"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			toastManager.add({
				title: t`Plugin enabled`,
				description: t`${plugin.name} is now active`,
			});
		},
		onError: (err) => {
			toastManager.add({
				title: t`Failed to enable plugin`,
				description: err instanceof Error ? err.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const disableMutation = useMutation({
		mutationFn: disablePlugin,
		onSuccess: (plugin) => {
			void queryClient.invalidateQueries({ queryKey: ["plugins"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			toastManager.add({
				title: t`Plugin disabled`,
				description: t`${plugin.name} has been deactivated`,
			});
		},
		onError: (err) => {
			toastManager.add({
				title: t`Failed to disable plugin`,
				description: err instanceof Error ? err.message : t`An error occurred`,
				variant: "error",
			});
		},
	});

	const updateMap = React.useMemo(() => {
		if (!updates) return new Map<string, PluginUpdateInfo>();
		return new Map(updates.map((u) => [u.pluginId, u]));
	}, [updates]);

	const hasUpdatableSources = plugins?.some(
		(p) => p.source === "marketplace" || p.source === "registry",
	);

	const header = (
		<div className="flex flex-wrap items-start justify-between gap-4">
			<div className="min-w-0">
				<h1 className="text-2xl font-semibold leading-tight">{t`Plugins`}</h1>
				<p className="mt-1 text-sm leading-5 text-pretty text-kumo-subtle">
					{t`Manage installed plugins. Enable or disable plugins to control their functionality.`}
				</p>
			</div>
			<div className="flex min-h-9 flex-wrap items-center gap-3">
				{hasUpdatableSources && (
					<Button
						variant="ghost"
						onClick={() => void refetchUpdates()}
						disabled={isCheckingUpdates}
						icon={<ArrowsClockwise className={cn(isCheckingUpdates && "animate-spin")} />}
					>
						{t`Check for updates`}
					</Button>
				)}
				{hasRegistry && (
					<RouterLinkButton to="/plugins/registry" variant="ghost" icon={<Storefront />}>
						{t`Registry`}
					</RouterLinkButton>
				)}
				{isLoading ? (
					<span aria-hidden="true" className="w-16 text-sm">
						<SkeletonLine blockHeight="1lh" />
					</span>
				) : (
					plugins && (
						<span className="text-sm text-kumo-subtle">
							{plural(plugins.length, { one: "# plugin", other: "# plugins" })}
						</span>
					)
				)}
			</div>
		</div>
	);

	if (isLoading) {
		return (
			<div className="space-y-6">
				{header}
				<div className="text-kumo-subtle">{t`Loading plugins...`}</div>
			</div>
		);
	}

	if (error) {
		return (
			<div className="space-y-6">
				{header}
				<div className="text-kumo-danger">{t`Failed to load plugins: ${error.message}`}</div>
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{header}

			<div className="grid grid-cols-1 gap-4">
				{plugins?.map((plugin) => (
					<PluginCard
						key={plugin.id}
						plugin={plugin}
						updateInfo={updateMap.get(plugin.id)}
						canManage={canManage}
						onEnable={() => enableMutation.mutate(plugin.id)}
						onDisable={() => disableMutation.mutate(plugin.id)}
						isToggling={enableMutation.isPending || disableMutation.isPending}
					/>
				))}
			</div>

			{plugins?.length === 0 && (
				<div className="rounded-lg border bg-kumo-base p-8 text-center">
					<ADMIN_NAV_ICONS.plugins className="mx-auto h-12 w-12 text-kumo-subtle" />
					<h3 className="mt-4 text-lg font-medium">{t`No plugins configured`}</h3>
					<p className="mt-2 text-sm text-kumo-subtle">
						{canInstallFromRegistry ? <RegistryInstallMessage /> : <PluginInstallDocsMessage />}
					</p>
				</div>
			)}
		</div>
	);
}

interface PluginCardProps {
	plugin: PluginInfo;
	updateInfo?: PluginUpdateInfo;
	canManage: boolean;
	onEnable: () => void;
	onDisable: () => void;
	isToggling: boolean;
}

function PluginCard({
	plugin,
	updateInfo,
	canManage,
	onEnable,
	onDisable,
	isToggling,
}: PluginCardProps) {
	const { t, i18n } = useLingui();
	const [expanded, setExpanded] = React.useState(false);
	const [showUpdateConsent, setShowUpdateConsent] = React.useState(false);
	const [mcpUpdateTools, setMcpUpdateTools] = React.useState<PluginMcpConsentTool[]>([]);
	const [showUninstallConfirm, setShowUninstallConfirm] = React.useState(false);
	const [registryEscalation, setRegistryEscalation] =
		React.useState<RegistryUpdateEscalationError | null>(null);
	const [marketplaceEscalation, setMarketplaceEscalation] =
		React.useState<MarketplaceUpdateEscalationError | null>(null);
	const [marketplaceReviewedVersion, setMarketplaceReviewedVersion] = React.useState<string | null>(
		null,
	);
	const [registryVerification, setRegistryVerification] =
		React.useState<RegistryRecordVerificationSummary | null>(null);
	const queryClient = useQueryClient();
	const toastManager = useKumoToastManager();

	const isMarketplace = plugin.source === "marketplace";
	const isRegistry = plugin.source === "registry";
	const registryIdentity = useRegistryPluginIdentity(
		isRegistry ? plugin.registryPublisherDid : undefined,
		isRegistry ? plugin.registrySlug : undefined,
	);
	const hasUpdate = !!updateInfo && updateInfo.installed !== updateInfo.latest;
	const mcpTools = plugin.mcpTools ?? [];

	const updateMutation = useMutation({
		mutationFn: (opts: RegistryUpdateOpts & UpdatePluginOpts) =>
			isRegistry ? updateRegistryPlugin(plugin.id, opts) : updateMarketplacePlugin(plugin.id, opts),
		onSuccess: (_result, opts) => {
			const installedVersion = opts.version ?? updateInfo?.latest;
			setShowUpdateConsent(false);
			setRegistryEscalation(null);
			setMarketplaceEscalation(null);
			setMarketplaceReviewedVersion(null);
			setRegistryVerification(null);
			setMcpUpdateTools([]);
			void queryClient.invalidateQueries({ queryKey: ["plugins"] });
			// The update check query is disabled, and invalidation never refetches a disabled query.
			// staleTime 0 overrides the client's one-minute default so the check runs again.
			void queryClient.prefetchQuery({
				queryKey: ["plugin-updates"],
				queryFn: checkPluginUpdates,
				staleTime: 0,
			});
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			toastManager.add({
				title: t`Plugin updated`,
				description: t`${plugin.name} updated to v${installedVersion}`,
			});
		},
		onError: (err) => {
			if (err instanceof RegistryUpdateEscalationError) {
				setRegistryEscalation(err);
				setRegistryVerification(err.verification ?? null);
				setShowUpdateConsent(true);
			} else if (err instanceof MarketplaceUpdateEscalationError) {
				setMarketplaceEscalation(err);
				setMcpUpdateTools(err.mcpTools);
				setShowUpdateConsent(true);
			} else if (err instanceof RegistryMcpConsentRequiredError) {
				setMcpUpdateTools(err.tools);
				setRegistryVerification(err.verification ?? null);
				setShowUpdateConsent(true);
			} else if (err instanceof MarketplaceUpdateMcpConsentRequiredError) {
				setMarketplaceEscalation(
					new MarketplaceUpdateEscalationError(
						"CAPABILITY_ESCALATION",
						err.message,
						err.capabilityChanges,
						err.routeVisibilityChanges,
					),
				);
				setMcpUpdateTools(err.tools);
				setShowUpdateConsent(true);
			} else if (err instanceof PluginMcpConsentRequiredError) {
				setMcpUpdateTools(err.tools);
				setShowUpdateConsent(true);
			} else if (!showUpdateConsent) {
				toastManager.add({
					title: t`Failed to update plugin`,
					description: err instanceof Error ? err.message : t`An error occurred`,
					variant: "error",
				});
			}
		},
	});

	const handleUpdateClick = () => {
		if (isRegistry) {
			// Preflight without confirm flags. Server returns the real
			// capability / route-visibility diff (or just updates if there
			// is none); `onError` opens the consent dialog populated with
			// the actual diff.
			setRegistryEscalation(null);
			setRegistryVerification(null);
			updateMutation.mutate({});
		} else {
			const targetVersion = updateInfo?.latest;
			if (!targetVersion) return;
			setMarketplaceEscalation(null);
			setMarketplaceReviewedVersion(targetVersion);
			setMcpUpdateTools([]);
			updateMutation.mutate({ version: targetVersion });
		}
	};

	const handleUpdateConfirm = () => {
		if (isRegistry) {
			const opts: RegistryUpdateOpts = {
				confirmCapabilityChanges: true,
				confirmMcpTools: mcpUpdateTools.length > 0,
				acknowledgedProfileCid: registryVerification?.profileCid,
				acknowledgedReleaseCid: registryVerification?.releaseCid,
			};
			opts.acknowledgedPublicRoutes = registryEscalation?.routeVisibilityChanges?.newlyPublic ?? [];
			updateMutation.mutate(opts);
		} else {
			if (!marketplaceReviewedVersion) return;
			updateMutation.mutate({
				version: marketplaceReviewedVersion,
				confirmCapabilityChanges: (marketplaceEscalation?.capabilityChanges.added.length ?? 0) > 0,
				acknowledgedPublicRoutes: marketplaceEscalation?.routeVisibilityChanges?.newlyPublic ?? [],
				confirmMcpTools: mcpUpdateTools.length > 0,
			});
		}
	};

	const uninstallMutation = useMutation({
		mutationFn: (deleteData: boolean) =>
			isRegistry
				? uninstallRegistryPlugin(plugin.id, { deleteData })
				: uninstallMarketplacePlugin(plugin.id, { deleteData }),
		onSuccess: () => {
			setShowUninstallConfirm(false);
			void queryClient.invalidateQueries({ queryKey: ["plugins"] });
			void queryClient.invalidateQueries({ queryKey: ["manifest"] });
			toastManager.add({
				title: t`Plugin uninstalled`,
				description: t`${plugin.name} has been removed`,
			});
		},
	});

	const mcpMutation = useMutation({
		mutationFn: (enabled: boolean) => setPluginMcpEnabled(plugin.id, enabled),
		onSuccess: () => {
			void queryClient.invalidateQueries({ queryKey: ["plugins"] });
			toastManager.add({
				title: t`Plugin MCP access updated`,
				description: t`Agent access for ${plugin.name} has been updated`,
			});
		},
	});

	const handleToggle = () => {
		if (plugin.enabled) {
			onDisable();
		} else {
			onEnable();
		}
	};

	return (
		<>
			<div
				className={cn(
					"rounded-lg border border-kumo-border bg-kumo-base transition-colors",
					!plugin.enabled && "opacity-75",
					registryIdentity?.status === "invalid" && "border-kumo-danger",
				)}
			>
				<div className="flex flex-wrap items-center gap-4 p-4">
					{/* Plugin icon */}
					{plugin.iconUrl ? (
						<img
							src={safeIconUrl(plugin.iconUrl, 80) ?? undefined}
							alt=""
							className="h-10 w-10 shrink-0 rounded-lg object-cover"
							loading="lazy"
						/>
					) : (
						<div
							className={cn(
								"flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
								plugin.enabled ? "bg-kumo-brand/10" : "bg-kumo-tint",
							)}
						>
							<ADMIN_NAV_ICONS.plugins
								className={cn("h-5 w-5", plugin.enabled ? "text-kumo-link" : "text-kumo-subtle")}
							/>
						</div>
					)}

					{/* Plugin info */}
					<div className="flex-[1_1_12rem] min-w-0">
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<h3 className="max-w-full font-semibold truncate">{plugin.name}</h3>
							<span className="text-xs text-kumo-subtle">v{plugin.version}</span>
							{!plugin.enabled && <Badge variant="secondary">{t`Disabled`}</Badge>}
							{isMarketplace && <Badge variant="secondary">{t`Marketplace`}</Badge>}
							{isRegistry && <Badge variant="secondary">{t`Registry`}</Badge>}
							{hasUpdate && (
								<Badge variant="outline" className="border-kumo-brand text-kumo-link">
									{t`v${updateInfo.latest} available`}
								</Badge>
							)}
						</div>
						{registryIdentity && (
							<RegistryPluginIdentity
								identity={registryIdentity}
								invalidMessage={t`This publisher identity no longer resolves.`}
								className="mt-0.5"
							/>
						)}

						{/* Description */}
						{plugin.description && registryIdentity?.status !== "invalid" && (
							<p className="mt-0.5 text-sm text-kumo-subtle line-clamp-1">{plugin.description}</p>
						)}

						{/* Feature indicators + inline capabilities */}
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-sm text-kumo-subtle">
							{plugin.hasAdminPages && (
								<span className="flex items-center gap-1">
									<FileText className="h-3 w-3" />
									{t`Pages`}
								</span>
							)}
							{plugin.hasDashboardWidgets && (
								<span className="flex items-center gap-1">
									<SquaresFour className="h-3 w-3" />
									{t`Widgets`}
								</span>
							)}
							{plugin.hasHooks && (
								<span className="flex items-center gap-1">
									<WebhooksLogo className="h-3 w-3" />
									{t`Hooks`}
								</span>
							)}
							{mcpTools.length > 0 && (
								<span className="flex items-center gap-1">
									<Robot className="h-3 w-3" />
									{plural(mcpTools.length, { one: "# MCP tool", other: "# MCP tools" })}
								</span>
							)}
							{plugin.capabilities.length > 0 && (
								<span
									className="flex items-center gap-1"
									title={plugin.capabilities
										.map((c) => {
											const label = CAPABILITY_LABELS[c];
											return label ? t(label) : c;
										})
										.join(", ")}
								>
									<ShieldCheck className="h-3 w-3" />
									{plural(plugin.capabilities.length, {
										one: "# permission",
										other: "# permissions",
									})}
								</span>
							)}
						</div>
					</div>

					{/* Actions */}
					<div className="ms-auto flex max-w-full flex-wrap items-center gap-2">
						{canManage && hasUpdate && (
							<Button
								variant="outline"
								size="sm"
								onClick={handleUpdateClick}
								disabled={updateMutation.isPending}
							>
								{updateMutation.isPending ? t`Updating...` : t`Update to v${updateInfo.latest}`}
							</Button>
						)}

						{canManage && plugin.hasSettings && plugin.enabled && (
							<RouterLinkButton
								to="/plugins-manager/$pluginId/settings"
								params={{ pluginId: plugin.id }}
								aria-label={t`Settings`}
								variant="ghost"
								shape="square"
								icon={<Gear />}
							/>
						)}

						{plugin.hasAdminPages && plugin.enabled && (
							<RouterLinkButton
								to="/plugins/$pluginId/$"
								params={{ pluginId: plugin.id, _splat: "" }}
								aria-label={t`Plugin pages`}
								variant="ghost"
								shape="square"
								icon={<FileText />}
							/>
						)}

						{canManage && (
							<Switch
								checked={plugin.enabled}
								onCheckedChange={handleToggle}
								disabled={isToggling}
								aria-label={plugin.enabled ? t`Disable plugin` : t`Enable plugin`}
							/>
						)}

						<Button
							variant="ghost"
							shape="square"
							aria-label={expanded ? t`Collapse details` : t`Expand details`}
							onClick={() => setExpanded(!expanded)}
							aria-expanded={expanded}
						>
							{expanded ? <CaretDown className="h-4 w-4" /> : <CaretNext className="h-4 w-4" />}
							<span className="sr-only">{expanded ? t`Collapse details` : t`Expand details`}</span>
						</Button>
					</div>
				</div>

				{/* Expanded details */}
				{expanded && (
					<div className="border-t px-4 py-3 space-y-3">
						{/* Capabilities */}
						{plugin.capabilities.length > 0 && (
							<div>
								<h4 className="text-xs font-medium text-kumo-subtle uppercase tracking-wider mb-1">
									{t`Capabilities`}
								</h4>
								<div className="flex flex-wrap gap-1">
									{plugin.capabilities.map((cap) => {
										const label = CAPABILITY_LABELS[cap];
										const text = label ? t(label) : cap;
										return (
											<span
												key={cap}
												className="inline-flex items-center rounded-md bg-kumo-tint px-2 py-0.5 text-xs"
												title={text}
											>
												{text}
											</span>
										);
									})}
								</div>
							</div>
						)}

						{mcpTools.length > 0 && (
							<div className="space-y-2 border-t pt-3">
								<div className="flex flex-wrap items-center justify-between gap-4">
									<div>
										<h4 className="text-sm font-medium">{t`Agent access`}</h4>
										<p className="text-xs text-kumo-subtle">
											{t`Allow MCP tokens with plugin-tool scope to invoke these routes.`}
										</p>
									</div>
									{plugin.mcpToolsConsentRequired ? (
										<div className="flex flex-wrap gap-2">
											<Button
												data-testid="approve-plugin-mcp-tools"
												onClick={() => mcpMutation.mutate(true)}
												disabled={!canManage || mcpMutation.isPending || !plugin.enabled}
												loading={mcpMutation.isPending && mcpMutation.variables === true}
											>
												{t`Approve updated tools`}
											</Button>
											<Button
												data-testid="disable-plugin-mcp-tools"
												variant="secondary"
												onClick={() => mcpMutation.mutate(false)}
												disabled={!canManage || mcpMutation.isPending}
												loading={mcpMutation.isPending && mcpMutation.variables === false}
											>
												{t`Turn off agent access`}
											</Button>
										</div>
									) : (
										<Switch
											checked={plugin.mcpToolsEnabled ?? false}
											onCheckedChange={(enabled) => mcpMutation.mutate(enabled)}
											disabled={!canManage || mcpMutation.isPending || !plugin.enabled}
											aria-label={
												(plugin.mcpToolsEnabled ?? false)
													? t`Disable plugin MCP tools`
													: t`Enable plugin MCP tools`
											}
										/>
									)}
								</div>
								{plugin.mcpToolsConsentRequired && (
									<p className="text-sm text-kumo-subtle" role="status">
										{t`These tools have changed since approval. Agent access is off until you approve the updated tools.`}
									</p>
								)}
								{mcpMutation.error && (
									<p className="text-sm text-kumo-danger" role="alert">
										{getMutationError(mcpMutation.error)}
									</p>
								)}
								<ul className="space-y-2">
									{mcpTools.map((tool) => (
										<li key={tool.name} className="rounded-md bg-kumo-tint p-2 text-xs">
											<div className="flex flex-wrap items-center gap-2">
												<code dir="ltr">{tool.mcpName ?? `${plugin.id}__${tool.name}`}</code>
												{tool.destructive && <Badge variant="destructive">{t`Destructive`}</Badge>}
											</div>
											<p className="mt-1 text-kumo-subtle">{tool.description}</p>
											<p className="mt-1 text-kumo-subtle">
												{t`Route: ${tool.route} · Permission: ${tool.permission}`}
											</p>
										</li>
									))}
								</ul>
							</div>
						)}

						{/* Source */}
						{isMarketplace && (
							<div>
								<h4 className="text-xs font-medium text-kumo-subtle uppercase tracking-wider mb-1">
									{t`Source`}
								</h4>
								<span className="text-xs text-kumo-subtle">
									{t`Installed from marketplace (v${plugin.marketplaceVersion || plugin.version})`}
								</span>
							</div>
						)}

						{/* Package */}
						{plugin.package && (
							<div>
								<h4 className="text-xs font-medium text-kumo-subtle uppercase tracking-wider mb-1">
									{t`Package`}
								</h4>
								<code dir="ltr" className="text-xs bg-kumo-tint px-2 py-0.5 rounded">
									{plugin.package}
								</code>
							</div>
						)}

						{/* Timestamps */}
						<div className="grid grid-cols-2 gap-4 text-xs">
							{plugin.installedAt && (
								<div>
									<span className="text-kumo-subtle">{t`Installed:`}</span>{" "}
									<bdi>{formatDate(plugin.installedAt, i18n.locale)}</bdi>
								</div>
							)}
							{plugin.activatedAt && (
								<div>
									<span className="text-kumo-subtle">{t`Last enabled:`}</span>{" "}
									<bdi>{formatDate(plugin.activatedAt, i18n.locale)}</bdi>
								</div>
							)}
							{plugin.deactivatedAt && !plugin.enabled && (
								<div>
									<span className="text-kumo-subtle">{t`Disabled:`}</span>{" "}
									<bdi>{formatDate(plugin.deactivatedAt, i18n.locale)}</bdi>
								</div>
							)}
						</div>

						{/* Uninstall button for any sandboxed source (marketplace + registry). */}
						{canManage && (isMarketplace || isRegistry) && (
							<div className="pt-2 border-t">
								<Button
									variant="ghost"
									className="text-kumo-danger hover:text-kumo-danger"
									onClick={() => setShowUninstallConfirm(true)}
									disabled={uninstallMutation.isPending}
									icon={<Trash />}
								>
									{t`Uninstall`}
								</Button>
							</div>
						)}
					</div>
				)}
			</div>

			{/* Update consent dialog */}
			{showUpdateConsent && updateInfo && (
				<CapabilityConsentDialog
					mode="update"
					pluginName={plugin.name}
					version={isMarketplace ? (marketplaceReviewedVersion ?? undefined) : undefined}
					capabilities={[
						...new Set([
							...plugin.capabilities,
							...(registryEscalation?.capabilityChanges.added ?? []),
							...(marketplaceEscalation?.capabilityChanges.added ?? []),
						]),
					]}
					newCapabilities={
						registryEscalation?.capabilityChanges.added ??
						marketplaceEscalation?.capabilityChanges.added ??
						[]
					}
					newlyPublicRoutes={
						registryEscalation?.routeVisibilityChanges?.newlyPublic ??
						marketplaceEscalation?.routeVisibilityChanges?.newlyPublic ??
						[]
					}
					mcpTools={mcpUpdateTools}
					verification={registryVerification ?? undefined}
					isPending={updateMutation.isPending}
					error={
						updateMutation.error instanceof RegistryUpdateEscalationError ||
						updateMutation.error instanceof MarketplaceUpdateEscalationError ||
						updateMutation.error instanceof PluginMcpConsentRequiredError
							? null
							: getMutationError(updateMutation.error)
					}
					onConfirm={handleUpdateConfirm}
					onCancel={() => {
						setShowUpdateConsent(false);
						setRegistryEscalation(null);
						setMarketplaceEscalation(null);
						setMarketplaceReviewedVersion(null);
						setRegistryVerification(null);
						setMcpUpdateTools([]);
						updateMutation.reset();
					}}
				/>
			)}

			{/* Uninstall confirmation */}
			{showUninstallConfirm && (
				<UninstallConfirmDialog
					pluginName={plugin.name}
					isPending={uninstallMutation.isPending}
					error={uninstallMutation.error}
					onConfirm={(deleteData) => uninstallMutation.mutate(deleteData)}
					onCancel={() => {
						setShowUninstallConfirm(false);
						uninstallMutation.reset();
					}}
				/>
			)}
		</>
	);
}

// ---------------------------------------------------------------------------
// Uninstall confirmation dialog
// ---------------------------------------------------------------------------

interface UninstallConfirmDialogProps {
	pluginName: string;
	isPending: boolean;
	error?: unknown;
	onConfirm: (deleteData: boolean) => void;
	onCancel: () => void;
}

export function UninstallConfirmDialog({
	pluginName,
	isPending,
	error,
	onConfirm,
	onCancel,
}: UninstallConfirmDialogProps) {
	const { t } = useLingui();
	const [deleteData, setDeleteData] = React.useState(false);

	return (
		<ConfirmDialog
			open
			onClose={onCancel}
			title={t`Uninstall ${pluginName}?`}
			description={t`This will remove the plugin and its bundle from your site.`}
			confirmLabel={t`Uninstall`}
			pendingLabel={t`Uninstalling...`}
			isPending={isPending}
			error={error}
			onConfirm={() => onConfirm(deleteData)}
		>
			<Checkbox
				checked={deleteData}
				onCheckedChange={(checked) => setDeleteData(checked)}
				label={t`Also delete plugin storage data`}
			/>
		</ConfirmDialog>
	);
}

export default PluginManager;
