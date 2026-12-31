import { Button } from "@cloudflare/kumo";
import { Plus } from "@phosphor-icons/react";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import "../../dist/styles.css";
import { RouterLinkButton } from "../../src/components/RouterLinkButton.js";
import { render } from "../utils/render.js";

function renderInRouter(ui: React.ReactNode) {
	const rootRoute = createRootRoute({ component: () => ui });
	const router = createRouter({
		routeTree: rootRoute,
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	return render(<RouterProvider router={router} />);
}

describe("RouterLinkButton", () => {
	it.each(["primary", "destructive"] as const)(
		"fills a %s link like a Kumo button of the same variant",
		async (variant) => {
			const screen = await renderInRouter(
				<>
					<RouterLinkButton to="/" variant={variant}>
						Link
					</RouterLinkButton>
					<Button variant={variant}>Button</Button>
				</>,
			);
			const link = screen.getByRole("link", { name: "Link" });
			await expect.element(link).toBeVisible();
			const fill = (element: Element) => {
				const style = getComputedStyle(element);
				return [style.backgroundColor, style.backgroundImage];
			};
			const linkLayers = [link.element(), ...link.element().children].map(fill);
			const button = screen.getByRole("button", { name: "Button" }).element();
			const buttonLayers = [button, ...button.children].map(fill);

			expect(linkLayers).toEqual(buttonLayers);
			expect(
				linkLayers.flat().some((value) => value !== "rgba(0, 0, 0, 0)" && value !== "none"),
			).toBe(true);
		},
	);

	it.each(["primary", "secondary"] as const)(
		"pads a %s link with an icon and text like a Kumo button",
		async (variant) => {
			const screen = await renderInRouter(
				<div dir="rtl" className="flex flex-col items-start">
					<RouterLinkButton to="/" variant={variant} icon={<Plus />}>
						Add New
					</RouterLinkButton>
					<Button variant={variant} icon={<Plus />}>
						Add New
					</Button>
				</div>,
			);
			const link = screen.getByRole("link", { name: "Add New" });
			await expect.element(link).toBeVisible();
			const button = screen.getByRole("button", { name: "Add New" }).element();
			const linkStyle = getComputedStyle(link.element());
			const buttonStyle = getComputedStyle(button);

			expect(link.element().getBoundingClientRect().width).toBe(
				button.getBoundingClientRect().width,
			);
			expect(linkStyle.paddingInlineStart).toBe(buttonStyle.paddingLeft);
			expect(linkStyle.paddingInlineEnd).toBe(buttonStyle.paddingRight);
		},
	);
});
