import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../dist/styles.css";
import type { PluginInfo } from "../../src/lib/api";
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

vi.mock("../../src/lib/api", async () => ({
	...(await vi.importActual("../../src/lib/api")),
	fetchPlugins: () => mockFetchPlugins(),
}));

vi.mock("../../src/lib/api/current-user.js", () => ({
	useCurrentUser: () => ({ data: { id: "admin", role: 50 } }),
}));

const { PluginManager } = await import("../../src/components/PluginManager");

describe("PluginManager layout", () => {
	it.each([
		["a phone", 390],
		["a desktop", 1440],
	])("keeps the plugin list in place on %s when plugins load", async (_device, width) => {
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
			},
		]);
		await expect.element(screen.getByText("Audit Log")).toBeInTheDocument();

		expect(body().getBoundingClientRect().top).toBe(loadingTop);
	});
});
