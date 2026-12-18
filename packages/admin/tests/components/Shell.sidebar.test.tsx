import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Shell } from "../../src/components/Shell";
import { render } from "../utils/render.tsx";

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	return {
		...actual,
		useMatches: ({ select }: { select: (matches: unknown[]) => unknown }) =>
			select([{ pathname: "/", params: {}, staticData: { fullBleed: false } }]),
		useLocation: ({ select }: { select: (location: { href: string }) => unknown }) =>
			select({ href: "/_emdash/admin/" }),
	};
});

vi.mock("../../src/lib/api/current-user", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/lib/api/current-user")>()),
	useCurrentUser: () => ({ data: null }),
}));

vi.mock("../../src/locales/useLocale.js", () => ({
	useLocale: () => ({ locale: "en" }),
}));

vi.mock("../../src/components/Sidebar", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/components/Sidebar")>();
	const { Sidebar } = actual;
	return {
		...actual,
		SidebarNav: () => (
			<Sidebar>
				<Sidebar.Content>
					<Sidebar.MenuButton href="/content/posts">Posts</Sidebar.MenuButton>
				</Sidebar.Content>
				<Sidebar.Footer>
					<Sidebar.Trigger />
				</Sidebar.Footer>
				<Sidebar.ResizeHandle aria-label="Resize sidebar" />
			</Sidebar>
		),
	};
});

vi.mock("../../src/components/Header", () => ({ Header: () => <header /> }));
vi.mock("../../src/components/WelcomeModal", () => ({ WelcomeModal: () => null }));
vi.mock("../../src/components/AdminCommandPalette", () => ({ AdminCommandPalette: () => null }));

const manifest = { collections: {}, plugins: {}, taxonomies: [] };

function mountShell() {
	return render(
		<Shell manifest={manifest}>
			<div>Page content</div>
		</Shell>,
	);
}

function sidebarWidth() {
	return document.querySelector('aside[data-sidebar="sidebar"]')!.getBoundingClientRect().width;
}

describe("Shell sidebar preferences", () => {
	beforeEach(async () => {
		localStorage.clear();
		await page.viewport(1280, 800);
	});

	afterEach(async () => {
		localStorage.clear();
		await page.viewport(1280, 800);
	});

	it("opens at 232px by default", async () => {
		const screen = await mountShell();
		await expect.element(screen.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
		expect(sidebarWidth()).toBe(232);
	});

	it("restores a stored width", async () => {
		localStorage.setItem("emdash-sidebar", JSON.stringify({ width: 300 }));
		const screen = await mountShell();
		await expect.element(screen.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
		expect(sidebarWidth()).toBe(300);
	});

	it("remembers a width set with the resize handle", async () => {
		const screen = await mountShell();
		(screen.getByRole("button", { name: "Resize sidebar" }).element() as HTMLElement).focus();
		await userEvent.keyboard("{ArrowRight}{ArrowRight}");
		await screen.unmount();

		await mountShell();
		await vi.waitFor(() => expect(sidebarWidth()).toBe(252));
	});

	it("brings the collapsed rail back on load", async () => {
		const screen = await mountShell();
		await screen.getByRole("button", { name: "Collapse sidebar" }).click();
		await screen.unmount();

		const again = await mountShell();
		await expect.element(again.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
	});

	it("starts with the phone sheet closed", async () => {
		await page.viewport(390, 844);
		const screen = await mountShell();
		await expect.element(screen.getByText("Page content")).toBeVisible();
		expect(screen.getByRole("link", { name: "Posts" }).query()).toBeNull();
	});
});
