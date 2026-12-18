import { Sidebar } from "@cloudflare/kumo";
import { Users } from "@phosphor-icons/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { NavGroupSection, useFoldedGroups } from "../../src/components/Sidebar";
import { render } from "../utils/render.tsx";

function AdminGroup() {
	const groups = useFoldedGroups();
	const folded = groups.folded.includes("admin");
	return (
		<NavGroupSection
			label="Admin"
			folded={folded}
			onToggle={() => groups.setFolded("admin", !folded)}
		>
			<Sidebar.MenuButton href="/users" icon={Users}>
				Users
			</Sidebar.MenuButton>
		</NavGroupSection>
	);
}

function mount({ expanded = true } = {}) {
	return render(
		<Sidebar.Provider defaultOpen={expanded}>
			<Sidebar>
				<Sidebar.Content>
					<AdminGroup />
				</Sidebar.Content>
			</Sidebar>
		</Sidebar.Provider>,
	);
}

describe("NavGroupSection", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		localStorage.clear();
	});

	it("starts open with its links reachable", async () => {
		const screen = await mount();
		const heading = screen.getByRole("button", { name: "Admin" });
		await expect.element(heading).toHaveAttribute("aria-expanded", "true");
		await expect.element(screen.getByRole("link", { name: "Users" })).toBeInTheDocument();
	});

	it("folds its links out of reach and keeps them folded after a remount", async () => {
		const screen = await mount();
		await screen.getByRole("button", { name: "Admin" }).click();

		await expect
			.element(screen.getByRole("button", { name: "Admin" }))
			.toHaveAttribute("aria-expanded", "false");
		expect(screen.getByRole("link", { name: "Users" }).query()).toBeNull();
		await screen.unmount();

		const again = await mount();
		const heading = again.getByRole("button", { name: "Admin" });
		await expect.element(heading).toHaveAttribute("aria-expanded", "false");
		expect(again.getByRole("link", { name: "Users" }).query()).toBeNull();
		(heading.element() as HTMLElement).focus();
		await userEvent.tab();
		expect(document.activeElement?.textContent).not.toBe("Users");
	});

	it("keeps a folded group folded in the icon rail", async () => {
		localStorage.setItem("emdash-sidebar", JSON.stringify({ foldedGroups: ["admin"] }));
		const screen = await mount({ expanded: false });
		await expect
			.element(screen.getByRole("link", { name: "Users", includeHidden: true }))
			.toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Users" }).query()).toBeNull();
	});
});
