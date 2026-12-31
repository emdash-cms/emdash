import type { LinkComponentProps } from "@cloudflare/kumo";
import {
	Outlet,
	RouterProvider,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { KumoRouterLink } from "../src/App.js";
import { render } from "./utils/render.js";

const ADMIN = "/_emdash/admin";

async function renderLink(props: LinkComponentProps) {
	let intercepted = false;
	const root = createRootRoute({
		component: () => (
			<div
				onClick={(event) => {
					intercepted = event.defaultPrevented;
					// Keep native anchors from navigating away from the test runner.
					event.preventDefault();
				}}
			>
				<KumoRouterLink {...props}>Destination</KumoRouterLink>
				<Outlet />
			</div>
		),
	});
	const index = createRoute({ getParentRoute: () => root, path: "/" });
	const taxonomy = createRoute({ getParentRoute: () => root, path: "/taxonomies/$taxonomy" });
	const router = createRouter({
		routeTree: root.addChildren([index, taxonomy]),
		basepath: ADMIN,
		history: createMemoryHistory({ initialEntries: [`${ADMIN}/?locale=de#old`] }),
	});
	await render(<RouterProvider router={router} />);
	const link = page.getByRole("link", { name: "Destination" });
	await expect.element(link).toBeVisible();
	return { router, link, wasIntercepted: () => intercepted };
}

describe("KumoRouterLink", () => {
	it.each(["/taxonomies/category", `${ADMIN}/taxonomies/category`])(
		"navigates %s with query and hash through the router",
		async (path) => {
			const { router, link, wasIntercepted } = await renderLink({
				href: `${path}?locale=en&label=A%26B&count=2&enabled=true#terms?sort=name`,
			});
			await expect
				.element(link)
				.toHaveAttribute(
					"href",
					`${ADMIN}/taxonomies/category?locale=en&label=A%26B&count=2&enabled=true#terms?sort=name`,
				);
			await link.click();
			await vi.waitFor(() => {
				expect(router.state.location.pathname).toBe("/taxonomies/category");
				expect(router.state.location.search).toEqual({
					locale: "en",
					label: "A&B",
					count: 2,
					enabled: true,
				});
				expect(router.state.location.hash).toBe("terms?sort=name");
			});
			expect(wasIntercepted()).toBe(true);
		},
	);

	it.each([
		[`${ADMIN}?locale=en#top`, "/", { locale: "en" }, "top"],
		[`${ADMIN}#top`, "/", {}, "top"],
		["/taxonomies/tag#terms", "/taxonomies/tag", {}, "terms"],
		["/taxonomies/tag?locale=en", "/taxonomies/tag", { locale: "en" }, ""],
		["/taxonomies/tag", "/taxonomies/tag", {}, ""],
	] as const)(
		"navigates to %s and clears omitted query/hash state",
		async (to, path, search, hash) => {
			const { router, link, wasIntercepted } = await renderLink({ to });
			await link.click();
			await vi.waitFor(() => {
				expect(router.state.location.pathname).toBe(path);
				expect(router.state.location.search).toEqual(search);
				expect(router.state.location.hash).toBe(hash);
			});
			expect(wasIntercepted()).toBe(true);
		},
	);

	it.each([
		{ href: "https://example.com/?locale=en#top" },
		{ href: "//example.com/?locale=en#top" },
		{ href: "mailto:editor@example.com" },
		{ href: "/_emdash/api/auth/oauth/google?redirect=admin" },
		{ href: "#top" },
		{ href: `${ADMIN}/taxonomies/tag?locale=en`, target: "_blank" },
		{ href: `${ADMIN}/taxonomies/tag?locale=en`, download: "terms.json" },
	])("keeps native anchor behavior for $href", async (props) => {
		const { link, wasIntercepted } = await renderLink(props);
		await expect.element(link).toHaveAttribute("href", props.href);
		// Dispatch without opening another browser tab for target=_blank.
		link.element().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		expect(wasIntercepted()).toBe(false);
	});
});
