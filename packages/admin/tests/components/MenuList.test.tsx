import { Toasty } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { MenuList } from "../../src/components/MenuList";
import { ApiResponseError } from "../../src/lib/api/client.js";
import { pressOutside } from "../utils/mouse.ts";
import { render } from "../utils/render.tsx";

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({
			children,
			to,
			...props
		}: {
			children: React.ReactNode;
			to?: string;
			[key: string]: unknown;
		}) => (
			<a href={typeof to === "string" ? to : "#"} {...props}>
				{children}
			</a>
		),
		useNavigate: () => vi.fn(),
	};
});

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchMenus: vi.fn(),
		fetchMenu: vi.fn(),
		createMenu: vi.fn().mockResolvedValue({ name: "new-menu", label: "New Menu" }),
		deleteMenu: vi.fn().mockResolvedValue(undefined),
	};
});

import * as api from "../../src/lib/api";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DELETE_MENU_CONFIRMATION_REGEX = /Are you sure you want to delete this menu/;
const CREATE_MENU_REGEX = /Create Menu/;
const TAKEN_NAME = "Another menu already uses this name. Enter a different one.";

function mockMenus() {
	vi.mocked(api.fetchMenus).mockResolvedValue([
		{
			id: "m1",
			name: "main",
			label: "Main Menu",
			itemCount: 3,
			created_at: "",
			updated_at: "",
		},
		{
			id: "m2",
			name: "footer",
			label: "Footer Menu",
			itemCount: 1,
			created_at: "",
			updated_at: "",
		},
	]);
}

function Wrapper({ children }: { children: React.ReactNode }) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return (
		<Toasty>
			<QueryClientProvider client={qc}>{children}</QueryClientProvider>
		</Toasty>
	);
}

describe("MenuList", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockMenus();
	});

	it("displays list of menus with labels and item counts", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		const main = screen.getByRole("listitem").filter({ hasText: "Main Menu" });
		const footer = screen.getByRole("listitem").filter({ hasText: "Footer Menu" });
		await expect.element(main.getByRole("heading", { name: "Main Menu" })).toBeInTheDocument();
		await expect.element(main.getByText("main", { exact: true })).toBeInTheDocument();
		await expect.element(main.getByText("3 items")).toBeInTheDocument();
		await expect.element(footer.getByRole("heading", { name: "Footer Menu" })).toBeInTheDocument();
		await expect.element(footer.getByText("footer", { exact: true })).toBeInTheDocument();
		await expect.element(footer.getByText("1 item")).toBeInTheDocument();
	});

	it("Create Menu button opens dialog", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		await expect.element(screen.getByRole("heading", { name: "Create menu" })).toBeInTheDocument();
	});

	it("create dialog has name and label inputs", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();

		await expect.element(screen.getByLabelText("Name", { exact: true })).toBeInTheDocument();
		await expect.element(screen.getByLabelText("Label", { exact: true })).toBeInTheDocument();
	});

	it("suggests a name from the label until the name is edited", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const label = screen.getByLabelText("Label", { exact: true });
		const name = screen.getByLabelText("Name", { exact: true });
		await label.fill("Footer links");
		await expect.element(name).toHaveValue("footer-links");
		await name.fill("footer");
		await label.fill("Site footer");
		await expect.element(name).toHaveValue("footer");
		await name.fill("");
		await label.fill("Über uns");
		await expect.element(name).toHaveValue("ueber-uns");
	});

	it("focuses Label when the create dialog opens", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();

		await expect.element(screen.getByLabelText("Label", { exact: true })).toHaveFocus();
	});

	it("clears a failed creation error after canceling", async () => {
		vi.mocked(api.createMenu).mockRejectedValueOnce(new Error("Name already in use"));
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		await screen.getByLabelText("Label", { exact: true }).fill("Duplicate menu");
		await screen.getByLabelText("Name", { exact: true }).fill("duplicate");
		screen.getByRole("button", { name: "Create", exact: true }).element().click();
		await expect.element(screen.getByRole("alert")).toHaveTextContent("Name already in use");

		screen.getByRole("button", { name: "Cancel" }).element().click();
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
	});

	it("refuses to close while the menu is being created", async () => {
		let resolveCreate!: (menu: Awaited<ReturnType<typeof api.createMenu>>) => void;
		vi.mocked(api.createMenu).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveCreate = resolve;
				}),
		);
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		await screen.getByLabelText("Label", { exact: true }).fill("Slow menu");
		await screen.getByLabelText("Name", { exact: true }).fill("slow");
		screen.getByRole("button", { name: "Create", exact: true }).element().click();
		await expect.element(screen.getByRole("button", { name: "Creating..." })).toBeDisabled();

		await expect
			.element(screen.getByRole("button", { name: "Cancel", exact: true }))
			.toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect.element(screen.getByRole("dialog")).toBeInTheDocument();
		expect(api.createMenu).toHaveBeenCalledTimes(1);

		resolveCreate({
			id: "slow",
			name: "slow",
			label: "Slow menu",
			createdAt: "",
			updatedAt: "",
			locale: "en",
			translationGroup: null,
		});
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
	});

	it("points at each missing or invalid field when submitted, and sends nothing", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const dialog = screen.getByRole("dialog", { name: "Create menu" });
		const label = dialog.getByRole("textbox", { name: "Label", exact: true });
		const name = dialog.getByRole("textbox", { name: "Name", exact: true });
		expect(dialog.getByText("Enter a label.").query()).toBeNull();

		await dialog.getByRole("button", { name: "Create", exact: true }).click();

		await expect.element(dialog.getByText("Enter a label.")).toBeVisible();
		await expect.element(dialog.getByText("Enter a name.")).toBeVisible();
		await expect.element(label).toHaveAttribute("aria-invalid", "true");
		await expect.element(name).toHaveAttribute("aria-invalid", "true");
		await expect.element(label).toHaveFocus();

		await label.fill("Primary navigation");
		await name.fill("Primary Nav");
		await expect.element(dialog.getByText("Enter a label.")).not.toBeInTheDocument();
		await dialog.getByRole("button", { name: "Create", exact: true }).click();
		await expect
			.element(dialog.getByText("Use lowercase letters, numbers, and hyphens."))
			.toBeVisible();
		await expect.element(name).toHaveFocus();
		expect(api.createMenu).not.toHaveBeenCalled();

		await name.fill("primary-nav");
		await dialog.getByRole("button", { name: "Create", exact: true }).click();
		await vi.waitFor(() =>
			expect(vi.mocked(api.createMenu).mock.calls[0]?.[0]).toMatchObject({
				name: "primary-nav",
				label: "Primary navigation",
			}),
		);
	});

	it("shows a name another menu uses on the Name field", async () => {
		vi.mocked(api.createMenu).mockRejectedValueOnce(
			new ApiResponseError(409, "CONFLICT", 'Menu "main" already exists'),
		);
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const dialog = screen.getByRole("dialog", { name: "Create menu" });
		const name = dialog.getByRole("textbox", { name: "Name", exact: true });
		await dialog.getByRole("textbox", { name: "Label", exact: true }).fill("Main again");
		await name.fill("main");
		await dialog.getByRole("button", { name: "Create", exact: true }).click();

		await expect.element(dialog.getByText(TAKEN_NAME)).toBeVisible();
		await expect.element(name).toHaveFocus();
		await expect.element(name).toHaveAttribute("aria-invalid", "true");
		expect(dialog.getByText('Menu "main" already exists').query()).toBeNull();

		await name.fill("main-2");
		await expect.element(dialog.getByText(TAKEN_NAME)).not.toBeInTheDocument();
	});

	it("reports a refused name in the banner when the name changed during the save", async () => {
		let rejectCreate!: (error: unknown) => void;
		vi.mocked(api.createMenu).mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					rejectCreate = reject;
				}),
		);
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const dialog = screen.getByRole("dialog", { name: "Create menu" });
		const name = dialog.getByRole("textbox", { name: "Name", exact: true });
		await dialog.getByRole("textbox", { name: "Label", exact: true }).fill("Main again");
		await name.fill("main");
		await dialog.getByRole("button", { name: "Create", exact: true }).click();
		await expect.element(dialog.getByRole("button", { name: "Creating..." })).toBeVisible();
		await name.fill("main-2");
		rejectCreate(new ApiResponseError(409, "CONFLICT", 'Menu "main" already exists'));

		await expect.element(dialog.getByText('Menu "main" already exists')).toBeVisible();
		await expect.element(name).not.toHaveAttribute("aria-invalid");
	});

	it("keeps typed input through a press outside, and still closes on Cancel", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const dialog = screen.getByRole("dialog", { name: "Create menu" });
		await dialog.getByRole("textbox", { name: "Label", exact: true }).fill("Footer");

		await pressOutside();
		await expect.element(dialog).toBeVisible();
		await expect
			.element(dialog.getByRole("textbox", { name: "Label", exact: true }))
			.toHaveValue("Footer");

		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("closes on a press outside when nothing was typed", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: CREATE_MENU_REGEX }).click();
		const dialog = screen.getByRole("dialog", { name: "Create menu" });
		await expect.element(dialog).toBeVisible();

		await pressOutside();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("delete button opens confirmation dialog", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await expect.element(screen.getByRole("heading", { name: "Main Menu" })).toBeInTheDocument();

		await screen.getByRole("button", { name: "Actions for Main Menu" }).click();
		await screen.getByRole("menuitem", { name: "Delete" }).click();

		await expect.element(screen.getByRole("heading", { name: "Delete menu" })).toBeInTheDocument();
		await expect.element(screen.getByText(DELETE_MENU_CONFIRMATION_REGEX)).toBeInTheDocument();
	});

	it("shows empty state when no menus", async () => {
		vi.mocked(api.fetchMenus).mockResolvedValue([]);

		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await expect.element(screen.getByText("No menus yet")).toBeInTheDocument();
		await expect
			.element(
				screen.getByText(
					"Menus hold the links in your site's header, footer and sidebars. Create one, then add pages, posts and links to it.",
				),
			)
			.toBeVisible();
		await expect
			.element(screen.getByRole("button", { name: CREATE_MENU_REGEX }).last())
			.toBeInTheDocument();
	});

	it("each menu's title links to its editor", async () => {
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await expect
			.element(screen.getByRole("link", { name: "Main Menu" }))
			.toHaveAttribute("href", "/menus/$name");
	});

	it("previews each menu's top-level items in its card", async () => {
		vi.mocked(api.fetchMenu).mockResolvedValue({
			id: "m1",
			name: "main",
			label: "Main Menu",
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
			locale: "en",
			translationGroup: "m1",
			items: [
				{ id: "a", parentId: null, sortOrder: 1, label: "Blog" },
				{ id: "b", parentId: null, sortOrder: 0, label: "Home" },
				{ id: "c", parentId: "a", sortOrder: 0, label: "Nested only" },
			].map((item) => ({
				...item,
				menuId: "m1",
				type: "custom",
				referenceCollection: null,
				referenceId: null,
				customUrl: "/",
				titleAttr: null,
				target: null,
				cssClasses: null,
				createdAt: "2026-01-01T00:00:00Z",
				locale: "en",
				translationGroup: null,
			})),
		});
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		const home = screen.getByText("Home", { exact: true }).first();
		const blog = screen.getByText("Blog", { exact: true }).first();
		await expect.element(home).toBeInTheDocument();
		await expect.element(blog).toBeInTheDocument();
		expect(home.element().compareDocumentPosition(blog.element())).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
		expect(blog.element().querySelector("svg")).not.toBeNull();
		expect(home.element().querySelector("svg")).toBeNull();
		await expect.element(screen.getByText("Nested only")).not.toBeInTheDocument();
	});

	it("leaves out the item count when the API doesn't return one", async () => {
		vi.mocked(api.fetchMenus).mockResolvedValue([
			{ id: "m1", name: "main", label: "Main Menu", itemCount: 3, created_at: "", updated_at: "" },
			{ id: "m2", name: "footer", label: "Footer Menu", created_at: "", updated_at: "" },
		]);
		const screen = await render(<MenuList />, { wrapper: Wrapper });

		await expect.element(screen.getByText("3 items")).toBeVisible();
		await expect.element(screen.getByRole("heading", { name: "Footer Menu" })).toBeVisible();
		expect(screen.getByText("0 items").query()).toBeNull();
		await expect.element(screen.getByText("footer", { exact: true })).toBeVisible();
	});
});
