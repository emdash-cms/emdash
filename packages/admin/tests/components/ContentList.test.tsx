import { i18n, setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ContentList } from "../../src/components/ContentList";
import type { ListPagination } from "../../src/components/ListPaginationFooter";
import type { ContentItem, TrashedContentItem } from "../../src/lib/api";
import type {
	ContentListColumnCellContext,
	ContentListColumnExtension,
} from "../../src/lib/content-list-columns.js";
import { PluginAdminProvider, type PluginAdmins } from "../../src/lib/plugin-context.js";
import { messages as enMessages } from "../../src/locales/en/messages.mjs";
import { render } from "../utils/render.tsx";

const NO_RESULTS_PATTERN = /No results for/;
const HAS_MORE_ITEMS_PATTERN = /21\+ items/;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NO_POSTS_YET_REGEX = /No posts yet/;
const MOVE_TO_TRASH_CONFIRMATION_REGEX = /Move "Post" to trash/;
const PERMANENT_DELETE_CONFIRMATION_REGEX = /Permanently delete "Old Post"/;

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({
			children,
			to,
			params: _params,
			...props
		}: {
			children: React.ReactNode;
			to?: string;
			params?: Record<string, string>;
			[key: string]: unknown;
		}) => (
			<a href={typeof to === "string" ? to : "#"} {...props}>
				{children}
			</a>
		),
	};
});

function makeItem(overrides: Partial<ContentItem> = {}): ContentItem {
	return {
		id: "item_01",
		type: "posts",
		slug: "hello-world",
		status: "draft",
		data: { title: "Hello World" },
		authorId: "user_01",
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-02T00:00:00Z",
		publishedAt: null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: "rev_01",
		...overrides,
	};
}

function makeTrashedItem(overrides: Partial<TrashedContentItem> = {}): TrashedContentItem {
	return {
		...makeItem(),
		deletedAt: "2025-01-03T00:00:00Z",
		...overrides,
	};
}

/** The first row's cell in the column with this header. */
function firstRowCell(column: string) {
	const header = page
		.getByRole("columnheader", { name: column, exact: true })
		.element() as HTMLTableCellElement;
	const row = header.closest("table")!.tBodies[0]!.rows[0]!;
	return page.elementLocator(row.cells[header.cellIndex]!);
}

const defaultProps = {
	collection: "posts",
	collectionLabel: "Posts",
	items: [] as ContentItem[],
};

describe("ContentList", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("rendering items", () => {
		it("renders items in table with data.title", async () => {
			const items = [makeItem({ id: "1", data: { title: "My Post" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect.element(screen.getByText("My Post")).toBeInTheDocument();
		});

		it("links published translations to their locale-prefixed path", async () => {
			const items = [
				makeItem({
					status: "published",
					slug: "polski-test",
					locale: "pl",
					data: { title: "Polski test" },
				}),
			];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					urlPattern="/posts/{slug}"
					i18n={{
						defaultLocale: "en",
						locales: ["en", "pl"],
						prefixDefaultLocale: false,
					}}
				/>,
			);

			await screen.getByRole("button", { name: "Actions for Polski test" }).click();
			await expect
				.element(screen.getByRole("menuitem", { name: "View published" }))
				.toHaveAttribute("href", "/pl/posts/polski-test");
		});

		it("links published entries under the site base", async () => {
			const items = [makeItem({ status: "published", slug: "hello", data: { title: "Hello" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} urlPattern="/posts/{slug}" basePath="/blog" />,
			);

			await screen.getByRole("button", { name: "Actions for Hello" }).click();
			await expect
				.element(screen.getByRole("menuitem", { name: "View published" }))
				.toHaveAttribute("href", "/blog/posts/hello");
		});

		it("falls back to data.name when title is missing", async () => {
			const items = [makeItem({ id: "1", data: { name: "Named Item" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect.element(screen.getByText("Named Item")).toBeInTheDocument();
		});

		it("falls back to slug when title and name are missing", async () => {
			const items = [makeItem({ id: "1", slug: "my-slug", data: {} })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect.element(screen.getByText("my-slug")).toBeInTheDocument();
		});

		it("falls back to id when title, name, and slug are missing", async () => {
			const items = [makeItem({ id: "item_xyz", slug: null, data: {} })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect.element(screen.getByText("item_xyz")).toBeInTheDocument();
		});

		it("renders multiple items", async () => {
			const items = [
				makeItem({ id: "1", data: { title: "First" } }),
				makeItem({ id: "2", data: { title: "Second" } }),
				makeItem({ id: "3", data: { title: "Third" } }),
			];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect.element(screen.getByText("First")).toBeInTheDocument();
			await expect.element(screen.getByText("Second")).toBeInTheDocument();
			await expect.element(screen.getByText("Third")).toBeInTheDocument();
		});

		it("renders configured custom fields using their field metadata", async () => {
			const items = [
				makeItem({
					data: {
						title: "Support request",
						ticket_number: "SUP-1042",
						priority: "urgent",
						labels: ["bug", "unknown"],
						vip: true,
					},
				}),
			];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					listColumns={[
						{ slug: "ticket_number", label: "Ticket", kind: "string" },
						{
							slug: "priority",
							label: "Priority",
							kind: "select",
							options: [{ value: "urgent", label: "Urgent" }],
						},
						{
							slug: "labels",
							label: "Labels",
							kind: "multiSelect",
							options: [{ value: "bug", label: "Bug" }],
						},
						{ slug: "vip", label: "VIP", kind: "boolean" },
					]}
				/>,
			);

			await expect.element(screen.getByText("SUP-1042")).toBeInTheDocument();
			await expect.element(screen.getByText("Urgent")).toBeInTheDocument();
			await expect.element(screen.getByText("Bug, unknown")).toBeInTheDocument();
			await expect.element(screen.getByText("Yes")).toBeInTheDocument();
		});

		it("formats numeric, datetime, boolean, and missing custom-field values", async () => {
			const openedAt = "2025-01-02T00:00:00.000Z";
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[
						makeItem({
							updatedAt: "2025-03-04T00:00:00.000Z",
							data: {
								title: "Invoice",
								amount: 12345.67,
								opened_at: openedAt,
								paid: false,
								owner: null,
							},
						}),
					]}
					listColumns={[
						{ slug: "amount", label: "Amount", kind: "number" },
						{ slug: "opened_at", label: "Opened", kind: "datetime" },
						{ slug: "paid", label: "Paid", kind: "boolean" },
						{ slug: "owner", label: "Owner", kind: "string" },
					]}
				/>,
			);

			await expect
				.element(screen.getByText(new Intl.NumberFormat("en").format(12345.67)))
				.toBeInTheDocument();
			await expect
				.element(
					screen.getByText(
						new Intl.DateTimeFormat("en", { timeZone: "UTC" }).format(new Date(openedAt)),
					),
				)
				.toBeInTheDocument();
			await expect.element(screen.getByText("No", { exact: true })).toBeInTheDocument();
			await expect.element(screen.getByText("Not set")).toBeInTheDocument();
		});

		it("does not expose unconfigured custom-field data", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[
						makeItem({ data: { title: "Support request", priority: "urgent", secret: "Hidden" } }),
					]}
					listColumns={[{ slug: "priority", label: "Priority", kind: "string" }]}
				/>,
			);

			await expect.element(screen.getByText("urgent")).toBeInTheDocument();
			expect(screen.getByText("Hidden").query()).toBeNull();
		});
	});

	describe("empty states", () => {
		it("shows empty message for All tab", async () => {
			const screen = await render(<ContentList {...defaultProps} items={[]} />);
			await expect.element(screen.getByText(NO_POSTS_YET_REGEX)).toBeInTheDocument();
			await expect.element(screen.getByText("Create your first one")).toBeInTheDocument();
		});

		it("shows empty trash message in Trash tab", async () => {
			const screen = await render(<ContentList {...defaultProps} items={[]} trashedItems={[]} />);
			// Switch to Trash tab
			await screen.getByText("Trash").click();
			await expect.element(screen.getByText("Trash is empty")).toBeInTheDocument();
		});
	});

	describe("tab switching", () => {
		it("defaults to All tab", async () => {
			const items = [makeItem()];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			// Items should be visible (All tab active)
			await expect.element(screen.getByText("Hello World")).toBeInTheDocument();
		});

		it("switches to Trash tab", async () => {
			const trashed = [
				makeTrashedItem({
					id: "t1",
					data: { title: "Deleted Post" },
				}),
			];
			const screen = await render(
				<ContentList {...defaultProps} items={[makeItem()]} trashedItems={trashed} />,
			);
			await screen.getByText("Trash").click();
			await expect.element(screen.getByText("Deleted Post")).toBeInTheDocument();
		});

		it("shows trash count badge when items are trashed", async () => {
			const screen = await render(
				<ContentList {...defaultProps} items={[]} trashedItems={[]} trashedCount={42} />,
			);
			await expect.element(screen.getByText("42")).toBeInTheDocument();
		});

		it("shows each trashed item's locale when i18n is configured", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					trashedItems={[makeTrashedItem({ id: "t1", locale: "fr" })]}
					i18n={{ defaultLocale: "en", locales: ["en", "fr"] }}
					activeLocale="fr"
					onLocaleChange={() => {}}
				/>,
			);
			await screen.getByText("Trash").click();
			await expect
				.element(screen.getByRole("columnheader", { name: "Locale" }))
				.toBeInTheDocument();
			await expect
				.element(screen.getByRole("cell", { name: "fr", exact: true }))
				.toBeInTheDocument();
		});

		it("omits the trash locale column on a single-locale site", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					trashedItems={[makeTrashedItem({ id: "t1", locale: "en" })]}
				/>,
			);
			await screen.getByText("Trash").click();
			expect(screen.getByRole("columnheader", { name: "Locale" }).query()).toBeNull();
		});
	});

	describe("status badges", () => {
		it.each([
			["draft", "Draft"],
			["published", "Published"],
			["scheduled", "Scheduled"],
			["archived", "Archived"],
		] as const)("shows the normalized %s status with its icon", async (status, label) => {
			const items = [makeItem({ id: "1", status })];
			await render(<ContentList {...defaultProps} items={items} />);
			const badge = firstRowCell("Status").getByText(label).element();

			expect(badge.querySelector("svg")).not.toBeNull();
		});

		it("keeps status icons before their labels in Arabic RTL mode", async () => {
			const previousLanguage = document.documentElement.lang;
			const previousDirection = document.documentElement.dir;
			document.documentElement.lang = "ar";
			document.documentElement.dir = "rtl";

			try {
				const items = [makeItem({ id: "1", status: "draft" })];
				await render(<ContentList {...defaultProps} items={items} />);
				const badge = firstRowCell("Status").getByText("Draft").element();
				const icon = badge.querySelector("svg");
				const textNode = [...badge.childNodes].find(
					(node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes("Draft"),
				);

				expect(icon).not.toBeNull();
				expect(textNode).toBeDefined();
				const textRange = document.createRange();
				textRange.selectNode(textNode!);
				expect(icon!.getBoundingClientRect().left).toBeGreaterThan(
					textRange.getBoundingClientRect().left,
				);
			} finally {
				document.documentElement.lang = previousLanguage;
				document.documentElement.dir = previousDirection;
			}
		});

		it("shows the Pending changes companion badge when revisions differ", async () => {
			const items = [
				makeItem({
					id: "1",
					status: "published",
					draftRevisionId: "rev_draft",
					liveRevisionId: "rev_live",
				}),
			];
			await render(<ContentList {...defaultProps} items={items} />);
			const badge = firstRowCell("Status").getByText("Pending changes").element();
			expect(badge.querySelector("svg")).not.toBeNull();
		});

		it("does not show pending badge when the entry has never been published", async () => {
			const items = [
				makeItem({
					id: "1",
					status: "scheduled",
					draftRevisionId: "rev_draft",
					liveRevisionId: null,
				}),
			];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			expect(screen.getByText("Pending changes").query()).toBeNull();
		});

		it("does not show pending badge when revisions match", async () => {
			const items = [
				makeItem({
					id: "1",
					status: "published",
					draftRevisionId: "rev_same",
					liveRevisionId: "rev_same",
				}),
			];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			expect(screen.getByText("Pending changes").query()).toBeNull();
		});

		it("renders unknown status names without treating object properties as lifecycle states", async () => {
			const items = [makeItem({ id: "1", status: "toString" })];
			await render(<ContentList {...defaultProps} items={items} />);

			await expect
				.element(firstRowCell("Status").getByText("toString", { exact: true }))
				.toBeInTheDocument();
		});
	});

	describe("status filter", () => {
		it("shows icons with the selected status and each lifecycle option", async () => {
			const screen = await render(
				<ContentList {...defaultProps} statusFilter="draft" onStatusFilterChange={vi.fn()} />,
			);
			const filter = screen.getByRole("combobox", { name: "Filter by status" });

			expect(filter.element().querySelector("svg")).not.toBeNull();
			await filter.click();

			for (const label of ["Published", "Draft", "Scheduled", "Archived"]) {
				const option = screen.getByRole("option", { name: label });
				await expect.element(option).toBeInTheDocument();
				expect(option.element().querySelector("svg")).not.toBeNull();
			}
		});

		it("opens the date range calendar and clears the active range", async () => {
			const onDateFilterChange = vi.fn();
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[makeItem()]}
					statusFilter="all"
					onStatusFilterChange={vi.fn()}
					dateFilter={{ field: "createdAt", from: "2026-08-10", to: "2026-08-18" }}
					onDateFilterChange={onDateFilterChange}
				/>,
			);

			await screen.getByRole("button", { name: /Filter by date range:/ }).click();
			await expect.element(screen.getByText("Choose a date range")).toBeInTheDocument();

			await screen.getByRole("button", { name: "Clear", exact: true }).click();
			expect(onDateFilterChange).toHaveBeenCalledWith({
				field: "createdAt",
				from: "",
				to: "",
			});
		});

		it("supports an upper-bound-only date filter", async () => {
			const onDateFilterChange = vi.fn();
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[makeItem()]}
					statusFilter="all"
					onStatusFilterChange={vi.fn()}
					dateFilter={{ field: "createdAt", from: "2026-08-18", to: "2026-08-18" }}
					onDateFilterChange={onDateFilterChange}
				/>,
			);

			await screen.getByRole("button", { name: /Filter by date range:/ }).click();
			await screen.getByRole("button", { name: "Use as end date" }).click();

			expect(onDateFilterChange).toHaveBeenCalledWith({
				field: "createdAt",
				from: "",
				to: "2026-08-18",
			});
		});

		it("edits an upper-bound-only filter without converting it to a range", async () => {
			const onDateFilterChange = vi.fn();
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[makeItem()]}
					statusFilter="all"
					onStatusFilterChange={vi.fn()}
					dateFilter={{ field: "createdAt", from: "", to: "2026-08-18" }}
					onDateFilterChange={onDateFilterChange}
				/>,
			);

			await screen.getByRole("button", { name: /Filter by date range:/ }).click();
			await screen.getByRole("button", { name: /August 20.*2026/ }).click();

			expect(onDateFilterChange).toHaveBeenCalledWith({
				field: "createdAt",
				from: "",
				to: "2026-08-20",
			});
		});

		it("uses the active admin locale and direction in the calendar", async () => {
			const previousLocale = i18n.locale;
			i18n.load("ar", {});
			i18n.activate("ar");

			try {
				const screen = await render(
					<ContentList
						{...defaultProps}
						items={[makeItem()]}
						statusFilter="all"
						onStatusFilterChange={vi.fn()}
						dateFilter={{ field: "createdAt", from: "2026-08-18", to: "" }}
						onDateFilterChange={vi.fn()}
					/>,
				);

				await screen.getByRole("button", { name: /Filter by date range:/ }).click();
				await expect.element(screen.getByText("أغسطس 2026")).toBeInTheDocument();
				await expect
					.element(screen.getByRole("button", { name: "اذهب إلى الشهر التالي" }))
					.toBeInTheDocument();
				expect(
					getComputedStyle(screen.getByRole("grid", { name: "أغسطس 2026" }).element()).direction,
				).toBe("rtl");
			} finally {
				i18n.activate(previousLocale);
			}
		});
	});

	describe("delete confirmation", () => {
		it("shows delete confirmation dialog with item title", async () => {
			const onDelete = vi.fn();
			const items = [makeItem({ id: "item_1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onDelete={onDelete} />,
			);

			await screen.getByRole("button", { name: "Actions for Post" }).click();
			await screen.getByRole("menuitem", { name: "Move to trash" }).click();

			// Dialog should appear with confirmation text
			await expect.element(screen.getByText("Move to Trash?")).toBeInTheDocument();
			await expect.element(screen.getByText(MOVE_TO_TRASH_CONFIRMATION_REGEX)).toBeInTheDocument();
			// Confirm and Cancel buttons should be visible
			await expect
				.element(screen.getByRole("button", { name: "Move to Trash" }))
				.toBeInTheDocument();
			await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
		});

		it("returns focus to the row's menu button when the dialog closes", async () => {
			const items = [makeItem({ id: "item_1", data: { title: "Post" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			const trigger = screen.getByRole("button", { name: "Actions for Post" });

			await trigger.click();
			await screen.getByRole("menuitem", { name: "Move to trash" }).click();
			await expect.element(screen.getByRole("dialog", { name: "Move to Trash?" })).toBeVisible();
			await userEvent.keyboard("{Escape}");

			await expect
				.element(screen.getByRole("dialog", { name: "Move to Trash?" }))
				.not.toBeInTheDocument();
			await expect.element(trigger).toHaveFocus();
		});

		it("moves focus to the next row's menu button when the trashed row leaves with its dialog", async () => {
			function TrashableList() {
				const [items, setItems] = React.useState(
					[1, 2, 3].map((n) => makeItem({ id: `item_${n}`, data: { title: `Post ${n}` } })),
				);
				return (
					<ContentList
						{...defaultProps}
						items={items}
						onDelete={(id) => setItems((current) => current.filter((item) => item.id !== id))}
					/>
				);
			}
			const screen = await render(<TrashableList />);
			const actions = (title: string) =>
				screen.getByRole("button", { name: `Actions for ${title}`, exact: true });
			await userEvent.hover(document.body);
			actions("Post 2").element().focus();
			await userEvent.keyboard("{Enter}");
			await expect.element(screen.getByRole("menuitem").first()).toHaveFocus();
			await userEvent.keyboard("{End}{Enter}");
			const dialog = screen.getByRole("dialog", { name: "Move to Trash?" });
			await expect.element(dialog).toBeVisible();
			dialog.getByRole("button", { name: "Move to Trash" }).element().focus();

			await userEvent.keyboard("{Enter}");

			await expect.element(actions("Post 2")).not.toBeInTheDocument();
			await expect.element(actions("Post 3")).toHaveFocus();
		});

		it("closes the dialog when the user confirms", async () => {
			const onDelete = vi.fn();
			const items = [makeItem({ id: "item_1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onDelete={onDelete} />,
			);

			await screen.getByRole("button", { name: "Actions for Post" }).click();
			await screen.getByRole("menuitem", { name: "Move to trash" }).click();
			await expect.element(screen.getByRole("dialog", { name: "Move to Trash?" })).toBeVisible();
			// Direct DOM click to bypass Base UI inert overlay
			screen.getByRole("button", { name: "Move to Trash" }).element().click();

			expect(onDelete).toHaveBeenCalledWith("item_1");
			await expect
				.element(screen.getByRole("dialog", { name: "Move to Trash?" }))
				.not.toBeInTheDocument();
		});
	});

	describe("permanent delete", () => {
		it("shows permanent delete dialog with item title", async () => {
			const onPermanentDelete = vi.fn();
			const trashed = [
				makeTrashedItem({
					id: "t1",
					data: { title: "Old Post" },
				}),
			];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					trashedItems={trashed}
					onPermanentDelete={onPermanentDelete}
				/>,
			);

			// Switch to trash tab
			await screen.getByText("Trash").click();

			await screen.getByRole("button", { name: "Actions for Old Post" }).click();
			await screen.getByRole("menuitem", { name: "Delete permanently" }).click();

			// Dialog should appear with correct text
			await expect.element(screen.getByText("Delete Permanently?")).toBeInTheDocument();
			await expect
				.element(screen.getByText(PERMANENT_DELETE_CONFIRMATION_REGEX))
				.toBeInTheDocument();
			await expect
				.element(screen.getByRole("button", { name: "Delete Permanently" }))
				.toBeInTheDocument();
		});

		it("closes the dialog when the user confirms", async () => {
			const onPermanentDelete = vi.fn();
			const trashed = [makeTrashedItem({ id: "t1", data: { title: "Old Post" } })];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					trashedItems={trashed}
					onPermanentDelete={onPermanentDelete}
				/>,
			);

			await screen.getByText("Trash").click();
			await screen.getByRole("button", { name: "Actions for Old Post" }).click();
			await screen.getByRole("menuitem", { name: "Delete permanently" }).click();
			await expect
				.element(screen.getByRole("dialog", { name: "Delete Permanently?" }))
				.toBeVisible();
			// Direct DOM click to bypass Base UI inert overlay
			screen.getByRole("button", { name: "Delete Permanently" }).element().click();

			expect(onPermanentDelete).toHaveBeenCalledWith("t1");
			await expect
				.element(screen.getByRole("dialog", { name: "Delete Permanently?" }))
				.not.toBeInTheDocument();
		});
	});

	describe("confirmations wait for their request", () => {
		function heldRequest() {
			let finish = () => {};
			const request = vi.fn(
				() =>
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
			);
			return { request, finish: () => finish() };
		}

		it("keeps Move to Trash? open, showing progress, until the request lands", async () => {
			const { request, finish } = heldRequest();
			const items = [makeItem({ id: "item_1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onDelete={request} />,
			);

			await screen.getByRole("button", { name: "Actions for Post" }).click();
			await screen.getByRole("menuitem", { name: "Move to trash" }).click();
			const dialog = screen.getByRole("dialog", { name: "Move to Trash?" });
			await expect.element(dialog).toBeVisible();
			dialog.getByRole("button", { name: "Move to Trash" }).element().click();

			await expect
				.element(dialog.getByRole("button", { name: "Moving to trash..." }))
				.toBeDisabled();
			await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
			finish();
			await expect.element(dialog).not.toBeInTheDocument();
			expect(request).toHaveBeenCalledOnce();
		});

		it("shows a request that throws at once in Move to Trash?, and lets it close", async () => {
			const request = vi.fn(() => {
				throw new Error("Trash is unavailable");
			});
			const items = [makeItem({ id: "item_1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onDelete={request} />,
			);

			await screen.getByRole("button", { name: "Actions for Post" }).click();
			await screen.getByRole("menuitem", { name: "Move to trash" }).click();
			const dialog = screen.getByRole("dialog", { name: "Move to Trash?" });
			await expect.element(dialog).toBeVisible();
			dialog.getByRole("button", { name: "Move to Trash" }).element().click();

			await expect.element(dialog.getByText("Trash is unavailable")).toBeVisible();
			const cancel = dialog.getByRole("button", { name: "Cancel" });
			await expect.element(cancel).toBeEnabled();
			cancel.element().click();
			await expect.element(dialog).not.toBeInTheDocument();
		});

		it("keeps Delete Permanently? open, showing progress, until the request lands", async () => {
			const { request, finish } = heldRequest();
			const trashed = [makeTrashedItem({ id: "t1", data: { title: "Old Post" } })];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					trashedItems={trashed}
					onPermanentDelete={request}
				/>,
			);

			await screen.getByText("Trash").click();
			await screen.getByRole("button", { name: "Actions for Old Post" }).click();
			await screen.getByRole("menuitem", { name: "Delete permanently" }).click();
			const dialog = screen.getByRole("dialog", { name: "Delete Permanently?" });
			await expect.element(dialog).toBeVisible();
			dialog.getByRole("button", { name: "Delete Permanently" }).element().click();

			await expect.element(dialog.getByRole("button", { name: "Deleting..." })).toBeDisabled();
			await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
			await userEvent.keyboard("{Escape}");
			await expect.element(dialog).toBeVisible();
			finish();
			await expect.element(dialog).not.toBeInTheDocument();
			expect(request).toHaveBeenCalledOnce();
		});
	});

	describe("restore", () => {
		it("calls onRestore when Restore is chosen from the row menu", async () => {
			const onRestore = vi.fn();
			const trashed = [
				makeTrashedItem({
					id: "t1",
					data: { title: "Restorable" },
				}),
			];
			const screen = await render(
				<ContentList {...defaultProps} items={[]} trashedItems={trashed} onRestore={onRestore} />,
			);

			await screen.getByText("Trash").click();
			await screen.getByRole("button", { name: "Actions for Restorable" }).click();
			await screen.getByRole("menuitem", { name: "Restore" }).click();

			expect(onRestore).toHaveBeenCalledWith("t1");
		});
	});

	describe("duplicate", () => {
		it("calls onDuplicate when Duplicate is chosen from the row menu", async () => {
			const onDuplicate = vi.fn();
			const items = [makeItem({ id: "item_1", data: { title: "Copyable" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onDuplicate={onDuplicate} />,
			);

			await screen.getByRole("button", { name: "Actions for Copyable" }).click();
			await screen.getByRole("menuitem", { name: "Duplicate" }).click();

			expect(onDuplicate).toHaveBeenCalledWith("item_1");
		});
	});

	describe("load more", () => {
		it("shows Load More button when hasMore is true", async () => {
			const onLoadMore = vi.fn();
			const items = [makeItem()];
			const screen = await render(
				<ContentList {...defaultProps} items={items} hasMore={true} onLoadMore={onLoadMore} />,
			);
			await expect.element(screen.getByRole("button", { name: "Load More" })).toBeInTheDocument();
		});

		it("does not show Load More when hasMore is false", async () => {
			const items = [makeItem()];
			const screen = await render(<ContentList {...defaultProps} items={items} hasMore={false} />);
			expect(screen.getByRole("button", { name: "Load More" }).query()).toBeNull();
		});

		it("auto-fetches when user navigates to the last client-side page", async () => {
			const onLoadMore = vi.fn();
			// 21 items = 2 pages of 20; user starts on page 0 (not the last page)
			const items = Array.from({ length: 21 }, (_, i) => makeItem({ id: `item_${i}` }));
			const screen = await render(
				<ContentList {...defaultProps} items={items} hasMore={true} onLoadMore={onLoadMore} />,
			);

			// On mount, page 0 is not the last page — no fetch yet
			expect(onLoadMore).not.toHaveBeenCalled();

			// Navigate to page 2 (the last page)
			await screen.getByRole("button", { name: "Next page" }).click();

			expect(onLoadMore).toHaveBeenCalledOnce();
		});

		it("does not auto-fetch when a search query is active", async () => {
			const onLoadMore = vi.fn();
			// 21 items so pagination exists, but search will collapse to 1 result / 1 page
			const items = [
				...Array.from({ length: 20 }, (_, i) =>
					makeItem({ id: `item_${i}`, data: { title: `Post ${i}` } }),
				),
				makeItem({ id: "unique", data: { title: "Unique Title" } }),
			];
			const screen = await render(
				<ContentList {...defaultProps} items={items} hasMore={true} onLoadMore={onLoadMore} />,
			);

			// No fetch on mount (page 0 is not the last page with 21 items)
			expect(onLoadMore).not.toHaveBeenCalled();

			// Search collapses results to 1 item — totalPages becomes 1, but should NOT fetch
			await screen.getByRole("searchbox").fill("Unique Title");

			expect(onLoadMore).not.toHaveBeenCalled();
		});

		it("shows '+' suffix on item count when hasMore is true and no search is active", async () => {
			const items = Array.from({ length: 21 }, (_, i) => makeItem({ id: `item_${i}` }));
			const screen = await render(<ContentList {...defaultProps} items={items} hasMore={true} />);

			await expect.element(screen.getByText(HAS_MORE_ITEMS_PATTERN)).toBeInTheDocument();
		});

		it("calls onLoadMore when Load More is clicked", async () => {
			const onLoadMore = vi.fn();
			const items = [makeItem()];
			const screen = await render(
				<ContentList {...defaultProps} items={items} hasMore={true} onLoadMore={onLoadMore} />,
			);

			// With 1 item and hasMore=true, the auto-fetch effect fires on mount
			// because page 0 is already the last client-side page.
			// The button click adds a second call on top of that.
			expect(onLoadMore).toHaveBeenCalledOnce();

			await screen.getByRole("button", { name: "Load More" }).click();

			expect(onLoadMore).toHaveBeenCalledTimes(2);
		});
	});

	describe("header", () => {
		it("shows collection label as heading", async () => {
			const screen = await render(<ContentList {...defaultProps} collectionLabel="Articles" />);
			await expect.element(screen.getByRole("heading", { name: "Articles" })).toBeInTheDocument();
		});

		it("shows Add New link", async () => {
			const screen = await render(<ContentList {...defaultProps} />);
			await expect.element(screen.getByText("Add New")).toBeInTheDocument();
		});
	});

	describe("search", () => {
		it("shows search input when items exist", async () => {
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			await expect
				.element(screen.getByRole("searchbox", { name: "Search posts" }))
				.toBeInTheDocument();
		});

		it("keeps the collection label capitalized for a German admin", async () => {
			const previousLocale = i18n.locale;
			i18n.load("de", {});
			i18n.activate("de");

			try {
				const items = [makeItem({ id: "1", data: { title: "Beitrag" } })];
				const screen = await render(
					<ContentList {...defaultProps} collectionLabel="Beiträge" items={items} />,
				);
				await expect
					.element(screen.getByRole("searchbox"))
					.toHaveAttribute("placeholder", "Search Beiträge...");
			} finally {
				i18n.activate(previousLocale);
			}
		});

		it("hides search input when no items", async () => {
			const screen = await render(<ContentList {...defaultProps} items={[]} />);
			expect(screen.getByRole("searchbox").query()).toBeNull();
		});

		it("filters items by title", async () => {
			const items = [
				makeItem({ id: "1", data: { title: "Alpha post" } }),
				makeItem({ id: "2", data: { title: "Beta post" } }),
				makeItem({ id: "3", data: { title: "Gamma post" } }),
			];
			const screen = await render(<ContentList {...defaultProps} items={items} />);

			await screen.getByRole("searchbox").fill("beta");

			await expect.element(screen.getByText("Beta post")).toBeInTheDocument();
			expect(screen.getByText("Alpha post").query()).toBeNull();
			expect(screen.getByText("Gamma post").query()).toBeNull();
		});

		it("shows no results message when search has no matches", async () => {
			const items = [makeItem({ id: "1", data: { title: "Hello" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);

			await screen.getByRole("searchbox").fill("zzzzz");

			await expect.element(screen.getByText(NO_RESULTS_PATTERN)).toBeInTheDocument();
		});

		// #1219: when the caller opts into server-side search it reports the
		// (debounced) query and must NOT also filter the loaded page client-side
		// (the server already returned the matching rows).
		it("reports the query upward and does not client-filter in server mode", async () => {
			const onSearchChange = vi.fn();
			const items = [
				makeItem({ id: "1", data: { title: "Alpha post" } }),
				makeItem({ id: "2", data: { title: "Beta post" } }),
			];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onSearchChange={onSearchChange} />,
			);

			await screen.getByRole("searchbox").fill("beta");

			// Debounced callback fires with the typed term.
			await vi.waitFor(() => {
				expect(onSearchChange).toHaveBeenCalledWith("beta");
			});

			// Server mode shows whatever `items` the caller supplied — it does not
			// hide "Alpha post" by filtering locally.
			await expect.element(screen.getByText("Alpha post")).toBeInTheDocument();
			await expect.element(screen.getByText("Beta post")).toBeInTheDocument();
		});

		// #1219: in server mode a zero-match query empties `items`. The search box
		// must stay mounted so the user can clear the query.
		it("keeps the search input mounted in server mode when there are no items", async () => {
			const onSearchChange = vi.fn();
			const screen = await render(
				<ContentList {...defaultProps} items={[]} onSearchChange={onSearchChange} />,
			);
			await expect
				.element(screen.getByRole("searchbox", { name: "Search posts" }))
				.toBeInTheDocument();
		});

		// #1219: a zero-match server search must not show "Create your first one"
		// (there is content, it just doesn't match), it must report the query.
		it("shows a no-results message, not the empty state, for a zero-match server search", async () => {
			const onSearchChange = vi.fn();
			const screen = await render(
				<ContentList {...defaultProps} items={[]} total={0} onSearchChange={onSearchChange} />,
			);

			await screen.getByRole("searchbox").fill("zzzzz");

			await expect.element(screen.getByText(NO_RESULTS_PATTERN)).toBeInTheDocument();
			expect(screen.getByText("Create your first one").query()).toBeNull();
		});

		// #1219: the match count must come from the server `total`, not the loaded
		// page length, otherwise it undercounts when matches span multiple pages.
		it("counts server-search matches using total, not the loaded page", async () => {
			const onSearchChange = vi.fn();
			const items = Array.from({ length: 20 }, (_, i) =>
				makeItem({ id: `item_${i}`, data: { title: `Post ${i}` } }),
			);
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					total={143}
					hasMore={true}
					onSearchChange={onSearchChange}
				/>,
			);

			await screen.getByRole("searchbox").fill("post");

			await expect.element(screen.getByText(/143 items matching "post"/)).toBeInTheDocument();
		});
	});

	describe("pagination", () => {
		it("explains the bulk tag limit before opening the dialog", async () => {
			const items = Array.from({ length: 51 }, (_, index) =>
				makeItem({ id: `item_${index}`, data: { title: `Post ${index}` } }),
			);
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					bulkTagTaxonomies={[{ name: "tag", label: "Tags", labelSingular: "Tag" }]}
				/>,
			);
			for (let pageIndex = 0; pageIndex < 3; pageIndex++) {
				await screen.getByRole("checkbox", { name: "Select all on this page" }).click();
				if (pageIndex < 2) await screen.getByRole("button", { name: "Next page" }).click();
			}
			await expect.element(screen.getByRole("button", { name: "Add tag" })).toBeDisabled();
			await expect
				.element(screen.getByText("Select up to 50 posts at a time."))
				.toHaveAttribute("role", "status");
			await screen.getByRole("checkbox", { name: "Select Post 50" }).click();
			await expect.element(screen.getByRole("button", { name: "Add tag" })).toBeEnabled();
		});

		it("shows pagination when items exceed page size", async () => {
			const items = Array.from({ length: 25 }, (_, i) =>
				makeItem({ id: `item_${i}`, data: { title: `Post ${i}` } }),
			);
			const screen = await render(<ContentList {...defaultProps} items={items} />);

			await expect.element(screen.getByText("1 / 2")).toBeInTheDocument();
			await expect.element(screen.getByRole("button", { name: "Next page" })).toBeInTheDocument();
		});

		it("does not show pagination when items fit on one page", async () => {
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);
			expect(screen.getByRole("button", { name: "Next page" }).query()).toBeNull();
		});

		it("navigates between pages", async () => {
			const items = Array.from({ length: 25 }, (_, i) =>
				makeItem({ id: `item_${i}`, data: { title: `Post ${i}` } }),
			);
			const screen = await render(<ContentList {...defaultProps} items={items} />);

			// Page 1 should show Post 0
			await expect.element(screen.getByText("Post 0")).toBeInTheDocument();

			// Go to page 2
			await screen.getByRole("button", { name: "Next page" }).click();

			await expect.element(screen.getByText("2 / 2")).toBeInTheDocument();
			// Post 20 should be on page 2
			await expect.element(screen.getByText("Post 20")).toBeInTheDocument();
			// Post 0 should not be visible
			expect(screen.getByText("Post 0").query()).toBeNull();
		});

		// Regression: before this change `totalPages` was derived only from
		// loaded items, so the denominator grew in increments of 5 (API
		// fetches 100, page size 20 → 5 client pages per fetch). When the
		// parent supplies an authoritative `total`, the denominator must
		// reflect it from the first render.
		it("uses `total` as a stable denominator instead of items.length", async () => {
			// Only the first 20 items have been loaded, but the server knows
			// there are 143 total.
			const items = Array.from({ length: 20 }, (_, i) =>
				makeItem({ id: `item_${i}`, data: { title: `Post ${i}` } }),
			);
			const screen = await render(
				<ContentList {...defaultProps} items={items} total={143} hasMore={true} />,
			);

			// 143 / 20 = 8 pages. The denominator should read 8, not "/5".
			await expect.element(screen.getByText("1 / 8")).toBeInTheDocument();
		});
	});

	describe("legacy selection", () => {
		it("drops a selected row that leaves the loaded list", async () => {
			const first = makeItem({ id: "a", data: { title: "Alpha" } });
			const second = makeItem({ id: "b", data: { title: "Bravo" } });
			const screen = await render(
				<ContentList {...defaultProps} items={[first, second]} onBulkDelete={vi.fn()} />,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			await screen.getByRole("checkbox", { name: "Select Bravo" }).click();

			await screen.rerender(
				<ContentList {...defaultProps} items={[second]} onBulkDelete={vi.fn()} />,
			);

			await expect.element(screen.getByText("1 selected")).toBeInTheDocument();
		});
	});

	describe("range selection", () => {
		const posts = Array.from({ length: 8 }, (_, index) =>
			makeItem({ id: `post_${index + 1}`, data: { title: `Post ${index + 1}` } }),
		);
		const props = { ...defaultProps, items: posts, onBulkDelete: vi.fn() };

		function rowCheckbox(title: string) {
			return page.getByRole("checkbox", { name: `Select ${title}` });
		}

		function selectedTitles() {
			return posts
				.map((post) => String(post.data.title))
				.filter((title) => rowCheckbox(title).element().getAttribute("aria-checked") === "true");
		}

		it("selects the rows between a click and a Shift+click without selecting page text", async () => {
			const screen = await render(<ContentList {...props} />);

			await rowCheckbox("Post 2").click();
			await rowCheckbox("Post 5").click({ modifiers: ["Shift"] });

			await expect.element(screen.getByRole("status")).toHaveTextContent("4 selected");
			expect(selectedTitles()).toEqual(["Post 2", "Post 3", "Post 4", "Post 5"]);
			expect(window.getSelection()?.toString()).toBe("");
			expect(document.activeElement).toBe(rowCheckbox("Post 5").element());
		});

		it("clears the range when the Shift+clicked row was already selected", async () => {
			const screen = await render(<ContentList {...props} />);
			await rowCheckbox("Post 2").click();
			await rowCheckbox("Post 6").click({ modifiers: ["Shift"] });

			await rowCheckbox("Post 4").click({ modifiers: ["Shift"] });

			await expect.element(screen.getByRole("status")).toHaveTextContent("2 selected");
			expect(selectedTitles()).toEqual(["Post 2", "Post 3"]);
		});

		it("selects a range with Shift+Space", async () => {
			const screen = await render(<ContentList {...props} />);
			(rowCheckbox("Post 1").element() as HTMLElement).focus();
			await userEvent.keyboard(" ");
			(rowCheckbox("Post 3").element() as HTMLElement).focus();

			await userEvent.keyboard("{Shift>} {/Shift}");

			await expect.element(screen.getByRole("status")).toHaveTextContent("3 selected");
			expect(selectedTitles()).toEqual(["Post 1", "Post 2", "Post 3"]);
		});

		it("starts a new range after the sort changes", async () => {
			const screen = await render(<ContentList {...props} />);
			await rowCheckbox("Post 1").click();
			await screen.rerender(<ContentList {...props} items={posts.toReversed()} />);

			await rowCheckbox("Post 4").click({ modifiers: ["Shift"] });
			expect(selectedTitles()).toEqual(["Post 1", "Post 4"]);
			await rowCheckbox("Post 6").click({ modifiers: ["Shift"] });

			await expect.element(screen.getByRole("status")).toHaveTextContent("4 selected");
			expect(selectedTitles()).toEqual(["Post 1", "Post 4", "Post 5", "Post 6"]);
		});

		it("starts a new range after leaving the page and coming back", async () => {
			const pagination: ListPagination = {
				page: 1,
				perPage: 8,
				totalCount: 16,
				isPending: false,
				onPageChange: vi.fn(),
				onPageSizeChange: vi.fn(),
			};
			const secondPage = posts.map((post, index) => ({ ...post, id: `page2_${index}` }));
			const screen = await render(<ContentList {...props} pagination={pagination} />);
			await rowCheckbox("Post 3").click();
			await screen.rerender(
				<ContentList {...props} items={secondPage} pagination={{ ...pagination, page: 2 }} />,
			);
			await screen.rerender(<ContentList {...props} pagination={pagination} />);

			await rowCheckbox("Post 6").click({ modifiers: ["Shift"] });
			expect(selectedTitles()).toEqual(["Post 3", "Post 6"]);
			await rowCheckbox("Post 8").click({ modifiers: ["Shift"] });

			await expect.element(screen.getByText("4 selected")).toBeInTheDocument();
			expect(selectedTitles()).toEqual(["Post 3", "Post 6", "Post 7", "Post 8"]);
		});
	});

	describe("trash selection", () => {
		const trashed = ["One", "Two", "Three", "Four"].map((title, index) =>
			makeTrashedItem({ id: `t${index + 1}`, data: { title } }),
		);

		it("restores the selected entries and keeps the failed ones selected", async () => {
			const onBulkRestore = vi.fn().mockResolvedValue(["t2"]);
			const screen = await render(
				<ContentList {...defaultProps} trashedItems={trashed} onBulkRestore={onBulkRestore} />,
			);
			await screen.getByRole("tab", { name: /Trash/ }).click();
			await screen.getByRole("checkbox", { name: "Select One" }).click();
			await screen.getByRole("checkbox", { name: "Select Three" }).click({ modifiers: ["Shift"] });

			await screen.getByRole("button", { name: "Restore", exact: true }).click();

			expect(onBulkRestore).toHaveBeenCalledWith(["t1", "t2", "t3"]);
			await expect.element(screen.getByRole("status")).toHaveTextContent("1 selected");
			await expect.element(screen.getByRole("checkbox", { name: "Select Two" })).toBeChecked();
		});

		it("permanently deletes the selected entries after a confirmation that opens on Cancel", async () => {
			const onBulkPermanentDelete = vi.fn().mockResolvedValue(["t4"]);
			const screen = await render(
				<ContentList
					{...defaultProps}
					trashedItems={trashed}
					onBulkPermanentDelete={onBulkPermanentDelete}
				/>,
			);
			await screen.getByRole("tab", { name: /Trash/ }).click();
			await screen.getByRole("checkbox", { name: "Select Three" }).click();
			await screen.getByRole("checkbox", { name: "Select Four" }).click();

			await screen.getByRole("button", { name: "Delete permanently" }).click();
			const dialog = screen.getByRole("dialog", { name: "Delete Permanently?" });
			await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
			dialog.getByRole("button", { name: "Delete Permanently" }).element().click();

			expect(onBulkPermanentDelete).toHaveBeenCalledWith(["t3", "t4"]);
			await expect.element(screen.getByRole("status")).toHaveTextContent("1 selected");
			await expect.element(screen.getByRole("checkbox", { name: "Select Four" })).toBeChecked();
		});
	});

	describe("bulk delete", () => {
		it("closes the confirmation dialog when the user confirms", async () => {
			const onBulkDelete = vi.fn((ids: string[]) => Promise.resolve(ids));
			const items = [makeItem({ id: "a", data: { title: "Alpha" } })];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onBulkDelete={onBulkDelete} />,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();

			await screen.getByRole("button", { name: "Move to trash", exact: true }).click();
			await expect.element(screen.getByRole("dialog", { name: "Move to Trash?" })).toBeVisible();
			// Direct DOM click to bypass Base UI inert overlay
			screen.getByRole("button", { name: "Move to Trash", exact: true }).element().click();

			expect(onBulkDelete).toHaveBeenCalledWith(["a"]);
			await expect
				.element(screen.getByRole("dialog", { name: "Move to Trash?" }))
				.not.toBeInTheDocument();
			await expect.element(screen.getByText("1 selected")).toBeInTheDocument();
		});

		it("moves the selected entries to trash with Enter", async () => {
			const onBulkDelete = vi.fn((ids: string[]) => Promise.resolve(ids));
			const items = [
				makeItem({ id: "a", data: { title: "Alpha" } }),
				makeItem({ id: "b", data: { title: "Bravo" } }),
			];
			const screen = await render(
				<ContentList {...defaultProps} items={items} onBulkDelete={onBulkDelete} />,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			await screen.getByRole("checkbox", { name: "Select Bravo" }).click();
			screen.getByRole("button", { name: "Move to trash", exact: true }).element().focus();

			await userEvent.keyboard("{Enter}");
			await expect
				.element(
					screen
						.getByRole("dialog", { name: "Move to Trash?" })
						.getByRole("button", { name: "Move to Trash", exact: true }),
				)
				.toHaveFocus();
			await userEvent.keyboard("{Enter}");

			expect(onBulkDelete).toHaveBeenCalledWith(["a", "b"]);
		});
	});

	describe("bulk publish and set to draft", () => {
		const items = [
			makeItem({ id: "a", data: { title: "Alpha" } }),
			makeItem({ id: "b", data: { title: "Bravo" } }),
		];

		it("publishes the selected entries with Enter", async () => {
			const onBulkPublish = vi.fn((_ids: string[]) => Promise.resolve([]));
			const screen = await render(
				<ContentList {...defaultProps} items={items} onBulkPublish={onBulkPublish} />,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			await screen.getByRole("checkbox", { name: "Select Bravo" }).click();
			screen.getByRole("button", { name: "Publish", exact: true }).element().focus();

			await userEvent.keyboard("{Enter}");
			const dialog = screen.getByRole("dialog", { name: "Publish 2 items?" });
			await expect
				.element(dialog.getByRole("button", { name: "Publish", exact: true }))
				.toHaveFocus();
			expect(onBulkPublish).not.toHaveBeenCalled();
			await userEvent.keyboard("{Enter}");

			expect(onBulkPublish).toHaveBeenCalledWith(["a", "b"]);
			await expect.element(dialog).not.toBeInTheDocument();
		});

		it("opens bulk Publish on Cancel when a selected entry is scheduled", async () => {
			const onBulkPublish = vi.fn((_ids: string[]) => Promise.resolve([]));
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[
						items[0]!,
						{ ...items[1]!, status: "scheduled", scheduledAt: "2099-01-01T00:00:00Z" },
					]}
					onBulkPublish={onBulkPublish}
				/>,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			await screen.getByRole("checkbox", { name: "Select Bravo" }).click();
			screen.getByRole("button", { name: "Publish", exact: true }).element().focus();

			await userEvent.keyboard("{Enter}");
			const dialog = screen.getByRole("dialog", { name: "Publish 2 items?" });
			await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
			await expect
				.element(dialog)
				.toHaveTextContent("This removes their schedules and publishes them immediately.");
			await userEvent.keyboard("{Enter}");

			await expect.element(dialog).not.toBeInTheDocument();
			expect(onBulkPublish).not.toHaveBeenCalled();
		});

		it("opens bulk Set to draft on Cancel when a selected entry is scheduled", async () => {
			const onBulkUnpublish = vi.fn((_ids: string[]) => Promise.resolve([]));
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[
						items[0]!,
						{ ...items[1]!, status: "scheduled", scheduledAt: "2099-01-01T00:00:00Z" },
					]}
					onBulkUnpublish={onBulkUnpublish}
				/>,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			await screen.getByRole("checkbox", { name: "Select Bravo" }).click();
			screen.getByRole("button", { name: "Set to draft", exact: true }).element().focus();

			await userEvent.keyboard("{Enter}");
			const dialog = screen.getByRole("dialog", { name: "Set 2 items to draft?" });
			await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
			await expect.element(dialog).toHaveTextContent("This removes their schedules.");
			await userEvent.keyboard("{Enter}");

			await expect.element(dialog).not.toBeInTheDocument();
			expect(onBulkUnpublish).not.toHaveBeenCalled();
		});

		it("sets the selected entries to draft with Enter", async () => {
			const onBulkUnpublish = vi.fn((_ids: string[]) => Promise.resolve([]));
			const screen = await render(
				<ContentList {...defaultProps} items={items} onBulkUnpublish={onBulkUnpublish} />,
			);
			await screen.getByRole("checkbox", { name: "Select Alpha" }).click();
			screen.getByRole("button", { name: "Set to draft", exact: true }).element().focus();

			await userEvent.keyboard("{Enter}");
			const dialog = screen.getByRole("dialog", { name: "Set 1 item to draft?" });
			await expect
				.element(dialog.getByRole("button", { name: "Set to draft", exact: true }))
				.toHaveFocus();
			expect(onBulkUnpublish).not.toHaveBeenCalled();
			await userEvent.keyboard("{Enter}");

			expect(onBulkUnpublish).toHaveBeenCalledWith(["a"]);
			await expect.element(dialog).not.toBeInTheDocument();
		});
	});

	describe("numbered pages", () => {
		function makePagination(overrides: Partial<ListPagination> = {}): ListPagination {
			return {
				page: 1,
				perPage: 20,
				totalCount: 143,
				isPending: false,
				onPageChange: vi.fn(),
				onPageSizeChange: vi.fn(),
				...overrides,
			};
		}

		function makePosts(from: number, count: number) {
			return Array.from({ length: count }, (_, index) =>
				makeItem({ id: `post_${from + index}`, data: { title: `Post ${from + index}` } }),
			);
		}

		it("renders the whole server page with the media footer", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={makePosts(1, 50)}
					pagination={makePagination({ perPage: 50 })}
					hasMore
					onLoadMore={vi.fn()}
				/>,
			);

			await expect.element(screen.getByText("Showing 1-50 of 143")).toBeInTheDocument();
			await expect.element(screen.getByText("Post 50")).toBeInTheDocument();
			await expect
				.element(screen.getByRole("navigation", { name: "Posts pagination" }))
				.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Load More" }).query()).toBeNull();
		});

		it("shows the loading row, not the empty state, while an empty page loads", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[]}
					pagination={makePagination({ totalCount: 0, isPending: true })}
				/>,
			);

			await expect.element(screen.getByText("Loading...")).toBeInTheDocument();
			expect(screen.getByText(NO_POSTS_YET_REGEX).query()).toBeNull();
			expect(screen.getByRole("navigation", { name: "Posts pagination" }).query()).toBeNull();
		});

		it("keeps the sort headers usable but locks the rows while a page loads", async () => {
			const posts = makePosts(1, 2);
			const props = {
				...defaultProps,
				items: posts,
				sort: { field: "updatedAt", direction: "desc" } as const,
				onSortChange: vi.fn(),
				onBulkDelete: vi.fn(),
			};
			const screen = await render(<ContentList {...props} pagination={makePagination()} />);
			const sortByTitle = screen.getByRole("button", { name: "Title" });
			sortByTitle.element().focus();

			await screen.rerender(
				<ContentList {...props} pagination={makePagination({ isPending: true })} />,
			);
			// The browser moves focus out of an inert subtree on its next rendering update.
			await new Promise(requestAnimationFrame);
			await new Promise(requestAnimationFrame);

			expect(document.activeElement).toBe(sortByTitle.element());
			const rowCheckbox = screen.getByRole("checkbox", { name: "Select Post 1" }).element();
			rowCheckbox.focus();
			expect(document.activeElement).not.toBe(rowCheckbox);
		});

		it("keeps selections from other pages for bulk actions", async () => {
			const onBulkPublish = vi.fn().mockResolvedValue([]);
			const props = { ...defaultProps, onBulkPublish };
			const screen = await render(
				<ContentList {...props} items={makePosts(1, 20)} pagination={makePagination()} />,
			);
			await screen.getByRole("checkbox", { name: "Select Post 3" }).click();

			await screen.rerender(
				<ContentList
					{...props}
					items={makePosts(21, 20)}
					pagination={makePagination({ page: 2 })}
				/>,
			);
			await screen.getByRole("checkbox", { name: "Select Post 22" }).click();
			await screen.getByRole("button", { name: "Publish", exact: true }).click();
			const confirm = screen
				.getByRole("dialog", { name: "Publish 2 items?" })
				.getByRole("button", { name: "Publish", exact: true });
			await expect.element(confirm).toBeVisible();
			confirm.element().click();

			expect(onBulkPublish).toHaveBeenCalledWith(["post_3", "post_22"]);
		});

		it.each([
			["the status filter", { statusFilter: "draft" as const }],
			["the collection", { collection: "pages", collectionLabel: "Pages" }],
		])("clears selections when %s changes", async (_change, changedProps) => {
			const props = {
				...defaultProps,
				items: makePosts(1, 2),
				onBulkDelete: vi.fn(),
				onStatusFilterChange: vi.fn(),
				pagination: makePagination(),
			};
			const screen = await render(<ContentList {...props} />);
			await screen.getByRole("checkbox", { name: "Select Post 1" }).click();
			await expect.element(screen.getByText("1 selected")).toBeInTheDocument();

			await screen.rerender(<ContentList {...props} {...changedProps} />);

			await expect.element(screen.getByText("1 selected")).not.toBeInTheDocument();
		});

		it("lists rows selected on another page in the bulk-tag dialog", async () => {
			const props = {
				...defaultProps,
				bulkTagTaxonomies: [{ name: "tag", label: "Tags", labelSingular: "Tag" }],
			};
			const screen = await render(
				<ContentList {...props} items={makePosts(1, 20)} pagination={makePagination()} />,
			);
			await screen.getByRole("checkbox", { name: "Select Post 3" }).click();
			await screen.rerender(
				<ContentList
					{...props}
					items={makePosts(21, 20)}
					pagination={makePagination({ page: 2 })}
				/>,
			);

			await screen.getByRole("button", { name: "Add tag" }).click();

			await expect
				.element(screen.getByRole("dialog").getByText("Post 3", { exact: true }))
				.toBeInTheDocument();
		});

		it("pages the trash with its own footer", async () => {
			const trashedItems = Array.from({ length: 20 }, (_, index) =>
				makeTrashedItem({ id: `trashed_${index}`, data: { title: `Old ${index}` } }),
			);
			const screen = await render(
				<ContentList
					{...defaultProps}
					trashedItems={trashedItems}
					trashedCount={25}
					trashPagination={makePagination({ totalCount: 25 })}
					hasMoreTrashed
					onLoadMoreTrashed={vi.fn()}
				/>,
			);

			await screen.getByRole("tab", { name: /Trash/ }).click();

			await expect.element(screen.getByText("Showing 1-20 of 25")).toBeInTheDocument();
			await expect
				.element(screen.getByRole("navigation", { name: "Trash pagination" }))
				.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Load More" }).query()).toBeNull();
		});
	});

	describe("bylines column", () => {
		function credit(id: string, displayName: string, avatarStorageKey: string | null = null) {
			return {
				byline: {
					id,
					slug: id,
					displayName,
					bio: null,
					avatarMediaId: avatarStorageKey ? `media_${id}` : null,
					avatarStorageKey,
					websiteUrl: null,
					userId: null,
					isGuest: false,
					createdAt: "2025-01-01T00:00:00Z",
					updatedAt: "2025-01-01T00:00:00Z",
					locale: "en",
					translationGroup: null,
				},
				sortOrder: 0,
				roleLabel: null,
				source: "explicit" as const,
			};
		}

		it("shows the first byline and how many more, and names them all to screen readers", async () => {
			const items = [
				makeItem({ bylines: [credit("ada", "Ada Lovelace"), credit("grace", "Grace Hopper")] }),
			];
			await render(<ContentList {...defaultProps} items={items} />);

			const cell = firstRowCell("Bylines");
			await expect.element(cell.getByText("Ada Lovelace", { exact: true })).toBeVisible();
			await expect.element(cell.getByText("+1", { exact: true })).toBeVisible();
			await expect.element(cell).toHaveAccessibleName("Ada Lovelace and Grace Hopper");
		});

		it("leaves the cell empty for an entry without bylines", async () => {
			const items = [makeItem({ bylines: [] })];
			await render(<ContentList {...defaultProps} items={items} />);

			await expect.element(firstRowCell("Bylines")).toBeEmptyDOMElement();
		});

		it("marks a byline inferred from the entry's author as automatic", async () => {
			const items = [
				makeItem({ bylines: [{ ...credit("dev", "Dev Admin"), source: "inferred" as const }] }),
			];
			await render(<ContentList {...defaultProps} items={items} />);

			const cell = firstRowCell("Bylines");
			await expect.element(cell.getByText("(automatic)", { exact: true })).toBeVisible();
			await expect.element(cell).toHaveAccessibleName("Dev Admin (automatic)");
		});

		it("shows at most three avatars and counts the rest", async () => {
			const names = [
				"Ada Lovelace",
				"Grace Hopper",
				"Alan Turing",
				"Edsger Dijkstra",
				"Barbara Liskov",
			];
			const items = [
				makeItem({ bylines: names.map((name, index) => credit(`byline_${index}`, name)) }),
			];
			await render(<ContentList {...defaultProps} items={items} />);

			const cell = firstRowCell("Bylines");
			await expect.element(cell.getByText("+4", { exact: true })).toBeVisible();
			expect(cell.element().querySelectorAll("[data-byline-avatar]")).toHaveLength(3);
		});

		it("loads a small rendition of a byline's avatar, then the original if that fails", async () => {
			const requested: string[] = [];
			const recordFailure = (event: Event) => {
				if (event.target instanceof HTMLImageElement) requested.push(event.target.src);
			};
			document.addEventListener("error", recordFailure, true);
			try {
				const items = [makeItem({ bylines: [credit("ada", "Ada Lovelace", "ada.png")] })];
				await render(<ContentList {...defaultProps} items={items} />);

				const original = `${location.origin}/_emdash/api/media/file/ada.png`;
				await expect.poll(() => requested).toHaveLength(2);
				const rendition = new URL(requested[0]!);
				expect(rendition.pathname).toBe("/_image");
				expect(rendition.searchParams.get("href")).toBe(original);
				expect(rendition.searchParams.get("w")).toBe("40");
				expect(requested[1]).toBe(original);
			} finally {
				document.removeEventListener("error", recordFailure, true);
			}
		});
	});

	describe("date column sources", () => {
		it.each([
			["UTC", "2026-11-25T02:32:22.335Z", "11/25/2026"],
			["Not/AZone", "2026-11-25T02:32:22.335Z", "11/25/2026"],
			["Asia/Tokyo", "2026-11-24T20:00", "11/24/2026"],
			["America/Los_Angeles", "2018-07-04", "7/4/2018"],
			["America/New_York", "2026-11-25T02:32:22.335Z", "11/24/2026"],
			["America/New_York", "2026-07-01T02:30:00Z", "6/30/2026"],
			["America/Los_Angeles", "2026-11-25T06:32:22.335Z", "11/24/2026"],
			["Asia/Tokyo", "2026-07-01T23:30:00Z", "7/2/2026"],
		])("formats datetime fields in site timezone %s", async (timezone, value, expected) => {
			await render(
				<ContentList
					{...defaultProps}
					timezone={timezone}
					dateField="event_date"
					listColumns={[{ slug: "event_date", label: "Event date", kind: "datetime" }]}
					items={[makeItem({ data: { title: "Event", event_date: value } })]}
				/>,
			);
			await expect.element(firstRowCell("Event date")).toHaveTextContent(expected);
			await expect.element(firstRowCell("Date")).toHaveTextContent(expected);
		});

		it("uses UTC by default for a datetime Date source without a custom column", async () => {
			await render(
				<ContentList
					{...defaultProps}
					dateField="event_date"
					items={[makeItem({ data: { title: "Event", event_date: "2026-11-25T02:32:22Z" } })]}
				/>,
			);
			await expect.element(firstRowCell("Date")).toHaveTextContent("11/25/2026");
		});

		it.each([undefined, "createdAt", "updatedAt", "publishedAt", "event_date"])(
			"keeps system dates in browser timezone for %s",
			async (dateField) => {
				await render(
					<ContentList
						{...defaultProps}
						timezone="Asia/Tokyo"
						dateField={dateField}
						items={[
							makeItem({
								createdAt: "2026-11-25T02:32:22Z",
								updatedAt: "2026-11-25T02:32:22Z",
								publishedAt: "2026-11-25T02:32:22Z",
								data: { title: "Event", event_date: "invalid" },
							}),
						]}
					/>,
				);
				await expect.element(firstRowCell("Date")).toHaveTextContent("11/24/2026");
			},
		);

		it("preserves a date-only Date source when the site timezone differs", async () => {
			await render(
				<ContentList
					{...defaultProps}
					timezone="America/Los_Angeles"
					dateField="event_date"
					items={[makeItem({ data: { title: "Event", event_date: "2018-07-04" } })]}
				/>,
			);
			await expect.element(firstRowCell("Date")).toHaveTextContent("7/4/2018");
		});

		it.each([
			["publishedAt", "3/14/2015"],
			["createdAt", "1/1/2020"],
			["updatedAt", "9/1/2026"],
			["event_date", "7/4/2018"],
		])("displays and sorts by %s", async (dateField, expectedDate) => {
			const onSortChange = vi.fn();
			const screen = await render(
				<ContentList
					{...defaultProps}
					dateField={dateField}
					items={[
						makeItem({
							data: {
								title: "Archive article",
								event_date: "2018-07-04",
								publishedAt: "1999-01-01",
							},
							publishedAt: "2015-03-15 02:00:00",
							createdAt: "2020-01-01 12:00:00",
							updatedAt: "2026-09-01 12:00:00",
						}),
					]}
					sort={{ field: dateField, direction: "desc" }}
					onSortChange={onSortChange}
				/>,
			);
			await expect.element(firstRowCell("Date")).toHaveTextContent(expectedDate);
			await expect
				.element(screen.getByRole("columnheader", { name: "Date", exact: true }))
				.toHaveAttribute("aria-sort", "descending");
			await screen.getByRole("button", { name: "Date", exact: true }).click();
			expect(onSortChange).toHaveBeenCalledWith({ field: dateField, direction: "asc" });
		});

		it.each([undefined, "publishedAt", "event_date"])(
			"falls back to last updated for a missing %s date",
			async (dateField) => {
				await render(
					<ContentList
						{...defaultProps}
						dateField={dateField}
						items={[makeItem({ updatedAt: "2026-09-01 12:00:00" })]}
					/>,
				);
				await expect.element(firstRowCell("Date")).toHaveTextContent("9/1/2026");
			},
		);
	});

	it.each(["publishedAt", "event_date"])("falls back for an invalid %s date", async (dateField) => {
		await render(
			<ContentList
				{...defaultProps}
				dateField={dateField}
				items={[
					makeItem({
						publishedAt: "not-a-date",
						data: { title: "Post", event_date: "not-a-date" },
						updatedAt: "2026-09-01 12:00:00",
					}),
				]}
			/>,
		);
		await expect.element(firstRowCell("Date")).toHaveTextContent("9/1/2026");
	});

	describe("sortable headers", () => {
		it("calls onSortChange when a header is clicked", async () => {
			const onSortChange = vi.fn();
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					sort={{ field: "updatedAt", direction: "desc" }}
					onSortChange={onSortChange}
				/>,
			);

			await screen.getByRole("button", { name: "Title" }).click();

			expect(onSortChange).toHaveBeenCalledWith({ field: "title", direction: "desc" });
		});

		it("toggles direction when clicking the active column", async () => {
			const onSortChange = vi.fn();
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					sort={{ field: "title", direction: "desc" }}
					onSortChange={onSortChange}
				/>,
			);

			await screen.getByRole("button", { name: "Title", exact: true }).click();

			expect(onSortChange).toHaveBeenCalledWith({ field: "title", direction: "asc" });
		});

		it("exposes sort state via aria-sort on the active header", async () => {
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={items}
					sort={{ field: "title", direction: "asc" }}
					onSortChange={vi.fn()}
				/>,
			);

			const titleHeader = screen.getByRole("columnheader", { name: "Title", exact: true });
			const statusHeader = screen.getByRole("columnheader", { name: "Status", exact: true });
			await expect.element(titleHeader).toHaveAttribute("aria-sort", "ascending");
			// Inactive columns explicitly advertise "none" so the header still
			// announces as sortable.
			await expect.element(statusHeader).toHaveAttribute("aria-sort", "none");
		});

		it("falls back to static headers when onSortChange is not provided", async () => {
			const items = [makeItem({ id: "1", data: { title: "Post" } })];
			const screen = await render(<ContentList {...defaultProps} items={items} />);

			// The header must not render as a button — it's just a label.
			expect(screen.getByRole("button", { name: "Title" }).query()).toBeNull();
		});

		it("keeps configured custom columns display-only", async () => {
			const screen = await render(
				<ContentList
					{...defaultProps}
					items={[makeItem({ data: { title: "Post", priority: "urgent" } })]}
					listColumns={[{ slug: "priority", label: "Priority", kind: "string" }]}
					sort={{ field: "title", direction: "asc" }}
					onSortChange={vi.fn()}
				/>,
			);

			await expect
				.element(screen.getByRole("columnheader", { name: "Priority" }))
				.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Priority" }).query()).toBeNull();
		});
	});

	describe("trusted plugin columns", () => {
		function listWithColumns(
			columns: readonly ContentListColumnExtension[],
			props: Partial<React.ComponentProps<typeof ContentList>> = {},
		) {
			const pluginAdmins: PluginAdmins = {
				"editorial-workflow": { contentListColumns: columns },
			};
			return (
				<PluginAdminProvider pluginAdmins={pluginAdmins}>
					<ContentList
						{...defaultProps}
						items={[makeItem({ data: { title: "Plugin Post", reviewStatus: "Needs review" } })]}
						pluginStates={{ "editorial-workflow": { enabled: true } }}
						{...props}
					/>
				</PluginAdminProvider>
			);
		}

		function renderWithColumns(
			columns: readonly ContentListColumnExtension[],
			props: Partial<React.ComponentProps<typeof ContentList>> = {},
		) {
			return render(listWithColumns(columns, props));
		}

		it("renders contributed headers and cells inside the host table", async () => {
			function ReviewStatusCell({ item }: { item: ContentItem }) {
				return <span>{String(item.data.reviewStatus)}</span>;
			}

			const screen = await renderWithColumns([
				{
					id: "review-status",
					label: "Review status",
					cell: ReviewStatusCell,
				},
			]);

			await expect
				.element(screen.getByRole("columnheader", { name: "Review status" }))
				.toBeVisible();
			await expect.element(screen.getByText("Needs review")).toBeVisible();
			await expect.element(screen.getByText("Plugin Post")).toBeVisible();
		});

		it("renders an untranslated label without invoking Lingui's compiler", async () => {
			const localI18n = setupI18n({ locale: "en", messages: { en: enMessages } });
			localI18n.setMessagesCompiler(undefined as never);
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				const screen = await render(
					listWithColumns([{ id: "review-status", label: "Review status", cell: () => null }]),
					{
						wrapper: ({ children }) => <I18nProvider i18n={localI18n}>{children}</I18nProvider>,
					},
				);

				await expect
					.element(screen.getByRole("columnheader", { name: "Review status" }))
					.toBeVisible();
				expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Review status"));
			} finally {
				warn.mockRestore();
			}
		});

		it("translates a contributed label found in the active catalog", async () => {
			const localI18n = setupI18n({
				locale: "en",
				messages: { en: { ...enMessages, "Review status": ["Prüfstatus"] } },
			});
			localI18n.setMessagesCompiler(undefined as never);
			const screen = await render(
				listWithColumns([{ id: "review-status", label: "Review status", cell: () => null }]),
				{
					wrapper: ({ children }) => <I18nProvider i18n={localI18n}>{children}</I18nProvider>,
				},
			);

			await expect.element(screen.getByRole("columnheader", { name: "Prüfstatus" })).toBeVisible();
		});

		it("updates contributed header labels when the shared catalog changes", async () => {
			const previousLocale = i18n.locale;
			const translatedLabel = "حالة المراجعة";

			try {
				const screen = await renderWithColumns([
					{ id: "review-status", label: "Review status", cell: () => null },
				]);
				await expect
					.element(screen.getByRole("columnheader", { name: "Review status" }))
					.toBeVisible();

				i18n.load("ar", { "Review status": translatedLabel });
				i18n.activate("ar");

				await expect
					.element(screen.getByRole("columnheader", { name: translatedLabel }))
					.toBeVisible();
				await expect.element(screen.getByText(translatedLabel)).toBeVisible();
			} finally {
				i18n.activate(previousLocale);
			}
		});

		it("localizes a contributed header's render fallback", async () => {
			const previousLocale = i18n.locale;
			const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
			const translatedLabel = "حالة المراجعة";
			i18n.load("ar", { "Review status": translatedLabel });
			i18n.activate("ar");

			function BrokenHeader(): React.ReactNode {
				throw new Error("render failed");
			}

			try {
				const screen = await renderWithColumns([
					{
						id: "review-status",
						label: "Review status",
						header: BrokenHeader,
						cell: () => null,
					},
				]);

				await expect.element(screen.getByText(translatedLabel)).toBeVisible();
			} finally {
				i18n.activate(previousLocale);
				error.mockRestore();
			}
		});

		it("passes the current visible page to contributed cells", async () => {
			const pages: string[][] = [];
			const items = Array.from({ length: 21 }, (_, index) =>
				makeItem({
					id: `item-${index}`,
					data: { title: `Post ${index + 1}` },
				}),
			);
			function PageCell({ item, visibleItems }: ContentListColumnCellContext) {
				if (item.id === "item-0" || item.id === "item-20") {
					pages.push(visibleItems.map((visibleItem) => visibleItem.id));
				}
				return null;
			}

			const screen = await renderWithColumns(
				[{ id: "page", label: "Page context", cell: PageCell }],
				{ items },
			);

			expect(pages).toContainEqual(items.slice(0, 20).map((item) => item.id));
			await screen.getByRole("button", { name: "Next page" }).click();
			await expect.element(screen.getByText("Post 21")).toBeVisible();
			expect(pages).toContainEqual(["item-20"]);
		});

		it("preserves contributed cell state when an existing row updates", async () => {
			let mounts = 0;
			function StatefulCell({ item }: ContentListColumnCellContext) {
				const [mount] = React.useState(() => ++mounts);
				return (
					<span>
						{String(item.data.title)}:mount-{mount}
					</span>
				);
			}
			const columns = [{ id: "stateful", label: "Stateful", cell: StatefulCell }] as const;
			const screen = await renderWithColumns(columns, {
				items: [
					makeItem({
						id: "item-1",
						updatedAt: "2025-01-02T00:00:00Z",
						data: { title: "Before update" },
					}),
				],
			});

			await expect.element(screen.getByText("Before update:mount-1")).toBeVisible();
			await screen.rerender(
				listWithColumns(columns, {
					items: [
						makeItem({
							id: "item-1",
							updatedAt: "2025-01-03T00:00:00Z",
							data: { title: "After update" },
						}),
					],
				}),
			);

			await expect.element(screen.getByText("After update:mount-1")).toBeVisible();
			expect(mounts).toBe(1);
		});

		it("retries a failed cell when an existing row updates", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
			let shouldThrow = true;
			function FlakyCell({ item }: ContentListColumnCellContext) {
				if (shouldThrow) throw new Error("render failed");
				return <span data-testid="flaky-cell">{String(item.data.title)}</span>;
			}
			const columns = [{ id: "flaky", label: "Flaky", cell: FlakyCell }] as const;
			const screen = await renderWithColumns(columns, {
				items: [
					makeItem({
						id: "item-1",
						updatedAt: "2025-01-02T00:00:00Z",
						data: { title: "Before update" },
					}),
				],
			});

			await expect.element(screen.getByText("Plugin column unavailable")).toBeInTheDocument();
			shouldThrow = false;
			await screen.rerender(
				listWithColumns(columns, {
					items: [
						makeItem({
							id: "item-1",
							updatedAt: "2025-01-03T00:00:00Z",
							data: { title: "After update" },
						}),
					],
				}),
			);

			await expect.element(screen.getByTestId("flaky-cell")).toHaveTextContent("After update");
			error.mockRestore();
		});

		it("keeps configured and plugin columns aligned in rows and empty states", async () => {
			function ReviewStatusCell({ item }: { item: ContentItem }) {
				return <span>{String(item.data.reviewStatus)}</span>;
			}
			const columns = [
				{
					id: "review-status",
					label: "Review status",
					cell: ReviewStatusCell,
				},
			] as const;
			const listColumns = [{ slug: "ticket_number", label: "Ticket", kind: "string" }];
			const screen = await renderWithColumns(columns, {
				items: [
					makeItem({
						data: {
							title: "Plugin Post",
							ticket_number: "SUP-1042",
							reviewStatus: "Needs review",
						},
					}),
				],
				listColumns,
			});

			await expect.element(screen.getByRole("columnheader", { name: "Ticket" })).toBeVisible();
			await expect
				.element(screen.getByRole("columnheader", { name: "Review status" }))
				.toBeVisible();
			await expect.element(screen.getByText("SUP-1042")).toBeVisible();
			await expect.element(screen.getByText("Needs review")).toBeVisible();

			await screen.rerender(listWithColumns(columns, { items: [], isLoading: true, listColumns }));
			await expect
				.element(screen.getByRole("cell", { name: "Loading..." }))
				.toHaveAttribute("colspan", "7");
		});

		it("isolates broken headers and cells while healthy columns and core rows remain", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
			function Broken(): React.ReactNode {
				throw new Error("render failed");
			}
			function HealthyCell() {
				return <span>Healthy value</span>;
			}

			const screen = await renderWithColumns([
				{ id: "broken", label: "Broken fallback", header: Broken, cell: Broken },
				{ id: "healthy", label: "Healthy", cell: HealthyCell },
			]);

			await expect.element(screen.getByText("Broken fallback")).toBeVisible();
			const unavailableCell = screen.getByRole("cell", {
				name: "Plugin column unavailable",
			});
			await expect.element(unavailableCell).toHaveTextContent("-");
			const visualFallback = unavailableCell.element().querySelector('[aria-hidden="true"]');
			expect(visualFallback).toHaveTextContent("-");
			await expect.element(screen.getByText("Healthy value")).toBeVisible();
			await expect.element(screen.getByText("Plugin Post")).toBeVisible();
			expect(error).toHaveBeenCalled();
			error.mockRestore();
		});

		it("retries a failed cell when the row locale changes", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
			let shouldThrow = true;
			function LocaleCell({ item }: { item: ContentItem }) {
				if (shouldThrow) throw new Error("render failed");
				return <span>{item.locale}</span>;
			}
			const columns = [{ id: "locale", label: "Locale", cell: LocaleCell }] as const;
			const screen = await renderWithColumns(columns, {
				items: [makeItem({ locale: "en" })],
			});

			await expect.element(screen.getByText("Plugin column unavailable")).toBeInTheDocument();
			shouldThrow = false;
			await screen.rerender(listWithColumns(columns, { items: [makeItem({ locale: "fr" })] }));

			await expect.element(screen.getByText("fr")).toBeVisible();
			error.mockRestore();
		});

		it("extends loading and empty-state colspans", async () => {
			function Cell(): React.ReactNode {
				return null;
			}
			const screen = await renderWithColumns(
				[{ id: "review-status", label: "Review status", cell: Cell }],
				{
					items: [],
					isLoading: true,
				},
			);

			await expect
				.element(screen.getByRole("cell", { name: "Loading..." }))
				.toHaveAttribute("colspan", "6");
		});

		it("does not render contributed columns in Trash", async () => {
			function Cell() {
				return <span>Plugin value</span>;
			}
			const screen = await renderWithColumns(
				[{ id: "review-status", label: "Review status", cell: Cell }],
				{
					trashedItems: [makeTrashedItem({ data: { title: "Deleted" } })],
				},
			);

			await screen.getByText("Trash").click();
			await expect
				.element(firstRowCell("Title").getByText("Deleted", { exact: true }))
				.toBeVisible();
			expect(screen.getByRole("columnheader", { name: "Review status" }).query()).toBeNull();
			expect(screen.getByText("Plugin value").query()).toBeNull();
		});
	});
});
