import { Toasty } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider, type QueryClientConfig } from "@tanstack/react-query";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { MenuEditor } from "../../src/components/MenuEditor";
import type { AdminManifest, ContentItem, MenuItem, MenuWithItems } from "../../src/lib/api";
import { ApiResponseError } from "../../src/lib/api/client.js";
import { render } from "../utils/render.tsx";

const blocker = vi.hoisted(() => ({ disabled: [] as boolean[] }));

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({
			children,
			to,
			params,
			search,
			...props
		}: {
			children: React.ReactNode;
			to?: string;
			params?: Record<string, string>;
			search?: Record<string, string>;
			[key: string]: unknown;
		}) => {
			const path = (to ?? "").replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "");
			const query = search ? `?${new URLSearchParams(search)}` : "";
			return (
				<a href={`${path}${query}`} {...props}>
					{children}
				</a>
			);
		},
		useBlocker: (options: { disabled?: boolean }) => {
			blocker.disabled.push(!!options.disabled);
			return { status: "idle" };
		},
		useParams: () => ({ name: "main-menu" }),
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
	};
});

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchMenu: vi.fn(),
		fetchManifest: vi.fn(),
		fetchContent: vi.fn(),
		fetchContentList: vi.fn(),
		fetchTrashedContent: vi.fn(),
		fetchTranslations: vi.fn(),
		fetchTaxonomyDefs: vi.fn(),
		fetchTerms: vi.fn(),
		fetchRedirects: vi.fn(),
		createMenuItem: vi.fn(),
		updateMenuItem: vi.fn().mockResolvedValue({}),
		deleteMenuItem: vi.fn().mockResolvedValue(undefined),
		reorderMenuItems: vi.fn().mockResolvedValue([]),
	};
});

import * as api from "../../src/lib/api";

function collection(label: string, extra: Partial<AdminManifest["collections"][string]> = {}) {
	return { label, labelSingular: label, supports: [], hasSeo: false, fields: {}, ...extra };
}

const manifest = {
	version: "1",
	hash: "test",
	collections: {
		pages: collection("Pages", { urlPattern: "/{slug}" }),
		posts: collection("Posts", { urlPattern: "/blog/{slug}" }),
		docs: collection("Docs"),
		secret: collection("Secret", { hidden: true }),
	},
} as unknown as AdminManifest;

function entry(id: string, slug: string, title: string, status = "published"): ContentItem {
	return {
		id,
		type: "posts",
		slug,
		status,
		locale: "en",
		translationGroup: id,
		data: { title },
		authorId: null,
		primaryBylineId: null,
		createdAt: "",
		updatedAt: "",
		publishedAt: null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: null,
	} as ContentItem;
}

const entries: Record<string, ContentItem> = {
	pricing: entry("pricing", "pricing", "Pricing"),
	wip: entry("wip", "work-in-progress", "Work in progress", "draft"),
	soon: entry("soon", "coming-soon", "Coming soon", "scheduled"),
	guide: { ...entry("guide", "setup", "Setup guide"), translationGroup: "guide-group" },
	"guide-group": { ...entry("guide-group", "einrichtung", "Einrichtung"), locale: "de" },
};

/** Mocks the translations endpoint over `list`, which looks the group up through the given row. */
function translationsIn(list: ContentItem[]) {
	return async (_collection: string, idOrSlug: string) => {
		const group = list.find((candidate) => candidate.id === idOrSlug)?.translationGroup ?? idOrSlug;
		return {
			translationGroup: group,
			translations: list
				.filter((candidate) => candidate.translationGroup === group)
				.map(({ id, locale, slug, status }) => ({ id, locale, slug, status, updatedAt: "" })),
		};
	};
}

function menuItem(id: string, label: string, fields: Partial<MenuItem>): MenuItem {
	return {
		id,
		menuId: "menu1",
		parentId: null,
		sortOrder: 0,
		type: "custom",
		referenceCollection: null,
		referenceId: null,
		customUrl: null,
		label,
		titleAttr: null,
		target: null,
		cssClasses: null,
		createdAt: "",
		locale: "en",
		translationGroup: id,
		...fields,
	};
}

const rows = [
	menuItem("1", "Pricing", { type: "page", referenceCollection: "pages", referenceId: "pricing" }),
	menuItem("2", "Blog", { type: "collection", referenceCollection: "posts" }),
	menuItem("3", "Development", {
		type: "taxonomy",
		referenceCollection: "category",
		referenceId: "dev",
	}),
	menuItem("4", "Resources", { customUrl: "#" }),
	menuItem("5", "WIP", { type: "post", referenceCollection: "posts", referenceId: "wip" }),
	menuItem("6", "Docs", { customUrl: "https://docs.example.com", target: "_blank" }),
	menuItem("7", "Old post", { type: "post", referenceCollection: "posts", referenceId: "trashed" }),
	menuItem("8", "Gone", { type: "post", referenceCollection: "posts", referenceId: "gone" }),
	menuItem("9", "Setup", { type: "collection", referenceCollection: "docs", referenceId: "guide" }),
	menuItem("10", "Soon", { type: "post", referenceCollection: "posts", referenceId: "soon" }),
	menuItem("11", "Flaky", { type: "post", referenceCollection: "posts", referenceId: "flaky" }),
	menuItem("12", "Old tag", {
		type: "taxonomy",
		referenceCollection: "category",
		referenceId: "x",
	}),
];

const menu: MenuWithItems = {
	id: "menu1",
	name: "main-menu",
	label: "Main Menu",
	createdAt: "",
	updatedAt: "",
	locale: "en",
	translationGroup: "menu1",
	items: rows.map((item, index) => ({ ...item, sortOrder: index })),
};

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

function row(id: string) {
	return document.querySelector<HTMLElement>(`[data-menu-item-id="${id}"]`)!;
}

function visibleText(element: HTMLElement) {
	return element.innerText.replace(/\s+/g, " ").trim();
}

type Screen = Awaited<ReturnType<typeof render>>;

async function chooseSource(screen: Screen, dialog: ReturnType<Screen["getByRole"]>, name: string) {
	dialog.getByRole("combobox", { name: "Source" }).element().click();
	await screen.getByRole("option", { name, exact: true }).click();
}

describe("MenuEditor rows", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		blocker.disabled.length = 0;
		vi.mocked(api.fetchMenu).mockResolvedValue(menu);
		vi.mocked(api.fetchManifest).mockResolvedValue(manifest);
		vi.mocked(api.fetchContent).mockImplementation(async (_collection, id) => {
			const found = entries[id];
			if (found) return found;
			if (id === "flaky") throw new ApiResponseError(500, "INTERNAL_ERROR", "Server error");
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		vi.mocked(api.fetchTranslations).mockImplementation(translationsIn(Object.values(entries)));
		vi.mocked(api.fetchTrashedContent).mockResolvedValue({
			items: [entry("trashed", "old-post", "Old post", "draft")],
		});
		vi.mocked(api.fetchTaxonomyDefs).mockResolvedValue([
			{
				id: "tax1",
				name: "category",
				label: "Categories",
				hierarchical: true,
				collections: ["posts"],
				locale: "en",
				translationGroup: "tax1",
			},
		]);
		vi.mocked(api.fetchTerms).mockResolvedValue([
			{
				id: "dev",
				name: "category",
				slug: "development",
				label: "Development",
				children: [],
				locale: "en",
				translationGroup: "dev",
			},
		]);
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		vi.mocked(api.fetchRedirects).mockResolvedValue({ items: [] });
		vi.mocked(api.createMenuItem).mockResolvedValue(rows[0]!);
	});

	afterEach(() => {
		document.documentElement.dir = "ltr";
	});

	it("shows where each kind of item goes, and flags the ones the site hides", async () => {
		await render(<MenuEditor />, { wrapper: Wrapper });

		const expected: Record<string, string> = {
			"1": "Pricing /pricing",
			"2": "Blog All Posts",
			"3": "Development Categories · Development",
			"4": "Resources Heading",
			"5": "WIP /blog/work-in-progress Draft",
			"6": "Docs https://docs.example.com",
			"7": "Old post In trash",
			"8": "Gone Not found",
			"9": "Setup /docs/setup",
			"10": "Soon /blog/coming-soon Scheduled",
			"11": "Flaky",
			"12": "Old tag Not found",
		};
		for (const [id, text] of Object.entries(expected)) {
			await vi.waitFor(() => expect(visibleText(row(id))).toBe(text));
		}
		expect(row("6").querySelector('[aria-label="Opens in a new tab"]')).not.toBeNull();
		expect(row("1").querySelector('[aria-label="Opens in a new tab"]')).toBeNull();
	});

	it("rechecks an entry published elsewhere since the editor last showed it", async () => {
		vi.mocked(api.fetchContent).mockImplementation(async (_collection, id) => {
			if (id === "wip") return { ...entries.wip!, status: "published" };
			const found = entries[id];
			if (found) return found;
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		const qc = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		qc.setQueryData(["menu-item-entry", "posts", "wip", "en"], entries.wip);
		await render(<MenuEditor />, {
			wrapper: ({ children }) => (
				<Toasty>
					<QueryClientProvider client={qc}>{children}</QueryClientProvider>
				</Toasty>
			),
		});

		await vi.waitFor(() => expect(visibleText(row("5"))).toBe("WIP /blog/work-in-progress"));
	});

	it("shows the translation the site links in a translated menu", async () => {
		const page = (id: string, slug: string, title: string, locale: string, status?: string) => ({
			...entry(id, slug, title, status),
			locale,
			translationGroup: id.replace("-fr", ""),
		});
		const pages = [
			page("about", "about", "About us", "en", "draft"),
			page("about-fr", "a-propos", "À propos", "fr"),
			page("team", "team", "Team", "en"),
			page("team-fr", "equipe", "Équipe", "fr", "draft"),
		];
		vi.mocked(api.fetchContent).mockImplementation(async (_collection, id) => {
			const found = pages.find((candidate) => candidate.id === id);
			if (found) return found;
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		vi.mocked(api.fetchTranslations).mockImplementation(translationsIn(pages));
		const link = (id: string, label: string, group: string) =>
			menuItem(id, label, {
				type: "page",
				referenceCollection: "pages",
				referenceId: group,
				locale: "fr",
			});
		vi.mocked(api.fetchMenu).mockResolvedValue({
			...menu,
			locale: "fr",
			items: [link("1", "About", "about"), link("2", "Team", "team")],
		});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await vi.waitFor(() => expect(visibleText(row("1"))).toBe("About /a-propos"));
		await vi.waitFor(() => expect(visibleText(row("2"))).toBe("Team /team"));
		await screen.getByRole("button", { name: "About", exact: true }).click();
		await expect
			.element(screen.getByRole("link", { name: "Open À propos" }))
			.toHaveAttribute("href", "/content/pages/about-fr?locale=fr");
	});

	it("finds a trashed entry past the first page of the trash", async () => {
		vi.mocked(api.fetchTrashedContent).mockImplementation(async (_collection, options) =>
			options?.cursor === "page-2"
				? { items: [entry("trashed", "old-post", "Old post", "draft")] }
				: { items: [entry("other", "other", "Other post", "draft")], nextCursor: "page-2" },
		);
		await render(<MenuEditor />, { wrapper: Wrapper });

		await vi.waitFor(() => expect(visibleText(row("7"))).toBe("Old post In trash"));
		expect(visibleText(row("8"))).toBe("Gone Not found");
	});

	it("shows what an entry links to in Edit, without a URL field", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "WIP", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect.element(dialog.getByRole("group", { name: "Link" })).toBeVisible();
		await expect.element(dialog.getByText("Work in progress")).toBeVisible();
		await expect.element(dialog.getByText("/blog/work-in-progress")).toBeVisible();
		await expect.element(dialog.getByText("Draft", { exact: true })).toBeVisible();
		expect(dialog.getByRole("combobox", { name: "Link" }).query()).toBeNull();
		await expect.element(dialog.getByRole("switch", { name: "Open in new tab" })).toBeVisible();
		await expect.element(dialog.getByRole("textbox", { name: "Label" })).toHaveFocus();
		await expect
			.element(dialog.getByRole("link", { name: "Open Work in progress" }))
			.toHaveAttribute("href", "/content/posts/wip?locale=en");
	});

	it("opens a term's taxonomy from Edit", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Development", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect
			.element(dialog.getByRole("link", { name: "Open Development" }))
			.toHaveAttribute("href", "/taxonomies/category");
	});

	it("asks before leaving the page only while Edit holds unsaved changes", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Docs", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		const label = dialog.getByRole("textbox", { name: "Label" });
		await expect.element(label).toBeVisible();
		expect(blocker.disabled.at(-1)).toBe(true);
		await label.fill("Documentation");
		await vi.waitFor(() => expect(blocker.disabled.at(-1)).toBe(false));
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await vi.waitFor(() => expect(blocker.disabled.at(-1)).toBe(true));
	});

	it("shows where each pick links to, and marks the ones already in the menu", async () => {
		vi.mocked(api.fetchMenu).mockResolvedValue({
			...menu,
			items: [
				menuItem("a", "Pricing", { type: "page", referenceId: "pricing" }),
				menuItem("b", "Soon", {
					type: "post",
					referenceCollection: "posts",
					referenceId: "soon-group",
				}),
				menuItem("c", "Development", { type: "taxonomy", referenceId: "dev" }),
				menuItem("d", "Blog", { type: "collection", referenceCollection: "posts" }),
				menuItem("e", "Broken", { type: "post", referenceCollection: "posts" }),
			],
		});
		vi.mocked(api.fetchContentList).mockImplementation(async (source) => ({
			items:
				source === "posts"
					? [
							{ ...entries.soon!, id: "soon-fr", translationGroup: "soon-group" },
							{ ...entry("fresh", "fresh-post", "Fresh post"), translationGroup: null },
						]
					: [entries.pricing!],
		}));
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		const pick = (name: string) =>
			visibleText(dialog.getByRole("checkbox", { name }).element().closest("label")!);
		await expect.element(dialog.getByRole("checkbox", { name: "Pricing" })).toBeVisible();
		expect(pick("Pricing")).toBe("Pricing /pricing In menu");
		await expect
			.element(dialog.getByRole("checkbox", { name: "Pricing" }))
			.toHaveAccessibleDescription(/In menu/);
		await chooseSource(screen, dialog, "Posts");
		await expect.element(dialog.getByRole("checkbox", { name: "Fresh post" })).toBeVisible();
		expect(pick("Coming soon")).toBe("Coming soon /blog/coming-soon In menu Scheduled");
		expect(pick("Fresh post")).toBe("Fresh post /blog/fresh-post");
		await chooseSource(screen, dialog, "Categories");
		await expect.element(dialog.getByRole("checkbox", { name: "Development" })).toBeVisible();
		expect(pick("Development")).toBe("Development /category/development In menu");
		await chooseSource(screen, dialog, "Listing pages");
		await expect.element(dialog.getByRole("checkbox", { name: "All Posts" })).toBeVisible();
		expect(pick("All Posts")).toBe("All Posts /posts/ In menu");
		expect(pick("All Pages")).toBe("All Pages /pages/");
	});

	it("offers no new-tab switch on a heading", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Resources", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect.element(dialog.getByRole("combobox", { name: "Link" })).toHaveValue("");
		expect(dialog.getByRole("switch", { name: "Open in new tab" }).query()).toBeNull();
	});

	it("clears a link's target when Open in new tab is turned off", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Docs", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		const newTab = dialog.getByRole("switch", { name: "Open in new tab" });
		await expect.element(newTab).toBeChecked();
		await newTab.click();
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() =>
			expect(api.updateMenuItem).toHaveBeenCalledWith(
				"main-menu",
				"6",
				expect.objectContaining({ target: "" }),
				{ locale: "en" },
			),
		);
	});

	function withLinks(...links: Array<[id: string, label: string, url: string]>) {
		vi.mocked(api.fetchMenu).mockResolvedValue({
			...menu,
			items: [
				...menu.items,
				...links.map(([id, label, url], index) =>
					menuItem(id, label, { customUrl: url, sortOrder: menu.items.length + index }),
				),
			],
		});
	}

	it("offers to link a typed URL to the page it already goes to", async () => {
		withLinks(["20", "Our pricing", "/pricing/"]);
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Our pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect
			.element(dialog.getByText("This is a typed URL for the Pricing page.", { exact: false }))
			.toBeVisible();
		await dialog.getByRole("button", { name: "Use the page" }).click();
		await expect.element(dialog.getByRole("group", { name: "Link" })).toHaveTextContent(/Pricing/);
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() =>
			expect(api.updateMenuItem).toHaveBeenCalledWith(
				"main-menu",
				"20",
				expect.objectContaining({
					label: "Our pricing",
					type: "page",
					referenceCollection: "pages",
					referenceId: "pricing",
					customUrl: null,
				}),
				{ locale: "en" },
			),
		);
	});

	it("matches a percent-encoded path pasted from the browser to its entry", async () => {
		withLinks(["20", "Über uns", "/blog/%C3%BCber"]);
		const ueber = { ...entry("ueber", "über", "Über uns"), translationGroup: "ueber-group" };
		vi.mocked(api.fetchContent).mockImplementation(async (slug, id) => {
			if (slug === "posts" && id === "über") return ueber;
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Über uns", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect
			.element(dialog.getByText("This is a typed URL for the Über uns page.", { exact: false }))
			.toBeVisible();
	});

	it("follows a redirect to find what a typed URL goes to", async () => {
		withLinks(["20", "Plans", "/plans"]);
		vi.mocked(api.fetchRedirects).mockResolvedValue({
			items: [
				{
					id: "r1",
					source: "/plans",
					destination: "/pricing",
					type: 301,
					isPattern: false,
					enabled: true,
				} as Awaited<ReturnType<typeof api.fetchRedirects>>["items"][number],
			],
		});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Plans", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect
			.element(dialog.getByText("This is a typed URL for the Pricing page.", { exact: false }))
			.toBeVisible();
	});

	it("offers nothing for a URL with a query, one on another site, or an entry that lives elsewhere", async () => {
		withLinks(
			["20", "Sale", "/pricing?sale=1"],
			["21", "Partner pricing", "https://partner.example/pricing"],
			["22", "WIP page", "/wip"],
		);
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		for (const label of ["Sale", "Partner pricing", "WIP page"]) {
			await screen.getByRole("button", { name: label, exact: true }).click();
			const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
			await expect.element(dialog.getByRole("combobox", { name: "Link" })).toBeVisible();
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(dialog.getByRole("button", { name: "Use the page" }).query()).toBeNull();
			await dialog.getByRole("button", { name: "Cancel" }).click();
			await expect.element(dialog).not.toBeInTheDocument();
		}
		// "/wip" reads as the pages slug "wip", and the lookup falls back to the id
		// of a post whose own URL is /blog/work-in-progress.
		expect(api.fetchContent).toHaveBeenCalledWith("pages", "wip", { locale: "en" });
	});

	it("doesn't search the site until the link is typed into", async () => {
		withLinks(["20", "Our pricing", "/pricing/"]);
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Our pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await expect.element(dialog.getByRole("combobox", { name: "Link" })).toBeVisible();
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(api.fetchContentList).not.toHaveBeenCalled();
	});

	it("searches the site from the link field and links to the pick", async () => {
		vi.mocked(api.fetchContentList).mockImplementation(async (slug, options) => ({
			items: slug === "docs" && options?.search === "setup" ? [entries.guide!] : [],
		}));
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Docs", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		const link = dialog.getByRole("combobox", { name: "Link" });
		await link.clear();
		await userEvent.type(link, "setup");
		await screen.getByRole("option", { name: /Setup guide/ }).click();
		await expect
			.element(dialog.getByRole("group", { name: "Link" }))
			.toHaveTextContent(/Setup guide/);
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() =>
			expect(api.updateMenuItem).toHaveBeenCalledWith(
				"main-menu",
				"6",
				expect.objectContaining({
					type: "collection",
					referenceCollection: "docs",
					referenceId: "guide-group",
					customUrl: null,
				}),
				{ locale: "en" },
			),
		);
	});

	it("turns an entry link into a typed URL with Change", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await dialog.getByRole("button", { name: "Change link" }).click();
		const link = dialog.getByRole("combobox", { name: "Link" });
		await expect.element(link).toHaveFocus();
		await userEvent.type(link, "https://example.com/pricing");
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() =>
			expect(api.updateMenuItem).toHaveBeenCalledWith(
				"main-menu",
				"1",
				expect.objectContaining({
					type: "custom",
					referenceCollection: null,
					referenceId: null,
					customUrl: "https://example.com/pricing",
				}),
				{ locale: "en" },
			),
		);
	});

	it("keeps the saved link through Change until something else is picked", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await dialog.getByRole("button", { name: "Change link" }).click();
		await expect.element(screen.getByRole("listbox")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(dialog.getByRole("combobox", { name: "Link" })).toHaveValue("");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Plans");
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() => expect(api.updateMenuItem).toHaveBeenCalled());
		const input = vi.mocked(api.updateMenuItem).mock.calls[0]![2];
		expect(input.label).toBe("Plans");
		expect(input).not.toHaveProperty("type");
		expect(input).not.toHaveProperty("customUrl");
	});

	it("goes back to the saved link from Change with the X button or Escape", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		const summary = dialog.getByRole("group", { name: "Link" });
		await dialog.getByRole("button", { name: "Change link" }).click();
		await userEvent.type(dialog.getByRole("combobox", { name: "Link" }), "https://example.com");
		await dialog.getByRole("button", { name: "Keep current link" }).click();
		await expect.element(summary).toHaveTextContent(/Pricing/);
		await expect.element(dialog.getByRole("button", { name: "Change link" })).toHaveFocus();

		await dialog.getByRole("button", { name: "Change link" }).click();
		await expect.element(screen.getByRole("listbox")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(screen.getByRole("listbox")).not.toBeInTheDocument();
		await expect.element(dialog.getByRole("combobox", { name: "Link" })).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		await expect.element(summary).toHaveTextContent(/Pricing/);
		await expect.element(dialog).toBeVisible();
		expect(api.updateMenuItem).not.toHaveBeenCalled();
	});

	it("lists recent entries and listing pages when the Edit link field opens", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Resources", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await dialog.getByRole("combobox", { name: "Link" }).click();

		await expect.element(screen.getByRole("option", { name: /Pricing/ }).first()).toBeVisible();
		await expect.element(screen.getByRole("option", { name: /All Posts/ })).toBeVisible();
		expect(screen.getByRole("option", { name: /Development/ }).query()).toBeNull();
		expect(api.fetchContentList).toHaveBeenCalledWith("pages", {
			limit: 5,
			locale: "en",
			orderBy: "updatedAt",
			order: "desc",
		});
		expect(api.fetchContentList).not.toHaveBeenCalledWith(
			"pages",
			expect.objectContaining({ limit: 50 }),
		);
	});

	it("leaves the link alone when only the label changes", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Pricing", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit menu item" });
		await dialog.getByRole("textbox", { name: "Label" }).fill("Plans");
		await dialog.getByRole("button", { name: "Save" }).click();

		await vi.waitFor(() => expect(api.updateMenuItem).toHaveBeenCalled());
		const input = vi.mocked(api.updateMenuItem).mock.calls[0]![2];
		expect(input.label).toBe("Plans");
		expect(input).not.toHaveProperty("type");
		expect(input).not.toHaveProperty("customUrl");
	});

	it("lists visible collections, taxonomies, archives, links and headings as sources", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		dialog.getByRole("combobox", { name: "Source" }).element().click();
		const options = screen.getByRole("option");
		await expect.element(options.first()).toBeVisible();
		expect(options.elements().map((option) => option.textContent)).toEqual([
			"Pages",
			"Posts",
			"Docs",
			"Categories",
			"Listing pages",
			"Custom link",
			"Heading",
		]);
	});

	it("adds picks from several sources under the chosen parent, in the order picked", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Pages");
		await dialog.getByRole("checkbox", { name: "Pricing" }).click();
		await chooseSource(screen, dialog, "Categories");
		await dialog.getByRole("checkbox", { name: "Development" }).click();
		await chooseSource(screen, dialog, "Listing pages");
		await dialog.getByRole("checkbox", { name: "All Posts" }).click();
		await chooseSource(screen, dialog, "Pages");
		await expect.element(dialog.getByRole("checkbox", { name: "Pricing" })).toBeChecked();
		dialog.getByRole("combobox", { name: "Add to" }).element().click();
		await screen.getByRole("option", { name: "Resources" }).click();
		await dialog.getByRole("button", { name: "Add 3 items" }).click();

		await expect.element(screen.getByText("Added 3 items")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1])).toEqual([
			{
				type: "page",
				label: "Pricing",
				referenceCollection: "pages",
				referenceId: "pricing",
				parentId: "4",
			},
			{
				type: "taxonomy",
				label: "Development",
				referenceCollection: "category",
				referenceId: "dev",
				parentId: "4",
			},
			{ type: "collection", label: "Posts", referenceCollection: "posts", parentId: "4" },
		]);
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("keeps only the picks that weren't added when one fails", async () => {
		vi.mocked(api.createMenuItem)
			.mockResolvedValueOnce(rows[0]!)
			.mockRejectedValueOnce(new Error("Development could not be added"));
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Pages");
		await dialog.getByRole("checkbox", { name: "Pricing" }).click();
		await chooseSource(screen, dialog, "Categories");
		await dialog.getByRole("checkbox", { name: "Development" }).click();
		await dialog.getByRole("button", { name: "Add 2 items" }).click();

		await expect
			.element(dialog.getByRole("alert"))
			.toHaveTextContent("Development could not be added");
		await expect.element(dialog.getByText("1 selected")).toBeVisible();
		await expect.element(dialog.getByRole("checkbox", { name: "Development" })).toBeChecked();
		await chooseSource(screen, dialog, "Pages");
		await expect.element(dialog.getByRole("checkbox", { name: "Pricing" })).not.toBeChecked();
		expect(api.createMenuItem).toHaveBeenCalledTimes(2);
	});
});

describe("MenuEditor Add items", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		vi.mocked(api.fetchMenu).mockResolvedValue({ ...menu, items: [] });
		vi.mocked(api.fetchManifest).mockResolvedValue(manifest);
		vi.mocked(api.fetchTaxonomyDefs).mockResolvedValue([]);
		vi.mocked(api.createMenuItem).mockResolvedValue(rows[0]!);
	});

	it("focuses the search field when it opens", async () => {
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await expect.element(dialog.getByRole("textbox", { name: "Search" })).toHaveFocus();
		await chooseSource(screen, dialog, "Custom link");
		await expect.element(dialog.getByRole("textbox", { name: "Label" })).not.toHaveFocus();
	});

	it("adds a typed link with the picks, without Add another link first", async () => {
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await dialog.getByRole("checkbox", { name: "Pricing" }).click();
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Docs");
		await dialog.getByRole("combobox", { name: "Link" }).fill("/docs");
		await expect.element(dialog.getByText("2 selected")).toBeVisible();
		await dialog.getByRole("button", { name: "Add 2 items" }).click();

		await expect.element(screen.getByText("Added 2 items")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1])).toEqual([
			{ type: "page", label: "Pricing", referenceCollection: "pages", referenceId: "pricing" },
			{ type: "custom", label: "Docs", customUrl: "/docs" },
		]);
	});

	it("links a typed URL to the page it goes to, and takes the page's title", async () => {
		vi.mocked(api.fetchRedirects).mockResolvedValue({ items: [] });
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [] });
		vi.mocked(api.fetchContent).mockImplementation(async (slug, id) => {
			if (slug === "pages" && id === "pricing") return entries.pricing!;
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("combobox", { name: "Link" }).fill("/pricing");
		await dialog.getByRole("button", { name: "Use the page" }).click();
		await expect.element(dialog.getByRole("textbox", { name: "Label" })).toHaveValue("Pricing");
		await dialog.getByRole("button", { name: "Add 1 item" }).click();

		await expect.element(screen.getByText("Added 1 item")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1])).toEqual([
			{ type: "page", label: "Pricing", referenceCollection: "pages", referenceId: "pricing" },
		]);
	});

	it("keeps the custom link field a plain URL field, and names its queue button", async () => {
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Custom link");
		await expect.element(dialog.getByRole("button", { name: "Add another link" })).toBeVisible();
		const field = dialog.getByRole("combobox", { name: "Link" }).element().parentElement!;
		const chevron = field.querySelector<HTMLElement>('[data-kumo-part="trigger"]');
		expect(chevron === null || getComputedStyle(chevron).display === "none").toBe(true);
		vi.mocked(api.fetchContentList).mockClear();
		await dialog.getByRole("combobox", { name: "Link" }).click();
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(screen.getByRole("option").query()).toBeNull();
		expect(api.fetchContentList).not.toHaveBeenCalled();

		await chooseSource(screen, dialog, "Heading");
		await expect.element(dialog.getByRole("button", { name: "Add another heading" })).toBeVisible();
		expect(dialog.getByRole("button", { name: "Add another link" }).query()).toBeNull();
	});

	it("starts each staged link fresh after a Change on the last one", async () => {
		vi.mocked(api.fetchRedirects).mockResolvedValue({ items: [] });
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [] });
		vi.mocked(api.fetchContent).mockImplementation(async (slug, id) => {
			if (slug === "pages" && id === "pricing") return entries.pricing!;
			throw new ApiResponseError(404, "NOT_FOUND", "Content not found");
		});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("combobox", { name: "Link" }).fill("/pricing");
		await dialog.getByRole("button", { name: "Use the page" }).click();
		await dialog.getByRole("button", { name: "Change link" }).click();
		await userEvent.type(dialog.getByRole("combobox", { name: "Link" }), "https://example.com/x");
		await dialog.getByRole("button", { name: "Add another link" }).click();

		await expect.element(dialog.getByText("1 selected")).toBeVisible();
		expect(dialog.getByRole("button", { name: "Keep current link" }).query()).toBeNull();
		const link = dialog.getByRole("combobox", { name: "Link" });
		await userEvent.type(link, "a");
		await userEvent.clear(link);
		await expect.element(dialog.getByRole("button", { name: "Add 1 item" })).toBeVisible();
	});

	it("adds a typed heading", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Heading");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Resources");
		await dialog.getByRole("button", { name: "Add 1 item" }).click();

		await expect.element(screen.getByText("Added 1 item")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1])).toEqual([
			{ type: "custom", label: "Resources" },
		]);
	});

	it("keeps a typed link as a link when the source changes", async () => {
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Docs");
		await dialog.getByRole("combobox", { name: "Link" }).fill("/docs");
		await chooseSource(screen, dialog, "Heading");
		await expect.element(dialog.getByText("1 selected")).toBeVisible();
		await expect.element(dialog.getByRole("textbox", { name: "Label" })).toHaveValue("");
		await dialog.getByRole("button", { name: "Add 1 item" }).click();

		await expect.element(screen.getByText("Added 1 item")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1])).toEqual([
			{ type: "custom", label: "Docs", customUrl: "/docs" },
		]);
	});

	it("points at what's missing when Add is pressed with a half-typed link", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Docs");
		await dialog.getByRole("button", { name: "Add 1 item" }).click();

		await expect.element(dialog.getByText("Enter a URL.")).toBeVisible();
		await expect.element(dialog.getByRole("combobox", { name: "Link" })).toHaveFocus();
		expect(api.createMenuItem).not.toHaveBeenCalled();
	});

	it("scrolls to the items it added and highlights them", async () => {
		const home = menuItem("home", "Home", { customUrl: "/" });
		const added = menuItem("new", "Docs", { customUrl: "/docs", sortOrder: 1 });
		vi.mocked(api.fetchMenu)
			.mockResolvedValueOnce({ ...menu, items: [home] })
			.mockResolvedValue({ ...menu, items: [home, added] });
		vi.mocked(api.createMenuItem).mockResolvedValue(added);
		const scrolled: Element[] = [];
		const animated: Element[] = [];
		const scroll = vi
			.spyOn(Element.prototype, "scrollIntoView")
			.mockImplementation(function (this: Element) {
				scrolled.push(this);
			});
		const animate = vi
			.spyOn(Element.prototype, "animate")
			.mockImplementation(function (this: Element) {
				animated.push(this);
				return {} as Animation;
			});
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		try {
			await screen.getByRole("button", { name: "Add items" }).first().click();
			const dialog = screen.getByRole("dialog", { name: "Add items" });
			await chooseSource(screen, dialog, "Custom link");
			await dialog.getByRole("textbox", { name: "Label" }).fill("Docs");
			await dialog.getByRole("combobox", { name: "Link" }).fill("/docs");
			await dialog.getByRole("button", { name: "Add 1 item" }).click();

			await vi.waitFor(() => expect(scrolled.at(-1)).toBe(row("new").firstElementChild));
			expect(animated).toContain(row("new").firstElementChild);
			expect(animated).not.toContain(row("home").firstElementChild);
		} finally {
			scroll.mockRestore();
			animate.mockRestore();
		}
	});

	it("loads more entries and adds one from a later page", async () => {
		vi.mocked(api.fetchContentList).mockImplementation(async (_collection, options) =>
			options?.cursor === "page-2"
				? { items: [entries.soon!] }
				: { items: [entries.pricing!], nextCursor: "page-2" },
		);
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await expect.element(dialog.getByRole("checkbox", { name: "Pricing" })).toBeVisible();
		await dialog.getByRole("button", { name: "Load more" }).click();
		const soon = dialog.getByRole("checkbox", { name: "Coming soon" });
		await expect.element(soon).toBeVisible();
		expect(soon.element().closest("label")?.textContent).toContain("Scheduled");
		await expect.element(dialog.getByRole("button", { name: "Load more" })).not.toBeInTheDocument();
		await soon.click();
		await dialog.getByRole("button", { name: "Add 1 item" }).click();

		await vi.waitFor(() =>
			expect(api.createMenuItem).toHaveBeenCalledWith(
				"main-menu",
				expect.objectContaining({ referenceCollection: "pages", referenceId: "soon" }),
				{ locale: "en" },
			),
		);
	});

	it("locks the picks while they're being added", async () => {
		vi.mocked(api.fetchContentList).mockResolvedValue({ items: [entries.pricing!] });
		let finish!: () => void;
		vi.mocked(api.createMenuItem).mockImplementation(
			() => new Promise((resolve) => (finish = () => resolve(rows[0]!))),
		);
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await screen.getByRole("button", { name: "Add items" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "Add items" });
		await dialog.getByRole("checkbox", { name: "Pricing" }).click();
		await chooseSource(screen, dialog, "Custom link");
		await dialog.getByRole("textbox", { name: "Label" }).fill("Docs");
		await dialog.getByRole("combobox", { name: "Link" }).fill("/docs");
		await dialog.getByRole("button", { name: "Add another link" }).click();
		await dialog.getByRole("button", { name: "Add 2 items" }).click();

		await expect.element(dialog.getByRole("checkbox", { name: "Docs" })).toBeDisabled();
		await expect.element(dialog.getByRole("textbox", { name: "Label" })).toBeDisabled();
		await expect.element(dialog.getByRole("button", { name: "Add another link" })).toBeDisabled();
		await expect.element(dialog.getByRole("combobox", { name: "Source" })).toBeDisabled();
		await expect.element(dialog.getByRole("combobox", { name: "Add to" })).toBeDisabled();

		finish();
		await vi.waitFor(() => expect(api.createMenuItem).toHaveBeenCalledTimes(2));
		finish();
		await expect.element(screen.getByText("Added 2 items")).toBeVisible();
		expect(vi.mocked(api.createMenuItem).mock.calls.map((call) => call[1].label)).toEqual([
			"Pricing",
			"Docs",
		]);
	});
});

describe("MenuEditor keyboard moves", () => {
	const items = [
		menuItem("1", "Home", { customUrl: "/" }),
		menuItem("2", "About", { customUrl: "/about", sortOrder: 1 }),
	];

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(api.fetchMenu).mockResolvedValue({ ...menu, items });
		vi.mocked(api.fetchManifest).mockResolvedValue(manifest);
		vi.mocked(api.fetchTaxonomyDefs).mockResolvedValue([]);
	});

	afterEach(() => {
		document.documentElement.dir = "ltr";
	});

	it.each([
		["left to right", "ltr", "{ArrowRight}"],
		["right to left", "rtl", "{ArrowLeft}"],
	])("nests a row with the inline arrow key in %s", async (_name, dir, deeper) => {
		document.documentElement.dir = dir;
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		const handle = screen.getByRole("button", { name: "Move About" });
		await expect.element(handle).toBeInTheDocument();
		handle.element().focus();
		await userEvent.keyboard(" ");
		await userEvent.keyboard(deeper);
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("About is inside Home, position 1 of 1."),
		);
		await userEvent.keyboard(" ");

		await vi.waitFor(() =>
			expect(api.reorderMenuItems).toHaveBeenCalledWith(
				"main-menu",
				{
					items: [
						{ id: "1", parentId: null, sortOrder: 0 },
						{ id: "2", parentId: "1", sortOrder: 0 },
					],
				},
				{ locale: "en" },
			),
		);
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Dropped About inside Home, position 1 of 1."),
		);
	});

	it("doesn't nest with the other inline arrow key in right to left", async () => {
		document.documentElement.dir = "rtl";
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		const handle = screen.getByRole("button", { name: "Move About" });
		await expect.element(handle).toBeInTheDocument();
		handle.element().focus();
		await userEvent.keyboard(" ");
		await userEvent.keyboard("{ArrowRight}");
		await userEvent.keyboard(" ");

		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Dropped About at the top level"),
		);
		expect(api.reorderMenuItems).not.toHaveBeenCalled();
	});
});

describe("MenuEditor saved order", () => {
	const home = menuItem("1", "Home", { customUrl: "/" });
	const about = menuItem("2", "About", { customUrl: "/about", sortOrder: 1 });
	const contact = menuItem("3", "Contact", { customUrl: "/contact", sortOrder: 2 });
	let saved: MenuItem[] = [];

	beforeEach(() => {
		vi.clearAllMocks();
		saved = [home, about, contact];
		vi.mocked(api.fetchMenu).mockImplementation(async () => ({ ...menu, items: saved }));
		vi.mocked(api.reorderMenuItems).mockImplementation(async (_name, input) => {
			const byId = new Map(saved.map((item) => [item.id, item]));
			saved = input.items.flatMap(({ id, parentId, sortOrder }) => {
				const stored = byId.get(id);
				return stored ? [{ ...stored, parentId, sortOrder }] : [];
			});
			return saved;
		});
		vi.mocked(api.deleteMenuItem).mockImplementation(async (_name, id) => {
			saved = saved.filter((item) => item.id !== id);
		});
		vi.mocked(api.fetchManifest).mockResolvedValue(manifest);
		vi.mocked(api.fetchTaxonomyDefs).mockResolvedValue([]);
	});

	function rowIds() {
		return Array.from(document.querySelectorAll("[data-menu-item-id]"), (element) =>
			element.getAttribute("data-menu-item-id"),
		);
	}

	async function chooseFromRowMenu(screen: Screen, label: string, action: string) {
		await screen.getByRole("button", { name: `Actions for ${label}` }).click();
		await screen
			.getByRole("menu", { name: `Actions for ${label}` })
			.getByRole("menuitem", { name: action })
			.click();
		await expect.element(screen.getByRole("menu")).not.toBeInTheDocument();
	}

	it("announces each move from the row menu with the row's new place", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		await chooseFromRowMenu(screen, "Contact", "Move up");
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Contact is at the top level, position 2 of 3."),
		);
		await chooseFromRowMenu(screen, "Contact", "Move up");
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Contact is at the top level, position 1 of 3."),
		);
		await vi.waitFor(() => expect(rowIds()).toEqual(["3", "1", "2"]));
		expect(api.reorderMenuItems).toHaveBeenCalledTimes(2);
	});

	it("drops a deleted row when a move cancels the delete's reload", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });
		await expect
			.element(screen.getByRole("button", { name: "Contact", exact: true }))
			.toBeVisible();
		const slowReload = Promise.withResolvers<MenuWithItems>();
		vi.mocked(api.fetchMenu).mockReturnValueOnce(slowReload.promise);

		await chooseFromRowMenu(screen, "Contact", "Delete");
		const confirm = screen.getByRole("dialog", { name: "Delete menu item?" });
		await confirm.getByRole("button", { name: "Delete" }).click();
		await expect.element(confirm).not.toBeInTheDocument();
		await vi.waitFor(() => expect(api.fetchMenu).toHaveBeenCalledTimes(2));
		await chooseFromRowMenu(screen, "Home", "Move down");

		await vi.waitFor(() => expect(rowIds()).toEqual(["2", "1"]));
	});

	it("moves a row down and nests it with the arrow keys", async () => {
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		const handle = screen.getByRole("button", { name: "Move Home" });
		await expect.element(handle).toBeInTheDocument();
		handle.element().focus();
		await userEvent.keyboard(" ");
		await userEvent.keyboard("{ArrowDown}");
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Home is at the top level, position 2 of 3."),
		);
		await userEvent.keyboard("{ArrowRight}");
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Home is inside About, position 1 of 1."),
		);
		await userEvent.keyboard(" ");

		await vi.waitFor(() =>
			expect(api.reorderMenuItems).toHaveBeenCalledWith(
				"main-menu",
				{
					items: [
						{ id: "2", parentId: null, sortOrder: 0 },
						{ id: "1", parentId: "2", sortOrder: 0 },
						{ id: "3", parentId: null, sortOrder: 1 },
					],
				},
				{ locale: "en" },
			),
		);
	});

	it("skips spots a lifted parent can't land in when moving it with the arrow keys", async () => {
		saved = [
			menuItem("h", "Guides", { customUrl: "/guides" }),
			menuItem("h1", "Setup", { customUrl: "/setup", parentId: "h" }),
			menuItem("h1a", "Install", { customUrl: "/install", parentId: "h1" }),
			menuItem("h1b", "Deploy", { customUrl: "/deploy", parentId: "h1", sortOrder: 1 }),
			menuItem("p", "Projects", { customUrl: "/projects", sortOrder: 1 }),
			menuItem("p1", "Archive", { customUrl: "/archive", parentId: "p" }),
		];
		const screen = await render(<MenuEditor />, { wrapper: Wrapper });

		const handle = screen.getByRole("button", { name: "Move Projects" });
		await expect.element(handle).toBeInTheDocument();
		handle.element().focus();
		await userEvent.keyboard(" ");
		await userEvent.keyboard("{ArrowUp}");
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("Projects is inside Guides, position 1 of 2."),
		);
		await userEvent.keyboard(" ");

		await vi.waitFor(() =>
			expect(vi.mocked(api.reorderMenuItems).mock.calls[0]?.[1].items).toEqual([
				{ id: "h", parentId: null, sortOrder: 0 },
				{ id: "p", parentId: "h", sortOrder: 0 },
				{ id: "p1", parentId: "p", sortOrder: 0 },
				{ id: "h1", parentId: "h", sortOrder: 1 },
				{ id: "h1a", parentId: "h1", sortOrder: 0 },
				{ id: "h1b", parentId: "h1", sortOrder: 1 },
			]),
		);
	});

	it("reloads a menu that another screen already loaded when the editor opens", async () => {
		const config: QueryClientConfig = {
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		};
		const qc = new QueryClient(config);
		qc.setQueryData<MenuWithItems>(["menu", "main-menu", null], {
			...menu,
			items: [menuItem("old", "Old item", { customUrl: "/old" })],
		});
		const screen = await render(<MenuEditor />, {
			wrapper: ({ children }) => (
				<Toasty>
					<QueryClientProvider client={qc}>{children}</QueryClientProvider>
				</Toasty>
			),
		});

		await expect
			.element(screen.getByRole("button", { name: "Contact", exact: true }))
			.toBeVisible();
		expect(screen.getByText("Old item").query()).toBeNull();
	});
});
