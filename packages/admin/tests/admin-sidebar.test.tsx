import { LinkProvider, Toasty, type LinkComponentProps } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../dist/styles.css";
import { ThemeProvider } from "../src/components/ThemeProvider";
import type { AdminManifest } from "../src/lib/api";
import { createAdminRouter } from "../src/router";
import { focusRingClearance } from "./utils/focus-ring.js";
import { render } from "./utils/render.tsx";

const manifest: AdminManifest = {
	version: "1.0.0",
	hash: "admin-sidebar",
	authMode: "passkey",
	collections: {
		posts: {
			label: "Posts",
			labelSingular: "Post",
			supports: [],
			hasSeo: false,
			fields: {},
			group: "Blog",
		},
		pages: {
			label: "Pages",
			labelSingular: "Page",
			supports: [],
			hasSeo: false,
			fields: {},
			group: "Blog",
		},
	},
	plugins: {},
	taxonomies: [],
};

const TestLink = React.forwardRef<HTMLAnchorElement, LinkComponentProps>(
	({ href, to, children, ...props }, ref) => (
		<a ref={ref} href={href ?? to} {...props}>
			{children}
		</a>
	),
);
TestLink.displayName = "TestLink";

function json(data: unknown) {
	return Promise.resolve(
		new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } }),
	);
}

function requestUrl(input: string | URL | Request) {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

async function renderAdmin(path = "/") {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 } },
	});
	const router = createAdminRouter(queryClient);
	await router.navigate({ to: path });

	const screen = await render(
		<ThemeProvider defaultTheme="light">
			<I18nProvider i18n={i18n}>
				<Toasty>
					<QueryClientProvider client={queryClient}>
						<LinkProvider component={TestLink}>
							<RouterProvider router={router} />
						</LinkProvider>
					</QueryClientProvider>
				</Toasty>
			</I18nProvider>
		</ThemeProvider>,
	);
	await expect.element(screen.getByRole("link", { name: "Menus" })).toBeInTheDocument();
	return screen;
}

type Screen = Awaited<ReturnType<typeof renderAdmin>>;

function navigation(): HTMLElement {
	const nav = document.querySelector<HTMLElement>(".emdash-sidebar");
	if (!nav) throw new Error("Admin navigation not rendered");
	return nav;
}

function resizeHandle(): HTMLElement {
	const handle = navigation().querySelector<HTMLElement>('[data-sidebar="resize-handle"]');
	if (!handle) throw new Error("Resize handle not rendered");
	return handle;
}

async function collapseToRail(screen: Screen) {
	await screen.getByRole("button", { name: "Collapse sidebar" }).click();
	await expect.element(screen.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
}

async function peekRail(screen: Screen) {
	await collapseToRail(screen);
	await userEvent.hover(screen.getByRole("link", { name: "Dashboard" }));
	await vi.waitFor(() => expect(navigation().dataset.state).toBe("peeking"));
}

async function openPhoneSheet(width: number, height: number) {
	await page.viewport(width, height);
	await vi.waitFor(() => expect(navigation().dataset.mobile).toBe("true"));
	document.querySelector<HTMLElement>('header [data-sidebar="trigger"]')!.click();
	await vi.waitFor(() => expect(navigation().dataset.state).toBe("expanded"));
}

describe("admin sidebar", () => {
	let originalFetch: typeof fetch;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		localStorage.clear();
		localStorage.setItem("emdash-sidebar-folders", JSON.stringify({ Blog: true }));
		i18n.loadAndActivate({ locale: "en", messages: {} });
		globalThis.fetch = vi.fn((input: string | URL | Request) => {
			const url = requestUrl(input);
			if (url === "/_emdash/api/manifest") return json({ data: manifest });
			if (url === "/_emdash/api/auth/me") {
				return json({ data: { id: "ada", email: "ada@example.com", name: "Ada", role: 50 } });
			}
			if (url === "/_emdash/api/admin/comments/counts") {
				return json({ data: { pending: 0, approved: 0, spam: 0, trash: 0 } });
			}
			if (url === "/_emdash/api/dashboard") {
				return json({ data: { collections: [], mediaCount: 0, userCount: 0, recentItems: [] } });
			}
			if (url === "/_emdash/api/admin/transfer/capabilities") {
				return json({
					data: { portableDomain: { empty: false, blockers: [], seededScaffold: [] } },
				});
			}
			throw new Error(`Unexpected request: ${url}`);
		}) as typeof fetch;
	});

	afterEach(async () => {
		globalThis.fetch = originalFetch;
		localStorage.clear();
		await page.viewport(1280, 800);
	});

	it("resizes from a window-splitter handle that reports its width", async () => {
		const screen = await renderAdmin();
		const handle = screen.getByRole("separator", { name: "Resize sidebar" });
		await expect.element(handle).toHaveAttribute("aria-orientation", "vertical");
		await expect.element(handle).toHaveAttribute("aria-valuemin", "200");
		await expect.element(handle).toHaveAttribute("aria-valuemax", "360");
		await expect.element(handle).toHaveAttribute("aria-valuenow", "232");

		(handle.element() as HTMLElement).focus();
		await userEvent.keyboard("{ArrowRight}");
		await expect.element(handle).toHaveAttribute("aria-valuenow", "242");
		await vi.waitFor(() => expect(navigation().getBoundingClientRect().width).toBe(242));

		await userEvent.keyboard("{Home}");
		await expect.element(handle).toHaveAttribute("aria-valuetext", "Collapsed to icons");
		await expect.element(handle).toHaveAttribute("aria-valuenow", "200");
	});

	it("lets the pointer pass over the resize handle while the rail peeks", async () => {
		await peekRail(await renderAdmin());
		const handle = resizeHandle();
		const box = handle.getBoundingClientRect();
		const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		expect(hit).not.toBeNull();
		expect(hit).not.toBe(handle);
	});

	it("leaves the Customize sidebar link out of the peek", async () => {
		await peekRail(await renderAdmin());
		expect(document.querySelector('a[aria-label="Customize sidebar"]')).toBeNull();
	});

	it("keeps the resize handle out of the phone sheet", async () => {
		const screen = await renderAdmin();
		await openPhoneSheet(700, 900);
		await expect.element(screen.getByRole("link", { name: "Media", exact: true })).toBeVisible();
		expect(resizeHandle().checkVisibility()).toBe(false);
	});

	it("opens folders in the phone sheet after the desktop nav collapsed to the rail", async () => {
		const screen = await renderAdmin();
		await collapseToRail(screen);
		await openPhoneSheet(390, 844);

		await expect
			.element(screen.getByRole("button", { name: "Blog" }))
			.toHaveAttribute("aria-expanded", "true");
		await expect.element(screen.getByRole("link", { name: "Posts" })).toBeVisible();
		await expect.element(screen.getByRole("link", { name: "Pages" })).toBeVisible();
	});

	it("folds a group's links away under its heading, in the rail too", async () => {
		const screen = await renderAdmin();
		await expect.element(screen.getByRole("link", { name: "Users" })).toBeVisible();
		const heading = screen.getByRole("button", { name: "Admin", exact: true });
		await heading.click();
		await expect.element(heading).toHaveAttribute("aria-expanded", "false");
		expect(screen.getByRole("link", { name: "Users" }).query()).toBeNull();
		const adminGroup = (heading.element() as HTMLElement).closest('[data-sidebar="group"]')!;

		await collapseToRail(screen);
		await expect.element(screen.getByRole("link", { name: "Media", exact: true })).toBeVisible();
		expect(screen.getByRole("link", { name: "Users" }).query()).toBeNull();
		await vi.waitFor(() =>
			expect(adminGroup.getBoundingClientRect().height).toBeLessThanOrEqual(2),
		);
	});

	it("marks a folded heading over the current page like the active row", async () => {
		const screen = await renderAdmin("/content-types");
		const activeRow = screen.getByRole("link", { name: "Content Types" });
		await expect.element(activeRow).toHaveAttribute("data-active", "true");
		const activeBackground = getComputedStyle(activeRow.element()).backgroundColor;

		const admin = screen.getByRole("button", { name: "Admin", exact: true });
		const manage = screen.getByRole("button", { name: "Manage", exact: true });
		await admin.click();
		await manage.click();
		await expect.element(admin).toHaveAttribute("aria-expanded", "false");
		await expect.element(manage).toHaveAttribute("aria-expanded", "false");
		await userEvent.unhover(manage);

		await vi.waitFor(() =>
			expect(getComputedStyle(admin.element()).backgroundColor).toBe(activeBackground),
		);
		expect(getComputedStyle(manage.element()).backgroundColor).toBe("rgba(0, 0, 0, 0)");
	});

	it("rings each kind of sidebar row it focuses from the keyboard", async () => {
		const screen = await renderAdmin();
		const rows = [
			screen.getByRole("link", { name: "Dashboard" }),
			screen.getByRole("button", { name: "Content", exact: true }),
			screen.getByRole("button", { name: "Blog" }),
			screen.getByRole("link", { name: "Posts" }),
		];
		await userEvent.keyboard("{Tab}");
		for (const row of rows) {
			const element = row.element() as HTMLElement;
			element.focus();
			expect(element.matches(":focus-visible")).toBe(true);
			await vi.waitFor(() => expect(focusRingClearance(element).drawn).toBe(true));
		}
	});

	it("keeps a wide saved sidebar inside a narrow phone", async () => {
		localStorage.setItem("emdash-sidebar", JSON.stringify({ width: 360 }));
		const screen = await renderAdmin();
		await openPhoneSheet(320, 700);

		expect(navigation().getBoundingClientRect().width).toBe(320 - 48);
		const customize = screen.getByRole("link", { name: "Customize sidebar" });
		await vi.waitFor(() =>
			expect(customize.element().getBoundingClientRect().right).toBeLessThanOrEqual(320 - 48),
		);
	});
});
