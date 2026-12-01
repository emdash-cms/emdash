import { onlineManager } from "@tanstack/react-query";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../dist/styles.css";
import type { AdminManifest } from "../../src/lib/api";
import type { DashboardStats } from "../../src/lib/api/dashboard";
import { PluginAdminProvider } from "../../src/lib/plugin-context";
import { render } from "../utils/render.js";

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, params: _params, search: _search, ...props }: any) => (
			<a href={String(to ?? "")} {...props}>
				{children}
			</a>
		),
	};
});

const mockFetchDashboardStats = vi.fn<() => Promise<DashboardStats>>();
const mockCurrentRole = vi.fn(() => 50);

vi.mock("../../src/lib/api/dashboard", async () => ({
	...(await vi.importActual("../../src/lib/api/dashboard")),
	fetchDashboardStats: () => mockFetchDashboardStats(),
}));

vi.mock("../../src/lib/api/current-user", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/lib/api/current-user")>()),
	useCurrentUser: () => ({ data: { role: mockCurrentRole() } }),
}));

const { Dashboard } = await import("../../src/components/Dashboard");

const manifest: AdminManifest = {
	version: "1.0.0",
	hash: "test",
	authMode: "passkey",
	collections: {
		case_studies: {
			label: "Customer Success Stories, Case Studies & Partner Spotlights (2015–2025)",
			labelSingular: "Customer Success Story",
			supports: [],
			hasSeo: false,
			fields: {},
		},
	},
	plugins: {},
};

const longTitle =
	"How We Migrated 1,284 WordPress Sites to EmDash Without Losing a Single Comment, Redirect, or Custom Field";

describe("Dashboard layout", () => {
	afterEach(() => {
		mockCurrentRole.mockReturnValue(50);
	});

	it.each([
		{ width: 390, role: 50, scheduled: 0, missingCounts: false },
		{ width: 900, role: 50, scheduled: 0, missingCounts: false },
		{ width: 1440, role: 50, scheduled: 0, missingCounts: false },
		{ width: 390, role: 10, scheduled: 0, missingCounts: false },
		{ width: 390, role: 20, scheduled: 0, missingCounts: false },
		{ width: 390, role: 50, scheduled: 1, missingCounts: false },
		{ width: 390, role: 50, scheduled: 0, missingCounts: true },
	])(
		"reserves metric height at $width px for role $role with $scheduled scheduled and missing counts $missingCounts",
		async ({ width, role, scheduled, missingCounts }) => {
			await page.viewport(width, 844);
			mockCurrentRole.mockReturnValue(role);
			const stats = Promise.withResolvers<DashboardStats>();
			mockFetchDashboardStats.mockReturnValue(stats.promise);
			const screen = await render(<Dashboard manifest={manifest} />);
			const card = screen.getByRole("heading", { name: "Overview", exact: true }).element()
				.parentElement!.parentElement!;
			const recentHeading = screen.getByRole("heading", { name: "Recent Activity", exact: true });
			const loadingHeight = card.getBoundingClientRect().height;
			const loadingRecentTop = recentHeading.element().getBoundingClientRect().top;
			expect(screen.container.querySelectorAll("[data-testid='dashboard-metric']")).toHaveLength(0);

			stats.resolve({
				collections: [
					{
						slug: "case_studies",
						label: "Case studies",
						total: 1 + scheduled,
						published: 1,
						draft: 0,
						scheduled,
					},
				],
				mediaCount: missingCounts ? undefined : 1,
				userCount: role === 50 && !missingCounts ? 1 : undefined,
				recentItems: [],
			});
			await expect.element(screen.getByTestId("dashboard-metric-value").first()).toBeVisible();
			if (missingCounts) {
				expect(screen.getByTestId("dashboard-metric").elements()).toHaveLength(2);
			}
			expect(card.getBoundingClientRect().height).toBeCloseTo(loadingHeight, 0);
			expect(recentHeading.element().getBoundingClientRect().top).toBeCloseTo(loadingRecentTop, 0);
		},
	);

	it.each([390, 1440])("places Content after the activity list settles at %ipx", async (width) => {
		await page.viewport(width, 844);
		const stats = Promise.withResolvers<DashboardStats>();
		mockFetchDashboardStats.mockReturnValue(stats.promise);
		const screen = await render(<Dashboard manifest={manifest} />);
		const content = screen.getByText("Content", { exact: true });
		let loadingTop: number | undefined;
		if (width === 390) {
			await expect.element(content).not.toBeVisible();
		} else {
			await expect.element(content).toBeVisible();
			loadingTop = content.element().getBoundingClientRect().top;
		}

		stats.resolve({
			collections: [],
			mediaCount: 1,
			userCount: 1,
			recentItems: [
				{
					id: "1",
					collection: "case_studies",
					collectionLabel: "Case studies",
					title: "Example activity",
					slug: "example-activity",
					status: "published",
					updatedAt: "2026-01-01T00:00:00Z",
					authorId: null,
				},
			],
		});
		const activity = screen.getByText("Example activity", { exact: true });
		await expect.element(activity).toBeVisible();
		await expect.element(content).toBeVisible();
		const loadedTop = content.element().getBoundingClientRect().top;
		if (loadingTop === undefined) {
			expect(loadedTop).toBeGreaterThan(activity.element().getBoundingClientRect().bottom);
		} else {
			expect(loadedTop).toBeCloseTo(loadingTop, 0);
		}
	});

	it("keeps mobile Content hidden until a paused initial dashboard request finishes", async () => {
		await page.viewport(390, 844);
		const stats = Promise.withResolvers<DashboardStats>();
		const fetchStats = vi.fn(() => stats.promise);
		mockFetchDashboardStats.mockImplementation(fetchStats);
		try {
			onlineManager.setOnline(false);
			const screen = await render(<Dashboard manifest={manifest} />);
			const content = screen.getByText("Content", { exact: true });
			expect(fetchStats).not.toHaveBeenCalled();
			await expect.element(content).not.toBeVisible();

			onlineManager.setOnline(true);
			await vi.waitFor(() => expect(fetchStats).toHaveBeenCalledOnce());
			await expect.element(content).not.toBeVisible();

			stats.resolve({ collections: [], mediaCount: 0, userCount: 1, recentItems: [] });
			await expect.element(content).toBeVisible();
		} finally {
			stats.resolve({ collections: [], recentItems: [] });
			onlineManager.setOnline(true);
		}
	});

	it("keeps long titles, collection names and scheduling notices inside a phone-width screen", async () => {
		await page.viewport(375, 800);
		mockFetchDashboardStats.mockResolvedValue({
			collections: [
				{
					slug: "case_studies",
					label: "Customer Success Stories, Case Studies & Partner Spotlights (2015–2025)",
					total: 1,
					published: 1,
					draft: 0,
					scheduled: 0,
				},
			],
			mediaCount: 18_432,
			userCount: 1,
			recentItems: [
				{
					id: "1",
					collection: "case_studies",
					collectionLabel: "Customer Success Stories & Case Studies",
					title: longTitle,
					slug: "migrated",
					status: "published",
					updatedAt: new Date().toISOString(),
					authorId: null,
				},
			],
			policyRejectedScheduled: 1,
			policyRejections: [
				{
					collection: "case_studies",
					id: "01JD3K8Q9X7V2M4N6P8R0T2W00",
					reason:
						"This entry needs sign-off from a second editor in the Legal & Compliance group before it can be published.",
					rejectedAt: new Date().toISOString(),
					_rev: "rev",
				},
			],
		});

		const screen = await render(
			<div style={{ width: 375, padding: 24, boxSizing: "border-box" }}>
				<Dashboard manifest={manifest} />
			</div>,
		);

		await expect.element(screen.getByText(longTitle)).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
		const container = screen.container.firstElementChild as HTMLElement;
		const limit = container.getBoundingClientRect().right;
		const overflowing = [...container.querySelectorAll("*")].filter(
			(element) => element.getBoundingClientRect().right > limit + 0.5,
		);
		expect(overflowing.map((element) => element.outerHTML.slice(0, 80))).toEqual([]);
	});

	it("places plugin widgets by size, keeping Content above them on narrow screens", async () => {
		const stats = Promise.withResolvers<DashboardStats>();
		mockFetchDashboardStats.mockReturnValue(stats.promise);
		const response: DashboardStats = {
			collections: [
				{
					slug: "case_studies",
					label: "Case studies",
					total: 1,
					published: 1,
					draft: 0,
					scheduled: 0,
				},
			],
			mediaCount: 1,
			userCount: 1,
			recentItems: [],
		};
		const withWidgets: AdminManifest = {
			...manifest,
			plugins: {
				forms: {
					enabled: true,
					dashboardWidgets: [
						{ id: "submissions", title: "Submissions", size: "half" },
						{ id: "status", title: "Status", size: "third" },
					],
				},
			},
		};
		const card = (name: string) =>
			screen.getByRole("heading", { name }).element().parentElement!.parentElement!;
		const left = (name: string) => card(name).getBoundingClientRect().left;
		const top = (name: string) => card(name).getBoundingClientRect().top;

		await page.viewport(1440, 900);
		const screen = await render(
			<PluginAdminProvider
				pluginAdmins={{
					forms: {
						widgets: {
							submissions: () => <div data-testid="submissions-widget">Submission data</div>,
							status: () => <div data-testid="status-widget">Status data</div>,
						},
					},
				}}
			>
				<Dashboard manifest={withWidgets} />
			</PluginAdminProvider>,
		);
		const widgets = [screen.getByTestId("submissions-widget"), screen.getByTestId("status-widget")];
		await Promise.all(widgets.map((widget) => expect.element(widget).toBeVisible()));

		expect(left("Submissions")).toBeCloseTo(left("Overview"), 0);
		expect(left("Status")).toBeCloseTo(left("Content"), 0);
		expect(left("Content")).toBeGreaterThan(left("Overview"));

		await page.viewport(900, 900);
		await Promise.all(widgets.map((widget) => expect.element(widget).not.toBeVisible()));
		for (const widget of widgets) {
			expect(widget.element().getBoundingClientRect().width).toBeGreaterThan(0);
		}
		stats.resolve(response);
		await expect.poll(() => left("Content")).toBeCloseTo(left("Overview"), 0);
		expect(top("Content")).toBeLessThan(top("Submissions"));
	});
});
