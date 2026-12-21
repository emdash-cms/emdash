import { Sidebar } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { ContentList } from "../../src/components/ContentList.js";
import type { ContentAuthor, ContentItem, TrashedContentItem } from "../../src/lib/api";
import { PluginAdminProvider, type PluginAdmins } from "../../src/lib/plugin-context.js";
import { render } from "../utils/render.js";

const entryDate = new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(
	new Date("2026-01-02T00:00:00Z"),
);

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({
			children,
			to,
			params: _params,
			search: _search,
			...props
		}: {
			children: React.ReactNode;
			to?: string;
			params?: Record<string, string>;
			search?: Record<string, unknown>;
			[key: string]: unknown;
		}) => (
			<a href={typeof to === "string" ? to : "#"} {...props}>
				{children}
			</a>
		),
	};
});

const posts: ContentItem[] = Array.from({ length: 50 }, (_, index) => ({
	id: `post-${index}`,
	type: "posts",
	slug: `post-${index}`,
	status: "draft",
	data: { title: `Post ${index}` },
	authorId: "user-1",
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-02T00:00:00Z",
	publishedAt: null,
	scheduledAt: null,
	liveRevisionId: null,
	draftRevisionId: null,
}));

function credit(id: string, displayName: string) {
	return {
		byline: {
			id,
			slug: id,
			displayName,
			bio: null,
			avatarMediaId: null,
			avatarStorageKey: null,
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

function pagination(totalCount: number) {
	return {
		page: 1,
		perPage: 50,
		totalCount,
		isPending: false,
		onPageChange: vi.fn(),
		onPageSizeChange: vi.fn(),
	};
}

afterEach(async () => {
	await page.viewport(1280, 800);
});

describe("Content list pagination layout", () => {
	it("aligns a short list with the sidebar footer", async () => {
		const screen = await render(
			<div style={{ display: "flex", height: "100vh" }}>
				<aside style={{ display: "flex", flexDirection: "column", width: 260, flexShrink: 0 }}>
					<div style={{ flex: 1 }} />
					<Sidebar.Footer data-testid="sidebar-footer">My Blog</Sidebar.Footer>
				</aside>
				<main style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 24 }}>
					<ContentList
						collection="posts"
						collectionLabel="Posts"
						items={posts.slice(0, 3)}
						pagination={pagination(3)}
					/>
				</main>
			</div>,
		);
		const main = screen.getByRole("main").element();
		const footer = screen.getByRole("combobox", { name: "Page size" }).element().closest("footer")!;
		const sidebarFooter = screen.getByTestId("sidebar-footer").element().getBoundingClientRect();

		const bounds = footer.getBoundingClientRect();
		expect(main.scrollHeight).toBe(main.clientHeight);
		expect(bounds.bottom).toBeCloseTo(sidebarFooter.bottom, 0);
		expect(bounds.height).toBeCloseTo(sidebarFooter.height, 0);
	});

	it.each([
		{ width: 1280, direction: "ltr" },
		{ width: 320, direction: "rtl" },
	])(
		"keeps pagination visible while scrolling at $width px in $direction",
		async ({ width, direction }) => {
			await page.viewport(width, 800);
			const screen = await render(
				<main dir={direction} style={{ height: 600, overflowY: "auto", padding: 24 }}>
					<ContentList
						collection="posts"
						collectionLabel="Posts"
						items={posts}
						pagination={pagination(50)}
					/>
				</main>,
			);
			const main = screen.getByRole("main").element() as HTMLElement;
			const navigation = screen.getByRole("navigation", { name: "Posts pagination" }).element();
			const footer = navigation.closest("footer")!;
			const viewport = main.getBoundingClientRect();

			function expectPaginationInView() {
				expect(footer.getBoundingClientRect().bottom).toBeCloseTo(viewport.bottom, 0);
				const bounds = navigation.getBoundingClientRect();
				expect(bounds.top).toBeGreaterThanOrEqual(viewport.top);
				expect(bounds.bottom).toBeLessThanOrEqual(viewport.bottom);
				expect(bounds.left).toBeGreaterThanOrEqual(viewport.left);
				expect(bounds.right).toBeLessThanOrEqual(viewport.right);
			}

			expect(main.scrollHeight).toBeGreaterThan(main.clientHeight);
			expectPaginationInView();

			const link = screen
				.getByRole("link", { name: "Post 12", exact: true })
				.element() as HTMLElement;
			main.scrollTop +=
				link.getBoundingClientRect().bottom - footer.getBoundingClientRect().top - 10;
			link.focus();
			expect(link.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				footer.getBoundingClientRect().top,
			);

			main.scrollTop = main.scrollHeight;
			expectPaginationInView();
			const lastTitle = screen.getByRole("link", { name: "Post 49", exact: true }).element();
			expect(lastTitle.getBoundingClientRect().bottom).toBeLessThan(
				footer.getBoundingClientRect().top,
			);
		},
	);
});

describe("Content list header alignment", () => {
	it.each(["ltr", "rtl"] as const)(
		"starts headers and keeps a plugin column's end alignment in %s",
		async (direction) => {
			const pluginAdmins: PluginAdmins = {
				"editorial-workflow": {
					contentListColumns: [{ id: "words", label: "Words", align: "end", cell: () => null }],
				},
			};
			const screen = await render(
				<div dir={direction}>
					<PluginAdminProvider pluginAdmins={pluginAdmins}>
						<ContentList
							collection="posts"
							collectionLabel="Posts"
							items={posts.slice(0, 1)}
							pluginStates={{ "editorial-workflow": { enabled: true } }}
						/>
					</PluginAdminProvider>
				</div>,
			);
			const textAlign = (name: string) =>
				getComputedStyle(screen.getByRole("columnheader", { name }).element()).textAlign;

			expect(textAlign("Title")).toBe("start");
			expect(textAlign("Words")).toBe("end");
		},
	);
});

describe("Content list at phone width", () => {
	const phoneItems: ContentItem[] = [
		posts[0]!,
		{
			...posts[1]!,
			status: "published",
			liveRevisionId: "rev_live",
			draftRevisionId: "rev_draft",
		},
		{ ...posts[2]!, data: { title: "Supercalifragilisticexpialidociouslyunbreakabletitle" } },
	];

	it("keeps each row's status and actions in view without scrolling sideways", async () => {
		const screen = await render(
			<div style={{ width: 272 }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={phoneItems}
					i18n={{ defaultLocale: "en", locales: ["en", "fr"] }}
					onBulkDelete={vi.fn()}
					onDelete={vi.fn()}
				/>
			</div>,
		);
		const tray = screen.getByRole("table").element().parentElement!;
		const trayBounds = tray.getBoundingClientRect();
		const titleCell = (name: string) =>
			page.elementLocator(screen.getByRole("link", { name, exact: true }).element().closest("td")!);

		expect(
			screen.getByRole("columnheader", { name: "Status", includeHidden: true }).element(),
		).not.toBeVisible();
		await expect.element(titleCell("Post 0").getByText("Draft")).toBeVisible();
		await expect.element(titleCell("Post 1").getByText("Pending changes")).toBeVisible();
		expect(tray.scrollWidth).toBeLessThanOrEqual(tray.clientWidth);

		const actions = screen.getByRole("button", { name: /^Actions for / }).elements();
		expect(actions).toHaveLength(3);
		for (const button of actions) {
			const bounds = button.getBoundingClientRect();
			expect(bounds.left).toBeGreaterThanOrEqual(trayBounds.left);
			expect(bounds.right).toBeLessThanOrEqual(trayBounds.right);
		}
	});

	it("wraps a byline name that has no spaces instead of scrolling sideways", async () => {
		const screen = await render(
			<div style={{ width: 272 }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={[
						{
							...posts[0]!,
							bylines: [
								credit("bart", "bartholomew.fitzgerald@northwindindustriesholdings.example.com"),
								credit("ada", "Ada Lovelace"),
							],
						},
					]}
				/>
			</div>,
		);
		const tray = screen.getByRole("table").element().parentElement!;
		const titleCell = screen.getByRole("link", { name: "Post 0" }).element().closest("td")!;

		await expect.element(page.elementLocator(titleCell).getByText("+1")).toBeVisible();
		expect(tray.scrollWidth).toBeLessThanOrEqual(tray.clientWidth);
	});
});

describe("Content list bylines column", () => {
	function visibleName(row: HTMLElement, name: string) {
		return [...row.querySelectorAll("td *")].find(
			(element) =>
				element.textContent === name &&
				!element.firstElementChild &&
				element.checkVisibility({ visibilityProperty: true }),
		)!;
	}

	it("starts every row's first byline name on one line", async () => {
		const screen = await render(
			<ContentList
				collection="posts"
				collectionLabel="Posts"
				items={[
					{ ...posts[0]!, bylines: [credit("ada", "Ada Lovelace")] },
					{
						...posts[1]!,
						bylines: [
							credit("grace", "Grace Hopper"),
							credit("alan", "Alan Turing"),
							credit("ada", "Ada Lovelace"),
						],
					},
				]}
			/>,
		);
		const row = (title: string) =>
			screen.getByRole("link", { name: title, exact: true }).element().closest("tr")!;
		const solo = visibleName(row("Post 0"), "Ada Lovelace").getBoundingClientRect();
		const team = visibleName(row("Post 1"), "Grace Hopper").getBoundingClientRect();

		expect(solo.left).toBe(team.left);
	});

	it("keeps a byline name in its own reading order in right-to-left locales", async () => {
		const screen = await render(
			<div dir="rtl">
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={[{ ...posts[0]!, bylines: [credit("fox", "🦊 Fox")] }]}
				/>
			</div>,
		);
		const row = screen.getByRole("link", { name: "Post 0", exact: true }).element().closest("tr")!;
		const text = visibleName(row, "🦊 Fox").firstChild!;
		const glyphs = (start: number, end: number) => {
			const range = document.createRange();
			range.setStart(text, start);
			range.setEnd(text, end);
			return range.getBoundingClientRect();
		};

		expect(glyphs(0, 2).left).toBeLessThan(glyphs(3, 6).left);
	});
});

describe("Content list below 42rem", () => {
	const title = "Announcing springtime collections and recommendations";
	const bylineName = "Ada Lovelace";

	function NarrowList({ width }: { width: number }) {
		return (
			<div style={{ width }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={[
						{
							...posts[0]!,
							status: "published",
							liveRevisionId: "rev_live",
							draftRevisionId: "rev_draft",
							locale: "fr",
							data: { title },
							bylines: [credit("ada", bylineName), credit("grace", "Grace Hopper")],
						},
					]}
					i18n={{ defaultLocale: "en", locales: ["en", "fr"] }}
					sort={{ field: "updatedAt", direction: "desc" }}
					onSortChange={vi.fn()}
					onBulkDelete={vi.fn()}
					onDelete={vi.fn()}
				/>
			</div>
		);
	}

	function visibleCopies(row: Element, text: string) {
		return [...row.querySelectorAll("td *")].filter(
			(element) =>
				element.textContent === text &&
				!element.firstElementChild &&
				element.checkVisibility({ visibilityProperty: true }),
		);
	}

	it("moves the status under the title and keeps title words whole at 460 px", async () => {
		const screen = await render(<NarrowList width={460} />);
		const tray = screen.getByRole("table").element().parentElement!;
		const link = screen.getByRole("link", { name: title, exact: true }).element();
		const titleCell = page.elementLocator(link.closest("td")!);

		expect(
			screen.getByRole("columnheader", { name: "Status", includeHidden: true }).element(),
		).not.toBeVisible();
		await expect.element(titleCell.getByText("Pending changes")).toBeVisible();
		for (const text of ["fr", entryDate, bylineName]) {
			const copies = visibleCopies(link.closest("tr")!, text);
			expect(copies, text).toHaveLength(1);
			expect(copies[0]!.closest("td"), text).toBe(link.closest("td"));
		}
		expect(tray.scrollWidth).toBeLessThanOrEqual(tray.clientWidth);
		await expect
			.element(screen.getByRole("button", { name: "Sort by Date, descending" }))
			.toBeVisible();

		const text = link.firstChild!;
		let start = 0;
		for (const word of title.split(" ")) {
			start = title.indexOf(word, start);
			const range = document.createRange();
			range.setStart(text, start);
			range.setEnd(text, start + word.length);
			expect(range.getClientRects(), word).toHaveLength(1);
			start += word.length;
		}
	});

	it("shows the status and date headers again at 700 px", async () => {
		const screen = await render(<NarrowList width={700} />);

		await expect.element(screen.getByRole("columnheader", { name: "Status" })).toBeVisible();
		await expect.element(screen.getByRole("columnheader", { name: "Date" })).toBeVisible();
		const titleCell = screen
			.getByRole("link", { name: title, exact: true })
			.element()
			.closest("td")!;
		for (const text of ["fr", entryDate, bylineName]) {
			const copies = visibleCopies(titleCell.closest("tr")!, text);
			expect(copies, text).toHaveLength(1);
			expect(copies[0]!.closest("td"), text).not.toBe(titleCell);
		}
		expect(
			screen
				.getByRole("button", { name: "Sort by Date, descending", includeHidden: true })
				.element(),
		).not.toBeVisible();
	});

	it.each([272, 700])("names the actions column only Actions in a %i px table", async (width) => {
		const screen = await render(<NarrowList width={width} />);

		await expect
			.element(screen.getByRole("columnheader", { name: "Actions", exact: true }))
			.toBeInTheDocument();
	});
});

describe("Content list Trash tab at phone width", () => {
	it("shows each entry's locale and deleted date under its title without scrolling sideways", async () => {
		const trashed: TrashedContentItem = {
			...posts[0]!,
			locale: "fr",
			data: { title: "Trashed post" },
			deletedAt: "2026-01-02T00:00:00Z",
		};
		const screen = await render(
			<div style={{ width: 272 }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={posts.slice(0, 1)}
					trashedItems={[trashed]}
					trashedCount={1}
					i18n={{ defaultLocale: "en", locales: ["en", "fr"] }}
					onRestore={vi.fn()}
					onPermanentDelete={vi.fn()}
				/>
			</div>,
		);

		await screen.getByRole("tab", { name: /Trash/ }).click();
		const titleCell = page.elementLocator(
			screen.getByText("Trashed post", { exact: true }).element().closest("td")!,
		);
		const tray = screen.getByRole("table").element().parentElement!;

		await expect.element(titleCell.getByText("fr", { exact: true })).toBeVisible();
		await expect.element(titleCell.getByText(entryDate, { exact: true })).toBeVisible();
		expect(tray.scrollWidth).toBeLessThanOrEqual(tray.clientWidth);
	});
});

describe("Content list toolbar layout", () => {
	it.each(["ltr", "rtl"])(
		"widens the search until the filters reach the tray's end in %s",
		async (direction) => {
			const screen = await render(
				<div dir={direction}>
					<ContentList
						collection="posts"
						collectionLabel="Posts"
						items={posts.slice(0, 3)}
						statusFilter="all"
						onStatusFilterChange={vi.fn()}
					/>
				</div>,
			);
			const searchbox = screen.getByRole("searchbox").element();
			const filterElement = screen.getByRole("combobox", { name: "Filter by status" }).element();
			let trayChild: Element = searchbox;
			while (!trayChild.parentElement!.contains(filterElement)) {
				trayChild = trayChild.parentElement!;
			}
			const tray = trayChild.parentElement!.getBoundingClientRect();
			const search = trayChild.getBoundingClientRect();
			const filter = filterElement.getBoundingClientRect();

			expect(filter.top).toBeCloseTo(search.top, 0);
			if (direction === "rtl") {
				expect(filter.left - tray.left).toBeCloseTo(8, 0);
				expect(search.left - filter.right).toBeCloseTo(8, 0);
			} else {
				expect(tray.right - filter.right).toBeCloseTo(8, 0);
				expect(filter.left - search.right).toBeCloseTo(8, 0);
			}
		},
	);
});

describe("Content list filters", () => {
	function filteredList(direction: "ltr" | "rtl" = "ltr") {
		return (
			<div dir={direction}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={posts.slice(0, 3)}
					statusFilter="published"
					onStatusFilterChange={vi.fn()}
					dateFilter={{ field: "createdAt", from: "", to: "" }}
					onDateFilterChange={vi.fn()}
					bylineFilter={{ bylineIds: [], none: false, includeInferred: false }}
					onBylineFilterChange={vi.fn()}
				/>
			</div>
		);
	}

	const iconSize = (element: Element) => {
		const { width, height } = [...element.querySelectorAll("svg")].at(-1)!.getBoundingClientRect();
		return [width, height];
	};

	it.each(["Filter by status", "Date field to filter on"])(
		"lists the %s options at the trigger's text size",
		async (name) => {
			const screen = await render(filteredList());
			const trigger = screen.getByRole("combobox", { name });
			await trigger.click();
			const option = screen.getByRole("option").first();
			await expect.element(option).toBeVisible();

			expect(getComputedStyle(option.element()).fontSize).toBe(
				getComputedStyle(trigger.element()).fontSize,
			);
		},
	);

	it("draws the byline caret and date range icon at the Select caret's size", async () => {
		const screen = await render(filteredList());
		const selectCaret = iconSize(
			screen.getByRole("combobox", { name: "Filter by status" }).element(),
		);

		expect(iconSize(screen.getByRole("button", { name: "Filter by byline" }).element())).toEqual(
			selectCaret,
		);
		expect(
			iconSize(screen.getByRole("button", { name: /Filter by date range:/ }).element()),
		).toEqual(selectCaret);
	});

	it.each(["light", "dark"] as const)(
		"fills every filter alike and starts each label at the same inset in %s mode",
		async (mode) => {
			document.documentElement.setAttribute("data-theme", "classic");
			document.documentElement.setAttribute("data-mode", mode);
			onTestFinished(() => {
				document.documentElement.removeAttribute("data-theme");
				document.documentElement.removeAttribute("data-mode");
			});
			const screen = await render(
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={posts.slice(0, 3)}
					statusFilter="all"
					onStatusFilterChange={vi.fn()}
					authors={[{ id: "author-1", name: "Ada Lovelace", avatarUrl: null }]}
					authorFilter=""
					onAuthorFilterChange={vi.fn()}
					dateFilter={{ field: "createdAt", from: "", to: "" }}
					onDateFilterChange={vi.fn()}
					bylineFilter={{ bylineIds: [], none: false, includeInferred: false }}
					onBylineFilterChange={vi.fn()}
				/>,
			);
			// An earlier test can leave the pointer over a filter, which would draw its hover fill.
			await userEvent.hover(screen.getByRole("heading", { level: 1 }));
			const filters = [
				screen.getByRole("combobox", { name: "Filter by status" }),
				screen.getByRole("combobox", { name: "Filter by author" }),
				screen.getByRole("button", { name: "Filter by byline" }),
				screen.getByRole("combobox", { name: "Date field to filter on" }),
				screen.getByRole("button", { name: /Filter by date range:/ }),
			].map((filter) => getComputedStyle(filter.element()));

			expect(new Set(filters.map((style) => style.backgroundColor)).size).toBe(1);
			expect(new Set(filters.map((style) => style.paddingInlineStart)).size).toBe(1);
		},
	);

	it.each(["ltr", "rtl"] as const)(
		"puts a stretched byline caret at the far edge like a Select at phone width in %s",
		async (direction) => {
			await page.viewport(320, 844);
			const screen = await render(filteredList(direction));
			const trigger = screen.getByRole("button", { name: "Filter by byline" }).element();
			const box = trigger.getBoundingClientRect();
			const label = screen.getByText("All bylines").element().getBoundingClientRect();
			const caret = trigger.querySelector("svg")!.getBoundingClientRect();
			const style = getComputedStyle(trigger);
			const [startInset, endInset, space] =
				direction === "rtl"
					? [box.right - label.right, caret.left - box.left, label.left - caret.right]
					: [label.left - box.left, box.right - caret.right, caret.left - label.right];

			expect(space).toBeGreaterThan(Number.parseFloat(style.columnGap) * 2);
			expect(startInset).toBeCloseTo(Number.parseFloat(style.paddingInlineStart), 0);
			expect(endInset).toBeCloseTo(Number.parseFloat(style.paddingInlineEnd), 0);
		},
	);

	it("keeps Clear filters at its own width at phone width", async () => {
		await page.viewport(390, 844);
		const screen = await render(filteredList());
		const button = screen.getByRole("button", { name: "Clear filters" }).element();
		const content = document.createRange();
		content.selectNodeContents(button);
		const style = getComputedStyle(button);
		const ownWidth =
			content.getBoundingClientRect().width +
			Number.parseFloat(style.paddingLeft) +
			Number.parseFloat(style.paddingRight);

		expect(button.getBoundingClientRect().width).toBeCloseTo(ownWidth, 0);
	});
});

describe("Content list author filter layout", () => {
	const author: ContentAuthor = {
		id: "author-1",
		name: "A very long author name that must not widen the toolbar after loading",
		avatarUrl: null,
	};

	function filteredList(authors?: ContentAuthor[], onAuthorFilterChange?: (id: string) => void) {
		return (
			<div style={{ width: 390 }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={posts.slice(0, 3)}
					statusFilter="all"
					onStatusFilterChange={vi.fn()}
					authors={authors}
					authorFilter=""
					onAuthorFilterChange={onAuthorFilterChange}
					dateFilter={{ field: "createdAt", from: "", to: "" }}
					onDateFilterChange={vi.fn()}
					bylineFilter={{ bylineIds: [], none: false, includeInferred: false }}
					onBylineFilterChange={vi.fn()}
				/>
			</div>
		);
	}

	function layout(screen: Awaited<ReturnType<typeof render>>) {
		const bounds = (element: Element) => {
			const rect = element.getBoundingClientRect();
			return { top: rect.top, left: rect.left, width: rect.width };
		};
		return {
			status: bounds(screen.getByRole("combobox", { name: "Filter by status" }).element()),
			byline: bounds(screen.getByRole("button", { name: "Filter by byline" }).element()),
			dateField: bounds(
				screen.getByRole("combobox", { name: "Date field to filter on" }).element(),
			),
			dateRange: bounds(screen.getByRole("button", { name: /Filter by date range:/ }).element()),
			table: bounds(screen.getByRole("table").element()),
		};
	}

	it.each(["ltr", "rtl"])(
		"keeps controls and the table in place while authors load in %s",
		async (direction) => {
			await page.viewport(390, 844);
			const list = (authors?: ContentAuthor[]) => (
				<div dir={direction}>{filteredList(authors, vi.fn())}</div>
			);
			const screen = await render(list());
			const before = layout(screen);
			expect(screen.getByRole("combobox", { name: "Filter by author" }).element()).toBeDisabled();

			await screen.rerender(list([author]));

			expect(layout(screen)).toEqual(before);
			expect(
				screen.getByRole("combobox", { name: "Filter by author" }).element(),
			).not.toBeDisabled();
		},
	);

	it("keeps the layout and author control disabled for an empty author result", async () => {
		await page.viewport(390, 844);
		const screen = await render(filteredList(undefined, vi.fn()));
		const before = layout(screen);

		await screen.rerender(filteredList([], vi.fn()));

		expect(layout(screen)).toEqual(before);
		expect(screen.getByRole("combobox", { name: "Filter by author" }).element()).toBeDisabled();
	});

	it("omits the author control when its callback is absent", async () => {
		await page.viewport(390, 844);
		const screen = await render(filteredList([author]));

		expect(screen.getByRole("combobox", { name: "Filter by author" }).query()).toBeNull();
	});
});

describe("Content list sort menu", () => {
	function SortableList({
		width,
		sort = { field: "updatedAt", direction: "desc" },
		onSortChange = vi.fn(),
	}: {
		width: number;
		sort?: { field: "title" | "updatedAt"; direction: "asc" | "desc" };
		onSortChange?: (sort: { field: string; direction: "asc" | "desc" }) => void;
	}) {
		return (
			<div style={{ width }}>
				<ContentList
					collection="posts"
					collectionLabel="Posts"
					items={posts.slice(0, 2)}
					sort={sort}
					onSortChange={onSortChange}
				/>
			</div>
		);
	}

	it("names the current sort while the sortable headers are hidden", async () => {
		const screen = await render(<SortableList width={272} />);

		await expect
			.element(screen.getByRole("button", { name: "Sort by Date, descending" }))
			.toBeVisible();
	});

	it("sorts by a newly chosen field in descending order", async () => {
		const onSortChange = vi.fn();
		const screen = await render(<SortableList width={272} onSortChange={onSortChange} />);

		await screen.getByRole("button", { name: "Sort by Date, descending" }).click();
		await screen.getByRole("menuitemradio", { name: "Status" }).click();

		expect(onSortChange).toHaveBeenCalledWith({ field: "status", direction: "desc" });
	});

	it("keeps the current field when choosing an order", async () => {
		const onSortChange = vi.fn();
		const screen = await render(<SortableList width={272} onSortChange={onSortChange} />);

		await screen.getByRole("button", { name: "Sort by Date, descending" }).click();
		await screen.getByRole("menuitemradio", { name: "Ascending" }).click();

		expect(onSortChange).toHaveBeenCalledWith({ field: "updatedAt", direction: "asc" });
	});

	it("keeps the sort when choosing the checked field or order", async () => {
		const onSortChange = vi.fn();
		const screen = await render(
			<SortableList
				width={272}
				sort={{ field: "title", direction: "asc" }}
				onSortChange={onSortChange}
			/>,
		);
		const trigger = screen.getByRole("button", { name: "Sort by Title, ascending" });

		await trigger.click();
		await screen.getByRole("menuitemradio", { name: "Title" }).click();
		expect(onSortChange).not.toHaveBeenCalled();

		if (!screen.getByRole("menu").query()) await trigger.click();
		await screen.getByRole("menuitemradio", { name: "Ascending" }).click();
		expect(onSortChange).not.toHaveBeenCalled();
	});

	it("names each group of choices by its label", async () => {
		const screen = await render(<SortableList width={272} />);

		await screen.getByRole("button", { name: "Sort by Date, descending" }).click();

		for (const [group, choice] of [
			["Sort by", "Title"],
			["Order", "Ascending"],
		] as const) {
			const item = screen.getByRole("menuitemradio", { name: choice }).element();
			expect(item.closest('[role="group"]')).toBe(
				screen.getByRole("group", { name: group }).element(),
			);
		}
	});

	it("puts the check at the end of the checked choice in right-to-left locales", async () => {
		document.documentElement.dir = "rtl";
		try {
			const screen = await render(
				<div dir="rtl">
					<SortableList width={272} sort={{ field: "title", direction: "asc" }} />
				</div>,
			);

			await screen.getByRole("button", { name: "Sort by Title, ascending" }).click();
			const item = screen.getByRole("menuitemradio", { name: "Title" }).element();
			const label = document.createRange();
			label.selectNodeContents(item.firstChild!);
			const labelBounds = label.getBoundingClientRect();
			const indicator = item.querySelector("svg")!.getBoundingClientRect();
			const itemBounds = item.getBoundingClientRect();
			const paddingLeft = Number.parseFloat(getComputedStyle(item).paddingLeft);

			expect(indicator.right).toBeLessThanOrEqual(labelBounds.left);
			expect(indicator.left).toBeCloseTo(itemBounds.left + paddingLeft, 0);
		} finally {
			document.documentElement.removeAttribute("dir");
		}
	});

	it("leaves sorting to the headers on a wide table", async () => {
		const screen = await render(<SortableList width={900} />);

		await expect.element(screen.getByRole("button", { name: "Date" })).toBeVisible();
		expect(
			screen
				.getByRole("button", { name: "Sort by Date, descending", includeHidden: true })
				.element(),
		).not.toBeVisible();
	});
});
