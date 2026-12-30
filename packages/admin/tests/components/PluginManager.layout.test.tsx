import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../dist/styles.css";
import type { PluginInfo } from "../../src/lib/api/index.js";
import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.js";

const mockFetchPlugins = vi.fn<() => Promise<PluginInfo[]>>();

vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual("@tanstack/react-router")),
	Link: ({ children, to, params: _params, ...props }: any) => (
		<a href={String(to ?? "")} {...props}>
			{children}
		</a>
	),
}));

vi.mock("../../src/lib/api/index.js", async () => ({
	...(await vi.importActual("../../src/lib/api/index.js")),
	fetchPlugins: () => mockFetchPlugins(),
}));

vi.mock("../../src/lib/api/current-user.js", () => ({
	useCurrentUser: () => ({ data: { id: "admin", role: 50, permissions: permissionsFor(50) } }),
}));

const { PluginManager } = await import("../../src/components/PluginManager.js");

describe("PluginManager layout", () => {
	it.each([
		["a phone", "config", 390],
		["a desktop", "config", 1440],
		["a phone", "marketplace", 390],
		["a desktop", "marketplace", 1440],
	] as const)(
		"keeps the plugin list in place on %s when %s plugins load",
		async (_device, source, width) => {
			await page.viewport(width, 900);
			let resolvePlugins!: (plugins: PluginInfo[]) => void;
			mockFetchPlugins.mockReturnValue(
				new Promise((resolve) => {
					resolvePlugins = resolve;
				}),
			);
			const screen = await render(
				<Toasty>
					<div style={{ width, padding: 24, boxSizing: "border-box" }}>
						<PluginManager />
					</div>
				</Toasty>,
			);
			const body = () =>
				screen.getByRole("heading", { level: 1, name: "Plugins" }).element().closest(".space-y-6")!
					.children[1]!;
			await expect.element(screen.getByText("Loading plugins...")).toBeInTheDocument();
			const loadingTop = body().getBoundingClientRect().top;

			resolvePlugins([
				{
					id: "audit-log",
					name: "Audit Log",
					version: "1.0.0",
					enabled: true,
					status: "active",
					capabilities: ["hooks"],
					hasAdminPages: false,
					hasDashboardWidgets: false,
					hasHooks: true,
					hasSettings: false,
					source,
				},
			]);
			await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();

			expect(body().getBoundingClientRect().top).toBe(loadingTop);
		},
	);
});
