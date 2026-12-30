/**
 * Admin Command Palette
 *
 * Quick navigation and search across the admin interface.
 * Opens with Cmd+K (Mac) or Ctrl+K (Windows/Linux).
 */

import { CommandPalette } from "@cloudflare/kumo";
import { isSafePluginPagePath, normalizePluginPagePath } from "@emdash-cms/blocks";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui as useLinguiContext } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { ArrowsLeftRight, Gear, Users, MagnifyingGlass } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { useHotkeys } from "react-hotkeys-hook";

import { apiPath, withQuery } from "../api-path.js";
import { apiFetch, type AdminManifest } from "../lib/api/client.js";
import { useCan } from "../lib/permissions";
import { ADMIN_NAV_ICONS, getCollectionNavIcon, resolveNavIcon } from "./admin-navigation-icons.js";
import {
	declaredLabelTranslator,
	resolvePluginPageLabel,
	visibleCollectionEntries,
} from "./Sidebar.js";

/** Subset of manifest fields used by the palette (matches `Shell` props shape). */
type CommandPaletteManifest = {
	collections: Record<
		string,
		{ label: string; labelSingular?: string; icon?: string; hidden?: boolean }
	>;
	plugins: AdminManifest["plugins"];
	admin?: { hiddenNavItems?: string[] };
};

// Regex for replacing route params like $collection with actual values
const ROUTE_PARAM_REGEX = /\$(\w+)/g;

// Debounce delay for content search (ms)
const SEARCH_DEBOUNCE_MS = 300;

// Detect macOS for keyboard shortcut display
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

/**
 * Custom hook for debouncing a value
 */
function useDebouncedValue<T>(value: T, delay: number): T {
	const [debouncedValue, setDebouncedValue] = React.useState(value);

	React.useEffect(() => {
		const timer = setTimeout(() => {
			setDebouncedValue(value);
		}, delay);

		return () => {
			clearTimeout(timer);
		};
	}, [value, delay]);

	return debouncedValue;
}

interface SearchResult {
	id: string;
	collection: string;
	title: string;
	slug: string;
	status: string;
}

interface SearchResponse {
	items: SearchResult[];
	total: number;
}

interface NavItem {
	id: string;
	title: string | MessageDescriptor;
	to: string;
	params?: Record<string, string>;
	icon: React.ElementType;
	/** Permission required to see this item; with several names, any one is enough. */
	permission?: string | string[];
	keywords?: string[];
}

interface ResultGroup {
	id: string;
	label: MessageDescriptor;
	items: ResultItem[];
}

interface ResultItem {
	id: string;
	title: string;
	to: string;
	params?: Record<string, string>;
	icon?: React.ReactNode;
	description?: string;
	collection?: string;
}

interface AdminCommandPaletteProps {
	manifest: CommandPaletteManifest;
}

async function searchContent(query: string): Promise<SearchResponse> {
	if (!query || query.length < 2) {
		return { items: [], total: 0 };
	}
	const response = await apiFetch(withQuery(apiPath`/_emdash/api/search`, { q: query, limit: 10 }));
	if (!response.ok) {
		return { items: [], total: 0 };
	}
	const body = (await response.json()) as { data: SearchResponse };
	return body.data;
}

export function buildNavItems(
	manifest: CommandPaletteManifest,
	can: (permission: string) => boolean,
	translateLabel: (id: string) => string,
): NavItem[] {
	const items: NavItem[] = [
		{
			id: "dashboard",
			title: msg`Dashboard`,
			to: "/",
			icon: ADMIN_NAV_ICONS.dashboard,
			keywords: ["home", "overview"],
		},
		{
			id: "calendar",
			title: msg`Calendar`,
			to: "/calendar",
			icon: ADMIN_NAV_ICONS.calendar,
			permission: "content:read_drafts",
			keywords: ["schedule", "scheduled", "publishing", "agenda"],
		},
	];

	// Add collection links
	for (const [name, config] of visibleCollectionEntries(manifest.collections)) {
		items.push({
			id: `collection-${name}`,
			title: config.label,
			to: "/content/$collection",
			params: { collection: name },
			icon: getCollectionNavIcon(name, config.icon),
			keywords: ["content", name],
		});
	}

	// Add core admin links
	items.push(
		{
			id: "media",
			title: msg`Media Library`,
			to: "/media",
			icon: ADMIN_NAV_ICONS.media,
			keywords: ["images", "files", "uploads"],
		},
		{
			id: "menus",
			title: msg`Menus`,
			to: "/menus",
			icon: ADMIN_NAV_ICONS.menus,
			permission: "menus:manage",
			keywords: ["navigation"],
		},
		{
			id: "widgets",
			title: msg`Widgets`,
			to: "/widgets",
			icon: ADMIN_NAV_ICONS.widgets,
			permission: "widgets:manage",
			keywords: ["sidebar", "footer"],
		},
		{
			id: "sections",
			title: msg`Sections`,
			to: "/sections",
			icon: ADMIN_NAV_ICONS.sections,
			permission: "sections:manage",
			keywords: ["page builder", "blocks"],
		},
		{
			id: "content-types",
			title: msg`Content Types`,
			to: "/content-types",
			icon: ADMIN_NAV_ICONS.contentTypes,
			permission: "schema:manage",
			keywords: ["schema", "collections"],
		},
		{
			id: "categories",
			title: msg`Categories`,
			to: "/taxonomies/$taxonomy",
			params: { taxonomy: "category" },
			icon: ADMIN_NAV_ICONS.taxonomy,
			permission: "taxonomies:manage",
			keywords: ["taxonomy"],
		},
		{
			id: "tags",
			title: msg`Tags`,
			to: "/taxonomies/$taxonomy",
			params: { taxonomy: "tag" },
			icon: ADMIN_NAV_ICONS.tags,
			permission: "taxonomies:manage",
			keywords: ["taxonomy"],
		},
		{
			id: "users",
			title: msg`Users`,
			to: "/users",
			icon: Users,
			permission: "users:read",
			keywords: ["accounts", "team"],
		},
		{
			id: "plugins",
			title: msg`Plugins`,
			to: "/plugins-manager",
			icon: ADMIN_NAV_ICONS.plugins,
			permission: "plugins:manage",
			keywords: ["extensions", "add-ons"],
		},
		{
			id: "import",
			title: msg`Import`,
			to: "/import/wordpress",
			icon: ADMIN_NAV_ICONS.import,
			permission: "import:execute",
			keywords: ["wordpress", "migrate"],
		},
		{
			id: "settings",
			title: msg`Settings`,
			to: "/settings",
			icon: Gear,
			permission: "settings:manage",
			keywords: ["configuration", "preferences"],
		},
		{
			id: "transfer",
			title: msg`Site Transfer`,
			to: "/settings/transfer",
			icon: ArrowsLeftRight,
			permission: ["transfer:export", "transfer:import"],
			keywords: ["export", "import", "migrate", "move", "package"],
		},
		{
			id: "security",
			title: msg`Security Settings`,
			to: "/settings/security",
			icon: Gear,
			permission: "settings:manage",
			keywords: ["passkeys", "authentication"],
		},
	);

	// Add plugin pages
	for (const [pluginId, config] of Object.entries(manifest.plugins)) {
		if (config.enabled === false) continue;
		if (config.adminPages && config.adminPages.length > 0) {
			for (const page of config.adminPages) {
				if (!isSafePluginPagePath(page.path)) continue;
				// Plugin page labels are translated only when the catalog has
				// an entry for them; otherwise they render as declared.
				const label = resolvePluginPageLabel(page.label, pluginId, translateLabel);

				items.push({
					id: `plugin-${pluginId}-${page.path}`,
					title: label,
					to: `/plugins/${pluginId}${normalizePluginPagePath(page.path)}`,
					icon: resolveNavIcon(page.icon),
					keywords: ["plugin", pluginId],
				});
			}
		}
	}

	const hidden = manifest.admin?.hiddenNavItems ?? [];
	return items.filter(
		(item) => (!item.permission || [item.permission].flat().some(can)) && !hidden.includes(item.id),
	);
}

function filterNavItems(
	items: NavItem[],
	query: string,
	translate: (d: MessageDescriptor) => string,
): NavItem[] {
	if (!query) return items;
	const lowerQuery = query.toLowerCase();
	return items.filter((item) => {
		const titleStr = typeof item.title === "string" ? item.title : translate(item.title);
		const titleMatch = titleStr.toLowerCase().includes(lowerQuery);
		const keywordMatch = item.keywords?.some((k) => k.toLowerCase().includes(lowerQuery));
		return titleMatch || keywordMatch;
	});
}

export function AdminCommandPalette({ manifest }: AdminCommandPaletteProps) {
	const { t } = useLingui();
	// The runtime hook (the macro useLingui() omits `_`): `_` translates the
	// dynamic plugin labels, and both it and `i18n.locale` invalidate the
	// nav-items memo below. `i18n.locale` is the documented signal for locale
	// switches; the `_` rebind covers catalog merges that arrive without a
	// locale change (plugins load their catalogs asynchronously).
	const { _: translateDynamic, i18n } = useLinguiContext();
	const [open, setOpen] = React.useState(false);
	const [query, setQuery] = React.useState("");
	const navigate = useNavigate();

	// Debounce the search query to avoid flickering on every keystroke
	const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);

	const { can } = useCan();

	// Search content when debounced query is long enough
	const { data: searchResults, isFetching: isSearching } = useQuery({
		queryKey: ["command-palette-search", debouncedQuery],
		queryFn: () => searchContent(debouncedQuery),
		enabled: debouncedQuery.length >= 2,
		staleTime: 30 * 1000,
	});

	// Show loading while waiting for debounce or API response
	const isWaitingForDebounce = query.length >= 2 && query !== debouncedQuery;
	const isPendingSearch = isWaitingForDebounce || isSearching;

	// Build navigation items
	const allNavItems = React.useMemo(
		() => buildNavItems(manifest, can, declaredLabelTranslator(i18n, translateDynamic)),
		[manifest, can, translateDynamic, i18n, i18n.locale],
	);

	// Filter nav items based on query
	const filteredNavItems = React.useMemo(
		() => filterNavItems(allNavItems, query, t),
		[allNavItems, query, t],
	);

	// Build result groups
	const resultGroups = React.useMemo((): ResultGroup[] => {
		const groups: ResultGroup[] = [];

		// Navigation group
		if (filteredNavItems.length > 0) {
			groups.push({
				id: "navigation",
				label: msg`Navigation`,
				items: filteredNavItems.map((item) => ({
					id: item.id,
					title: typeof item.title === "string" ? item.title : t(item.title),
					to: item.to,
					params: item.params,
					icon: (
						<React.Suspense
							fallback={<ADMIN_NAV_ICONS.plugins className="h-4 w-4" aria-hidden="true" />}
						>
							<item.icon className="h-4 w-4" />
						</React.Suspense>
					),
				})),
			});
		}

		// Content search results
		if (searchResults?.items && searchResults.items.length > 0) {
			const contentItems = searchResults.items.map((result) => {
				const collectionConfig = manifest.collections[result.collection];
				const collectionLabel = collectionConfig?.label ?? result.collection;

				return {
					id: `content-${result.id}`,
					title: result.title || result.slug,
					to: "/content/$collection/$id",
					params: { collection: result.collection, id: result.id },
					icon: React.createElement(getCollectionNavIcon(result.collection), {
						className: "h-4 w-4",
					}),
					description: collectionLabel,
					collection: result.collection,
				};
			});

			groups.push({
				id: "content",
				label: msg`Content`,
				items: contentItems,
			});
		}

		return groups;
	}, [filteredNavItems, searchResults, manifest.collections, t]);

	// Keyboard shortcut to open (Cmd+K / Ctrl+K)
	useHotkeys("mod+k", (e) => {
		e.preventDefault();
		setOpen(true);
	});

	// Reset query when closing
	React.useEffect(() => {
		if (!open) {
			setQuery("");
		}
	}, [open]);

	const handleSelect = React.useCallback(
		(item: ResultItem, options: { newTab: boolean }) => {
			setOpen(false);
			if (options.newTab) {
				// Build the full URL for new tab
				const path = item.params
					? item.to.replace(ROUTE_PARAM_REGEX, (_, key) => item.params?.[key] ?? "")
					: item.to;
				window.open(`/_emdash/admin${path}`, "_blank");
			} else {
				// Navigate within the app
				void navigate({
					to: item.to as "/",
					params: item.params,
				});
			}
		},
		[navigate],
	);

	const handleItemClick = React.useCallback(
		(item: ResultItem, e: React.MouseEvent) => {
			handleSelect(item, { newTab: e.metaKey || e.ctrlKey });
		},
		[handleSelect],
	);

	return (
		<CommandPalette.Root
			open={open}
			onOpenChange={setOpen}
			items={resultGroups}
			value={query}
			onValueChange={setQuery}
			itemToStringValue={(group) => t(group.label)}
			onSelect={handleSelect}
			getSelectableItems={(groups) => groups.flatMap((g) => g.items)}
		>
			<CommandPalette.Input
				placeholder={t`Search pages and content...`}
				leading={<MagnifyingGlass className="h-4 w-4 text-kumo-subtle" weight="bold" />}
			/>
			<CommandPalette.List>
				{isPendingSearch ? (
					<CommandPalette.Loading />
				) : (
					<>
						<CommandPalette.Results>
							{(group: ResultGroup) => (
								<CommandPalette.Group key={group.id} items={group.items}>
									<CommandPalette.GroupLabel>{t(group.label)}</CommandPalette.GroupLabel>
									<CommandPalette.Items>
										{(item: ResultItem) => (
											<CommandPalette.ResultItem
												key={item.id}
												value={item}
												title={item.title}
												description={item.description}
												icon={item.icon}
												onClick={(e: React.MouseEvent) => handleItemClick(item, e)}
											/>
										)}
									</CommandPalette.Items>
								</CommandPalette.Group>
							)}
						</CommandPalette.Results>
						<CommandPalette.Empty>{t`No results found`}</CommandPalette.Empty>
					</>
				)}
			</CommandPalette.List>
			<CommandPalette.Footer>
				<div className="flex items-center gap-4 text-kumo-subtle">
					<span className="flex items-center gap-1">
						<kbd className="rounded bg-kumo-control px-1.5 py-0.5 text-xs">Enter</kbd>
						<span>{t`to select`}</span>
					</span>
					<span className="flex items-center gap-1">
						<kbd className="rounded bg-kumo-control px-1.5 py-0.5 text-xs">
							{IS_MAC ? "Cmd" : "Ctrl"}+Enter
						</kbd>
						<span>{t`new tab`}</span>
					</span>
					<span className="flex items-center gap-1">
						<kbd className="rounded bg-kumo-control px-1.5 py-0.5 text-xs">Esc</kbd>
						<span>{t`to close`}</span>
					</span>
				</div>
			</CommandPalette.Footer>
		</CommandPalette.Root>
	);
}
