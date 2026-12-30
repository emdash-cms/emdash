import { Sidebar } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { page } from "vitest/browser";

import "../../dist/styles.css";
import { ThemeProvider } from "../../src/components/ThemeProvider";
import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.tsx";

// Mock router
vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, ...props }: any) => (
			<a href={to} {...props}>
				{children}
			</a>
		),
		useNavigate: () => vi.fn(),
	};
});

vi.mock("../../src/components/AdminBreadcrumbs.js", () => ({ AdminBreadcrumbs: () => null }));

const currentUser = vi.hoisted(() => ({ role: 50 }));

// Mock API
vi.mock("../../src/lib/api/client", async () => {
	const actual = await vi.importActual("../../src/lib/api/client");
	return {
		...actual,
		apiFetch: vi.fn().mockImplementation((path: unknown) => {
			const url = String(path);
			if (url.includes("/auth/me")) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							data: {
								id: "1",
								name: "Matt Kane",
								email: "matt@test.com",
								role: currentUser.role,
								permissions: permissionsFor(currentUser.role),
							},
						}),
						{ status: 200 },
					),
				);
			}
			return Promise.resolve(new Response(JSON.stringify({ data: {} }), { status: 200 }));
		}),
	};
});

// Import after mocks
const { Header } = await import("../../src/components/Header");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const THEME_BUTTON_REGEX = /Switch to (light|dark)/;

function TestWrapper({ children }: { children: React.ReactNode }) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return (
		<QueryClientProvider client={qc}>
			<ThemeProvider defaultTheme="light">
				<Sidebar.Provider defaultOpen>{children}</Sidebar.Provider>
			</ThemeProvider>
		</QueryClientProvider>
	);
}

describe("Header", () => {
	beforeEach(() => {
		currentUser.role = 50;
		localStorage.clear();
		document.documentElement.removeAttribute("data-mode");
	});

	it("theme toggle button is present", async () => {
		const screen = await render(
			<TestWrapper>
				<Header />
			</TestWrapper>,
		);
		// ThemeToggle exposes its next action in the aria-label.
		// (Kumo 2.x wraps `<Button title>` as a Tooltip popup, not a DOM title.)
		const themeButton = screen.getByLabelText(THEME_BUTTON_REGEX);
		await expect.element(themeButton).toBeInTheDocument();
	});

	it("displays user name when loaded", async () => {
		const screen = await render(
			<TestWrapper>
				<Header />
			</TestWrapper>,
		);
		// User data loads async via react-query
		await expect.element(screen.getByText("Matt Kane")).toBeInTheDocument();
	});

	it("names the user menu button after the user at phone width, where the name is hidden", async () => {
		await page.viewport(375, 812);
		try {
			const screen = await render(
				<TestWrapper>
					<Header />
				</TestWrapper>,
			);
			const userMenu = screen.getByRole("button", { name: "Matt Kane", exact: true });
			await expect.element(userMenu).toBeVisible();
			expect(screen.getByText("Matt Kane").element()).not.toBeVisible();
		} finally {
			await page.viewport(1280, 800);
		}
	});

	it("View Site link is present", async () => {
		const screen = await render(
			<TestWrapper>
				<Header />
			</TestWrapper>,
		);
		await expect.element(screen.getByText("View Site")).toBeInTheDocument();
	});

	it("links View Site to the site base", async () => {
		const screen = await render(
			<TestWrapper>
				<Header basePath="/blog" />
			</TestWrapper>,
		);
		await expect
			.element(screen.getByRole("link", { name: "View Site" }))
			.toHaveAttribute("href", "/blog/");
	});

	it("links a staging site to its status setting and hides the badge once live", async () => {
		const screen = await render(
			<TestWrapper>
				<Header staging />
			</TestWrapper>,
		);
		await expect
			.element(screen.getByRole("link", { name: "Staging" }))
			.toHaveAttribute("href", "/settings/general");

		await screen.rerender(
			<TestWrapper>
				<Header />
			</TestWrapper>,
		);
		expect(screen.getByText("Staging").query()).toBeNull();
	});

	it("shows the staging badge without a settings link to users who cannot change settings", async () => {
		currentUser.role = 40;
		const screen = await render(
			<TestWrapper>
				<Header staging />
			</TestWrapper>,
		);

		await expect.element(screen.getByText("Matt Kane")).toBeInTheDocument();
		await expect.element(screen.getByText("Staging")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Staging" }).query()).toBeNull();
	});
});
