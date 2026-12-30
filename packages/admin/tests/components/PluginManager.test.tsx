import { Toasty } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { userEvent } from "vitest/browser";

import type { PluginInfo, AdminManifest } from "../../src/lib/api";
import type { PluginUpdateInfo } from "../../src/lib/api/marketplace";
import {
	MarketplaceUpdateEscalationError,
	MarketplaceUpdateMcpConsentRequiredError,
} from "../../src/lib/api/marketplace";
import { RegistryUpdateEscalationError } from "../../src/lib/api/registry";
import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.tsx";

// Mock router
vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, params, ...props }: any) => {
			let href = String(to ?? "");
			if (params && typeof params === "object") {
				for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
					const stringified =
						value == null
							? ""
							: typeof value === "string" || typeof value === "number"
								? String(value)
								: "";
					if (key === "_splat") {
						href = href.replace("$", stringified);
					} else {
						href = href.replace(`$${key}`, stringified);
					}
				}
			}
			return (
				<a href={href} {...props}>
					{children}
				</a>
			);
		},
		useNavigate: () => vi.fn(),
	};
});

const mockFetchPlugins = vi.fn<() => Promise<PluginInfo[]>>();
const mockEnablePlugin = vi.fn();
const mockDisablePlugin = vi.fn();

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchPlugins: (...args: unknown[]) => mockFetchPlugins(...(args as [])),
		enablePlugin: (...args: unknown[]) => mockEnablePlugin(...(args as [])),
		disablePlugin: (...args: unknown[]) => mockDisablePlugin(...(args as [])),
	};
});

const mockCheckPluginUpdates = vi.fn<() => Promise<PluginUpdateInfo[]>>();
const mockUpdateMarketplacePlugin = vi.fn<() => Promise<void>>();
const mockUninstallMarketplacePlugin = vi.fn<() => Promise<void>>();
const mockResolveDidToHandle = vi.fn();
const mockUpdateRegistryPlugin = vi.fn<() => Promise<void>>();

vi.mock("../../src/lib/api/marketplace", async () => {
	const actual = await vi.importActual("../../src/lib/api/marketplace");
	return {
		...actual,
		checkPluginUpdates: (...args: unknown[]) => mockCheckPluginUpdates(...(args as [])),
		updateMarketplacePlugin: (...args: unknown[]) => mockUpdateMarketplacePlugin(...(args as [])),
		uninstallMarketplacePlugin: (...args: unknown[]) =>
			mockUninstallMarketplacePlugin(...(args as [])),
	};
});

vi.mock("../../src/lib/api/registry", async () => {
	const actual = await vi.importActual<typeof import("../../src/lib/api/registry")>(
		"../../src/lib/api/registry",
	);
	return {
		...actual,
		resolveDidToHandle: (...args: unknown[]) => mockResolveDidToHandle(...args),
		updateRegistryPlugin: (...args: unknown[]) => mockUpdateRegistryPlugin(...(args as [])),
	};
});

const currentUser = vi.hoisted(() => ({ role: 50 }));

vi.mock("../../src/lib/api/current-user.js", () => ({
	useCurrentUser: () => ({
		data: {
			id: "user-1",
			email: "user@example.com",
			role: currentUser.role,
			permissions: permissionsFor(currentUser.role),
		},
		isLoading: false,
	}),
}));

// Import after mocks
const { PluginManager, UninstallConfirmDialog } =
	await import("../../src/components/PluginManager");

function makePlugin(overrides: Partial<PluginInfo> = {}): PluginInfo {
	return {
		id: "test-plugin",
		name: "Test Plugin",
		version: "1.0.0",
		enabled: true,
		status: "active",
		capabilities: ["hooks"],
		hasAdminPages: false,
		hasDashboardWidgets: false,
		hasHooks: true,
		hasSettings: false,
		...overrides,
	};
}

function makeManifest(overrides: Partial<AdminManifest> = {}): AdminManifest {
	return {
		version: "1.0.0",
		hash: "abc",
		collections: {},
		plugins: {},
		taxonomies: [],
		authMode: "passkey",
		...overrides,
	};
}

function Wrapper({ children, staleTime }: { children: React.ReactNode; staleTime?: number }) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime }, mutations: { retry: false } },
	});
	return (
		<QueryClientProvider client={qc}>
			<Toasty>{children}</Toasty>
		</QueryClientProvider>
	);
}

describe("PluginManager", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		currentUser.role = 50;
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "audit-log",
				name: "Audit Log",
				version: "1.0.0",
				enabled: true,
				hasAdminPages: true,
				capabilities: ["hooks", "pages"],
			}),
			makePlugin({
				id: "seo",
				name: "SEO Helper",
				version: "2.0.0",
				enabled: false,
				status: "inactive",
				hasAdminPages: false,
				capabilities: ["hooks"],
			}),
		]);
		mockEnablePlugin.mockResolvedValue({});
		mockDisablePlugin.mockResolvedValue({});
		mockCheckPluginUpdates.mockResolvedValue([]);
		mockUpdateMarketplacePlugin.mockResolvedValue(undefined);
		mockUninstallMarketplacePlugin.mockResolvedValue(undefined);
		mockResolveDidToHandle.mockResolvedValue({ status: "ok", handle: "example.com" });
		mockUpdateRegistryPlugin.mockResolvedValue(undefined);
	});

	it("displays plugin list with names and versions", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		await expect.element(screen.getByText("v1.0.0")).toBeInTheDocument();
		await expect.element(screen.getByText("SEO Helper")).toBeInTheDocument();
		await expect.element(screen.getByText("v2.0.0")).toBeInTheDocument();
	});

	it.each([
		{ count: 1, label: "1 plugin" },
		{ count: 2, label: "2 plugins" },
	])("shows the plugin count as $label", async ({ count, label }) => {
		mockFetchPlugins.mockResolvedValue(
			Array.from({ length: count }, (_, i) =>
				makePlugin({ id: `plugin-${i}`, name: `Plugin ${i}` }),
			),
		);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText(label, { exact: true })).toBeInTheDocument();
	});

	it("shows the server's MCP tool name before enabling a scoped plugin's tools", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "@acme/calendar",
				name: "Calendar",
				mcpToolsEnabled: false,
				mcpTools: [
					{
						name: "createEvent",
						mcpName: "acme__calendar__createEvent",
						description: "Create a calendar event.",
						route: "events/create",
						permission: "content:create",
						destructive: false,
					},
				],
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await screen.getByRole("button", { name: "Expand details" }).click();
		await expect
			.element(screen.getByText("acme__calendar__createEvent", { exact: true }))
			.toBeVisible();
		await expect
			.element(screen.getByRole("switch", { name: "Enable plugin MCP tools" }))
			.not.toBeChecked();
	});

	it("shows the canonical public name for an installed registry plugin", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "r_abcdefghijklmnop",
				name: "My Gallery",
				source: "registry",
				registryPublisherDid: "did:plc:publisher",
				registrySlug: "my-gallery",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);

		await expect.element(screen.getByText("@example.com/my-gallery")).toBeInTheDocument();
		await expect.element(screen.getByText("Registry")).toBeInTheDocument();
		const publicNameLink = screen.getByRole("link", { name: "@example.com/my-gallery" });
		expect((publicNameLink.element() as HTMLAnchorElement).getAttribute("href")).toBe(
			"/plugins/registry/@example.com/my-gallery",
		);
	});

	it("shows an invalid-handle warning for an installed registry plugin", async () => {
		mockResolveDidToHandle.mockResolvedValue({ status: "invalid" });
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "r_abcdefghijklmnop",
				name: "Editorial Workflow",
				source: "registry",
				registryPublisherDid: "did:plc:publisher",
				registrySlug: "editorial-workflow",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);

		await expect.element(screen.getByText("INVALID HANDLE")).toBeInTheDocument();
		await expect
			.element(screen.getByText("This publisher identity no longer resolves."))
			.toBeInTheDocument();
	});

	it("retries registry updates with the exact public routes and signed record CIDs", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "r_abcdefghijklmnop",
				name: "Editorial Workflow",
				source: "registry",
				version: "1.0.0",
				registryPublisherDid: "did:plc:publisher",
				registrySlug: "editorial-workflow",
			}),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "r_abcdefghijklmnop",
				installed: "1.0.0",
				latest: "2.0.0",
				hasCapabilityChanges: true,
			},
		]);
		mockUpdateRegistryPlugin.mockRejectedValueOnce(
			new RegistryUpdateEscalationError(
				"ROUTE_VISIBILITY_ESCALATION",
				"Review the update",
				{ added: [], removed: [] },
				{ newlyPublic: ["webhook"] },
				{
					profileCid: "profile-cid",
					releaseCid: "release-cid",
					provenance: "verified",
					policy: {
						requireProvenance: true,
						confirmation: "escalation-only",
						approvers: ["did:plc:publisher"],
					},
				},
			),
		);

		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);

		await screen.getByText("Check for updates").click();
		await screen.getByText("Update to v2.0.0").click();
		await vi.waitFor(() => {
			expect(mockUpdateRegistryPlugin).toHaveBeenNthCalledWith(1, "r_abcdefghijklmnop", {});
		});
		await expect.element(screen.getByText("webhook")).toBeInTheDocument();
		const acceptUpdate = screen.getByRole("button", { name: "Accept & Update" });
		await expect.element(acceptUpdate).toBeEnabled();
		acceptUpdate.element().click();

		await vi.waitFor(() => {
			expect(mockUpdateRegistryPlugin).toHaveBeenNthCalledWith(2, "r_abcdefghijklmnop", {
				confirmCapabilityChanges: true,
				acknowledgedPublicRoutes: ["webhook"],
				confirmMcpTools: false,
				acknowledgedProfileCid: "profile-cid",
				acknowledgedReleaseCid: "release-cid",
			});
		});
	});

	it.each([
		{
			source: "registry" as const,
			id: "r_abcdefghijklmnop",
			extra: { registryPublisherDid: "did:plc:publisher", registrySlug: "editorial-workflow" },
		},
		{ source: "marketplace" as const, id: "mp-plugin", extra: {} },
	])("clears the $source update badge once the update succeeds", async ({ source, id, extra }) => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id, name: "Editorial Workflow", source, version: "1.0.0", ...extra }),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{ pluginId: id, installed: "1.0.0", latest: "2.0.0", hasCapabilityChanges: false },
		]);
		const screen = await render(
			<Wrapper staleTime={60_000}>
				<PluginManager />
			</Wrapper>,
		);

		await screen.getByText("Check for updates").click();
		await expect.element(screen.getByText("v2.0.0 available")).toBeInTheDocument();

		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id, name: "Editorial Workflow", source, version: "2.0.0", ...extra }),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{ pluginId: id, installed: "2.0.0", latest: "2.0.0", hasCapabilityChanges: false },
		]);
		await screen.getByText("Update to v2.0.0").click();

		await expect.element(screen.getByText("v2.0.0", { exact: true })).toBeInTheDocument();
		await expect.element(screen.getByText("v2.0.0 available")).not.toBeInTheDocument();
		await expect.element(screen.getByText("Update to v2.0.0")).not.toBeInTheDocument();
	});

	it("enabled plugins show toggle in on state", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		const enableToggle = screen.getByRole("switch", { name: "Disable plugin" });
		await expect.element(enableToggle).toBeInTheDocument();
	});

	it("disabled plugins show toggle in off state", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("SEO Helper")).toBeInTheDocument();
		const disableToggle = screen.getByRole("switch", { name: "Enable plugin" });
		await expect.element(disableToggle).toBeInTheDocument();
	});

	it("pages link shown only for enabled plugins with admin pages", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		const pagesLinks = screen.getByRole("link", { name: "Plugin pages" }).all();
		expect(pagesLinks.length).toBe(1);
	});

	it("pages link points to the plugin root, not a /settings sub-path", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		const pagesLink = screen.getByRole("link", { name: "Plugin pages" });
		await expect.element(pagesLink).toBeInTheDocument();
		const anchor = pagesLink.element() as HTMLAnchorElement;
		// Plugins are not required to expose a `/settings` sub-page; the pages
		// icon should land on the plugin's primary admin page.
		expect(anchor.getAttribute("href")).toMatch(/^\/plugins\/audit-log\/?$/);
	});

	it("settings gear shown only for enabled plugins with a settings schema", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id: "with-settings", name: "With Settings", hasSettings: true }),
			makePlugin({ id: "no-settings", name: "No Settings", hasSettings: false }),
			makePlugin({
				id: "disabled-settings",
				name: "Disabled Settings",
				hasSettings: true,
				enabled: false,
				status: "inactive",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("With Settings")).toBeInTheDocument();
		const settingsLinks = screen.getByRole("link", { name: "Settings" }).all();
		expect(settingsLinks.length).toBe(1);
		const anchor = settingsLinks[0]!.element() as HTMLAnchorElement;
		expect(anchor.getAttribute("href")).toBe("/plugins-manager/with-settings/settings");
	});

	describe("plugin management controls", () => {
		beforeEach(() => {
			mockFetchPlugins.mockResolvedValue([
				makePlugin({
					id: "mp-plugin",
					name: "MP Plugin",
					source: "marketplace",
					version: "1.0.0",
					hasSettings: true,
					mcpToolsEnabled: false,
					mcpTools: [
						{
							name: "sync",
							description: "Sync content",
							route: "sync",
							permission: "content:edit_any",
							destructive: false,
						},
					],
				}),
			]);
			mockCheckPluginUpdates.mockResolvedValue([
				{ pluginId: "mp-plugin", installed: "1.0.0", latest: "2.0.0", hasCapabilityChanges: false },
			]);
		});

		it.each([
			{ role: 50, label: "admins", visible: true },
			{ role: 40, label: "editors", visible: false },
		])("usable by $label: $visible", async ({ role, visible }) => {
			currentUser.role = role;
			const screen = await render(
				<Wrapper>
					<PluginManager />
				</Wrapper>,
			);
			await screen.getByRole("button", { name: "Check for updates" }).click();
			await expect.element(screen.getByText("v2.0.0 available")).toBeInTheDocument();
			await screen.getByRole("button", { name: "Expand details" }).click();
			await expect.element(screen.getByText("Agent access")).toBeInTheDocument();

			const controls = [
				screen.getByRole("button", { name: "Update to v2.0.0" }),
				screen.getByRole("link", { name: "Settings" }),
				screen.getByRole("switch", { name: "Disable plugin", exact: true }),
				screen.getByRole("button", { name: "Uninstall" }),
			];
			for (const control of controls) {
				expect(control.query() !== null, control.selector).toBe(visible);
			}
			const mcpSwitch = screen.getByRole("switch", { name: "Enable plugin MCP tools" });
			await expect.element(mcpSwitch).toBeInTheDocument();
			expect((mcpSwitch.element() as HTMLButtonElement).disabled).toBe(!visible);
		});
	});

	it("expand/collapse shows plugin details", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		const expandButtons = screen.getByRole("button", { name: "Expand details" }).all();
		expect(expandButtons.length).toBeGreaterThan(0);
		await expandButtons[0]!.click();
		await expect.element(screen.getByText("Capabilities")).toBeInTheDocument();
		await vi.waitFor(() => {
			const badges = document.querySelectorAll(".inline-flex.items-center.rounded-md.bg-kumo-tint");
			expect(badges.length).toBeGreaterThanOrEqual(2);
		});
	});

	it("empty state links to plugin installation docs when the sandbox is disabled", async () => {
		mockFetchPlugins.mockResolvedValue([]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("No plugins configured")).toBeInTheDocument();
		const docsLink = screen.getByRole("link", { name: /documentation/ });
		await expect.element(docsLink).toBeInTheDocument();
		expect((docsLink.element() as HTMLAnchorElement).href).toBe(
			"https://docs.emdashcms.com/plugins/installing/",
		);
	});

	// -----------------------------------------------------------------------
	// Discovery and legacy marketplace lifecycle
	// -----------------------------------------------------------------------

	it("shows one registry discovery path while a legacy marketplace plugin remains manageable", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "legacy-plugin",
				name: "Legacy Plugin",
				source: "marketplace",
				version: "1.0.0",
				marketplaceVersion: "1.0.0",
			}),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "legacy-plugin",
				installed: "1.0.0",
				latest: "1.1.0",
				hasCapabilityChanges: false,
			},
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager
					manifest={makeManifest({
						marketplace: true,
						registry: { aggregatorUrl: "https://registry.emdashcms.com" },
					})}
				/>
			</Wrapper>,
		);
		await expect.element(screen.getByText("Legacy Plugin")).toBeInTheDocument();

		const catalogLinks = [...document.querySelectorAll("a")].filter((link) =>
			["Registry", "Marketplace"].includes(link.textContent?.trim() ?? ""),
		);
		expect(catalogLinks.map((link) => link.textContent?.trim())).toEqual(["Registry"]);

		await screen.getByText("Check for updates").click();
		await expect.element(screen.getByText("Update to v1.1.0")).toBeInTheDocument();

		await screen.getByRole("button", { name: "Expand details" }).click();
		await expect.element(screen.getByText("Uninstall")).toBeInTheDocument();
	});

	it("hides catalog links when no registry is configured", async () => {
		const screen = await render(
			<Wrapper>
				<PluginManager manifest={makeManifest()} />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();
		await expect.element(screen.getByText("Registry")).not.toBeInTheDocument();
		await expect.element(screen.getByText("Marketplace")).not.toBeInTheDocument();
	});

	it("shows Marketplace badge on marketplace-installed plugins", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "Marketplace Plugin",
				source: "marketplace",
				marketplaceVersion: "1.2.0",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Marketplace Plugin")).toBeInTheDocument();
		// Look for the "Marketplace" badge
		const badges = screen.getByText("Marketplace").all();
		// At least one should be the source badge on the card (not the nav link)
		expect(badges.length).toBeGreaterThanOrEqual(1);
	});

	it("shows 'Check for updates' button when marketplace plugins exist", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "MP Plugin",
				source: "marketplace",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Check for updates")).toBeInTheDocument();
	});

	it("preflights marketplace updates before showing the exact authority changes", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "MP Plugin",
				source: "marketplace",
				version: "1.0.0",
			}),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "mp-plugin",
				installed: "1.0.0",
				latest: "2.0.0",
				hasCapabilityChanges: true,
			},
		]);
		mockUpdateMarketplacePlugin.mockRejectedValueOnce(
			new MarketplaceUpdateEscalationError(
				"ROUTE_VISIBILITY_ESCALATION",
				"Review the update",
				{
					added: ["media:bytes:read", "media:metadata:write", "network:request"],
					removed: [],
				},
				{ newlyPublic: ["webhook"] },
				[
					{
						name: "sync",
						description: "Sync content",
						route: "sync",
						permission: "content:write",
						destructive: false,
					},
				],
			),
		);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);

		await screen.getByText("Check for updates").click();
		const updateButton = screen.getByText("Update to v2.0.0");
		await expect.element(updateButton).toBeInTheDocument();
		await updateButton.click();

		await vi.waitFor(() => {
			expect(mockUpdateMarketplacePlugin).toHaveBeenNthCalledWith(1, "mp-plugin", {
				version: "2.0.0",
			});
		});
		await expect.element(screen.getByText("Read media file contents")).toBeInTheDocument();
		await expect
			.element(screen.getByText("Edit media alt text, captions, and focal points"))
			.toBeInTheDocument();
		await expect
			.element(screen.getByText("Connect to network hosts and load external plugin admin images"))
			.toBeInTheDocument();
		await expect.element(screen.getByText("webhook")).toBeInTheDocument();
		await expect.element(screen.getByText("sync", { exact: true })).toBeInTheDocument();

		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "mp-plugin",
				installed: "1.0.0",
				latest: "3.0.0",
				hasCapabilityChanges: true,
			},
		]);
		screen.getByText("Check for updates").element().click();
		await expect.element(screen.getByText("Update to v3.0.0")).toBeInTheDocument();
		await expect.element(screen.getByText("2.0.0", { exact: true })).toBeInTheDocument();
		const acceptUpdate = screen.getByRole("button", { name: "Accept & Update" });
		await expect.element(acceptUpdate).toBeEnabled();
		acceptUpdate.element().click();

		await vi.waitFor(() => {
			expect(mockUpdateMarketplacePlugin).toHaveBeenNthCalledWith(2, "mp-plugin", {
				version: "2.0.0",
				confirmCapabilityChanges: true,
				acknowledgedPublicRoutes: ["webhook"],
				confirmMcpTools: true,
			});
		});
		await expect.element(screen.getByText("MP Plugin updated to v2.0.0")).toBeInTheDocument();
		await expect.element(screen.getByText("MP Plugin updated to v3.0.0")).not.toBeInTheDocument();
	});

	it("shows MCP-only update consent without an inline failure", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id: "mp-plugin", name: "MP Plugin", source: "marketplace" }),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "mp-plugin",
				installed: "1.0.0",
				latest: "2.0.0",
				hasCapabilityChanges: false,
			},
		]);
		mockUpdateMarketplacePlugin.mockRejectedValueOnce(
			new MarketplaceUpdateMcpConsentRequiredError(
				[
					{
						name: "sync",
						description: "Sync content",
						route: "sync",
						permission: "content:write",
						destructive: false,
					},
				],
				{ added: [], removed: [] },
			),
		);

		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await screen.getByText("Check for updates").click();
		await screen.getByText("Update to v2.0.0").click();

		await expect.element(screen.getByText("sync", { exact: true })).toBeInTheDocument();
		await expect
			.element(screen.getByText("Plugin MCP tools require explicit consent"))
			.not.toBeInTheDocument();
	});

	it("reports marketplace preflight failures", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id: "mp-plugin", name: "MP Plugin", source: "marketplace" }),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "mp-plugin",
				installed: "1.0.0",
				latest: "2.0.0",
				hasCapabilityChanges: false,
			},
		]);
		mockUpdateMarketplacePlugin.mockRejectedValueOnce(new Error("Marketplace unavailable"));

		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await screen.getByText("Check for updates").click();
		await screen.getByText("Update to v2.0.0").click();

		await expect.element(screen.getByText("Failed to update plugin")).toBeInTheDocument();
		await expect.element(screen.getByText("Marketplace unavailable")).toBeInTheDocument();
	});

	it("reports a failed Accept & Update once, inside the consent dialog", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id: "mp-plugin", name: "MP Plugin", source: "marketplace" }),
		]);
		mockCheckPluginUpdates.mockResolvedValue([
			{
				pluginId: "mp-plugin",
				installed: "1.0.0",
				latest: "2.0.0",
				hasCapabilityChanges: true,
			},
		]);
		mockUpdateMarketplacePlugin
			.mockRejectedValueOnce(
				new MarketplaceUpdateEscalationError("CAPABILITY_ESCALATION", "Review the update", {
					added: ["network:request"],
					removed: [],
				}),
			)
			.mockRejectedValueOnce(new Error("Marketplace unavailable"));

		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await screen.getByText("Check for updates").click();
		await screen.getByText("Update to v2.0.0").click();
		const dialog = screen.getByRole("dialog", { name: "Review New Permissions" });
		await expect.element(dialog).toBeVisible();
		dialog.getByRole("button", { name: "Accept & Update" }).element().click();

		await expect.element(dialog.getByRole("alert")).toHaveTextContent("Marketplace unavailable");
		expect(screen.getByText("Failed to update plugin").query()).toBeNull();
	});

	it("hides 'Check for updates' button when no marketplace plugins", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({ id: "config-plugin", name: "Config Plugin", source: "config" }),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("Config Plugin")).toBeInTheDocument();
		const checkBtn = screen.getByText("Check for updates");
		await expect.element(checkBtn).not.toBeInTheDocument();
	});

	it("shows marketplace source in expanded details", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "MP Plugin",
				source: "marketplace",
				marketplaceVersion: "1.5.0",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("MP Plugin")).toBeInTheDocument();
		// Expand
		const expandBtn = screen.getByRole("button", { name: "Expand details" });
		await expandBtn.click();
		await expect
			.element(screen.getByText("Installed from marketplace (v1.5.0)"))
			.toBeInTheDocument();
	});

	it("shows uninstall button for marketplace plugins in expanded details", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "MP Plugin",
				source: "marketplace",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("MP Plugin")).toBeInTheDocument();
		// Expand
		const expandBtn = screen.getByRole("button", { name: "Expand details" });
		await expandBtn.click();
		await expect.element(screen.getByText("Uninstall")).toBeInTheDocument();
	});

	it("uninstall button opens confirmation dialog", async () => {
		mockFetchPlugins.mockResolvedValue([
			makePlugin({
				id: "mp-plugin",
				name: "MP Plugin",
				source: "marketplace",
			}),
		]);
		const screen = await render(
			<Wrapper>
				<PluginManager />
			</Wrapper>,
		);
		await expect.element(screen.getByText("MP Plugin")).toBeInTheDocument();
		const expandBtn = screen.getByRole("button", { name: "Expand details" });
		await expandBtn.click();
		await screen.getByText("Uninstall").click();
		// Confirm dialog
		await expect.element(screen.getByText("Uninstall MP Plugin?")).toBeInTheDocument();
		await expect
			.element(screen.getByText("This will remove the plugin and its bundle from your site."))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Also delete plugin storage data")).toBeInTheDocument();
	});

	it("empty state links to the registry when the sandbox is enabled", async () => {
		mockFetchPlugins.mockResolvedValue([]);
		const screen = await render(
			<Wrapper>
				<PluginManager
					manifest={makeManifest({
						sandboxEnabled: true,
						registry: { aggregatorUrl: "https://registry.emdashcms.com" },
					})}
				/>
			</Wrapper>,
		);
		await expect.element(screen.getByText("No plugins configured")).toBeInTheDocument();
		await expect.element(screen.getByText("registry", { exact: true })).toBeInTheDocument();
	});

	it("empty state links to docs when the registry is browse-only", async () => {
		mockFetchPlugins.mockResolvedValue([]);
		const screen = await render(
			<Wrapper>
				<PluginManager
					manifest={makeManifest({
						registry: { aggregatorUrl: "https://registry.emdashcms.com" },
					})}
				/>
			</Wrapper>,
		);
		await expect.element(screen.getByRole("link", { name: /documentation/ })).toBeInTheDocument();
		await expect.element(screen.getByText("registry", { exact: true })).not.toBeInTheDocument();
	});
});

describe("UninstallConfirmDialog", () => {
	it("uninstalls once on a double press", async () => {
		const onConfirm = vi.fn();
		const screen = await render(
			<UninstallConfirmDialog
				pluginName="Gallery"
				isPending={false}
				onConfirm={onConfirm}
				onCancel={vi.fn()}
			/>,
		);

		const uninstall = screen.getByRole("button", { name: "Uninstall", exact: true });
		await expect.element(uninstall).toBeEnabled();
		uninstall.element().click();
		uninstall.element().click();
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onConfirm).toHaveBeenCalledWith(false);
	});

	it("opens on Cancel, so Enter keeps the plugin", async () => {
		const onConfirm = vi.fn();
		const onCancel = vi.fn();
		const screen = await render(
			<UninstallConfirmDialog
				pluginName="Gallery"
				isPending={false}
				onConfirm={onConfirm}
				onCancel={onCancel}
			/>,
		);

		await expect.element(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
		expect(onConfirm).not.toHaveBeenCalled();
	});
});
