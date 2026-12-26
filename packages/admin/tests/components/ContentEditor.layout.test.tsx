/**
 * The content editor drawn from a collection's resolved editor layout: the header, page groups,
 * settings panel sections, and the personal sidebar rules for layout sections.
 */

import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import "../../dist/styles.css";
import {
	ContentEditor,
	type ContentEditorProps,
	type FieldDescriptor,
} from "../../src/components/ContentEditor";
import type { BylineSummary, ContentItem } from "../../src/lib/api";
import type { BlockType, ResolvedEditorLayout } from "../../src/lib/api/schema.js";
import { PluginAdminProvider, type PluginAdmins } from "../../src/lib/plugin-context";
import { layoutManifest, resolvedLayout } from "../utils/editor-layout";
import { render } from "../utils/render.tsx";
import { createMockFetch } from "../utils/test-helpers.js";

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, search: _search, ...props }: any) => <a {...props}>{children}</a>,
		useBlocker: () => ({ status: "idle" }),
	};
});

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchBylines: vi.fn(async () => ({ items: [], nextCursor: null })),
	};
});

vi.mock("../../src/components/TaxonomySidebar", () => ({
	TaxonomySidebar: () => <div data-testid="taxonomy-picker">Taxonomy picker</div>,
	useHasApplicableTaxonomies: () => true,
}));

vi.mock("../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: () => null,
}));

vi.mock("../../src/lib/api/editorial-threads.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/editorial-threads.js");
	return { ...actual, fetchEditorialThreads: vi.fn(async () => []) };
});

const FIELDS: Record<string, FieldDescriptor> = {
	title: { kind: "string", label: "Title", required: true },
	summary: { kind: "richText", label: "Summary" },
	client: { kind: "string", label: "Client" },
	year: { kind: "string", label: "Year", required: true },
	cover: { kind: "image", label: "Cover image" },
	content: { kind: "portableText", label: "Content" },
	featured: { kind: "boolean", label: "Featured" },
	note: { kind: "string", label: "Internal note" },
	sku: { kind: "string", label: "SKU", validation: { maxLength: 4 } },
};

const TAG_TAXONOMY = {
	id: "tax_tag",
	name: "tag",
	label: "Disciplines",
	hierarchical: false,
	collections: ["posts"],
};

const DESIGN_TERM = {
	id: "term_design",
	name: "design",
	slug: "design",
	label: "Design",
	children: [],
	locale: "en",
	translationGroup: null,
};

/** The answer for an entry whose only term has no translation it can show. */
const SPANISH_TERM_ONLY = {
	terms: [],
	unresolved: [
		{
			translationGroup: "tg_diseno",
			availableLocales: ["es"],
			translations: [{ id: "term_diseno", slug: "diseno", locale: "es" }],
		},
	],
	entryLocale: "en",
	defaultLocale: "en",
	implicitDefaultLocale: false,
};

function makeByline(id: string, displayName: string): BylineSummary {
	return {
		id,
		slug: id,
		displayName,
		bio: null,
		avatarMediaId: null,
		websiteUrl: null,
		userId: null,
		isGuest: true,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		locale: "en",
		translationGroup: null,
	};
}

const SAM = makeByline("by-sam", "Sam Rivera");
const LEE = makeByline("by-lee", "Lee Chen");
const KIM = makeByline("by-kim", "Kim Park");

const credit = (byline: BylineSummary, sortOrder: number) => ({
	byline,
	sortOrder,
	roleLabel: null,
});

function paragraph(key: string, text: string) {
	return {
		_type: "block",
		_key: key,
		style: "normal",
		markDefs: [],
		children: [{ _type: "span", _key: `${key}-s`, text, marks: [] }],
	};
}

function makeItem(overrides: Partial<ContentItem> = {}): ContentItem {
	return {
		id: "item-1",
		type: "posts",
		slug: "my-post",
		status: "draft",
		data: { title: "My Post" },
		authorId: "u-1",
		createdAt: "2025-01-15T10:30:00Z",
		updatedAt: "2025-01-15T10:30:00Z",
		publishedAt: null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: null,
		_rev: "rev-1",
		...overrides,
	};
}

function renderEditor(
	layout: ResolvedEditorLayout,
	props: Partial<ContentEditorProps> = {},
	pluginAdmins: PluginAdmins = {},
) {
	return render(
		<PluginAdminProvider pluginAdmins={pluginAdmins}>
			<ContentEditor
				collection="posts"
				collectionLabel="Post"
				fields={FIELDS}
				isNew={false}
				item={makeItem()}
				onSave={vi.fn()}
				currentUser={{ id: "u-1", role: 50 }}
				manifest={layoutManifest(layout, {
					taxonomies: [TAG_TAXONOMY],
					extra: { supports: ["drafts"] },
				})}
				{...props}
			/>
		</PluginAdminProvider>,
		{ wrapper: Toasty },
	);
}

/** The text of the elements that describe `element`. */
function descriptionOf(element: Element) {
	return (element.getAttribute("aria-describedby") ?? "")
		.split(" ")
		.map((id) => (id ? (document.getElementById(id)?.textContent ?? "") : ""))
		.join(" ");
}

async function publishNow(screen: Awaited<ReturnType<typeof renderEditor>>) {
	await screen.getByRole("button", { name: "Publish now", exact: true }).click();
	screen
		.getByRole("dialog", { name: "Publish now?" })
		.getByRole("button", { name: "Publish now", exact: true })
		.element()
		.click();
}

const header = () => document.querySelector<HTMLElement>("[data-emdash-editor-header]")!;
const inHeader = () => page.elementLocator(header());

/** The settings panel's sections in the order they render. */
const sectionIds = () =>
	Array.from(
		document.querySelectorAll<HTMLElement>('aside[aria-label="Settings"] [data-settings-section]'),
		(section) => section.dataset.settingsSection,
	);

function precedes(a: Element, b: Element) {
	return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

let mockFetch: ReturnType<typeof createMockFetch>;

beforeEach(() => {
	mockFetch = createMockFetch();
	mockFetch
		.on("GET", "/_emdash/api/taxonomies", { data: { taxonomies: [TAG_TAXONOMY] } })
		.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: {
				terms: [DESIGN_TERM],
				unresolved: [],
				entryLocale: "en",
				defaultLocale: "en",
				implicitDefaultLocale: true,
			},
		});
});

afterEach(() => {
	mockFetch.restore();
	localStorage.removeItem("emdash-editor-settings-panel");
});

describe("editor header", () => {
	it("renders its items in the listed order", async () => {
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["terms:tag", "title", "summary", "publishedAt", "cover"],
			}),
			{
				item: makeItem({ status: "published", publishedAt: "2025-03-02T12:00:00Z" }),
				onPublishedAtChange: vi.fn(),
			},
		);

		const chip = screen.getByRole("button", { name: "Remove Design" });
		await expect.element(chip).toBeVisible();
		const title = screen.getByRole("textbox", { name: "Title" }).element();
		const summary = screen.getByRole("textbox", { name: "Summary" }).element();
		const date = inHeader().getByRole("button", { name: "Mar 2, 2025" }).element();
		const cover = screen.getByRole("button", { name: "Add cover image", exact: true }).element();
		const order = [chip.element(), title, summary, date, cover];
		for (const element of order) expect(header().contains(element)).toBe(true);
		for (let index = 1; index < order.length; index++) {
			expect(precedes(order[index - 1]!, order[index]!)).toBe(true);
		}
	});

	it("draws the title, text and image without visible labels, named by their labels", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "summary", "cover"] }),
			{ item: makeItem({ data: { title: "", summary: "" } }) },
		);

		const title = screen.getByRole("textbox", { name: "Title" });
		await expect.element(title).toHaveAttribute("placeholder", "Untitled");
		await expect.element(title).toHaveAttribute("aria-required", "true");
		await expect
			.element(screen.getByRole("textbox", { name: "Summary" }))
			.toHaveAttribute("placeholder", expect.stringContaining("Add summary…"));
		for (const label of ["Title", "Summary"]) {
			for (const element of screen.getByText(label, { exact: true }).elements()) {
				if (header().contains(element)) expect(element).toHaveClass("sr-only");
			}
		}
		await expect
			.element(screen.getByRole("button", { name: "Add cover image", exact: true }))
			.toBeVisible();
	});

	it("draws property rows as one block, with a terms part as a labelled row", async () => {
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "client", "terms:tag", "year"],
			}),
		);

		const client = screen.getByRole("textbox", { name: "Client" });
		const year = screen.getByRole("textbox", { name: "Year" });
		const terms = screen.getByRole("group", { name: "Disciplines" });
		await expect.element(terms.getByRole("button", { name: "Remove Design" })).toBeVisible();
		await expect.element(client).toHaveAttribute("placeholder", "Empty");
		await expect.element(year).toHaveAttribute("placeholder", "Required");
		const block = client.element().closest("[data-editorial-field]")!.parentElement!;
		expect(block.contains(terms.element())).toBe(true);
		expect(block.contains(year.element())).toBe(true);
		expect(precedes(client.element(), terms.element())).toBe(true);
		expect(precedes(terms.element(), year.element())).toBe(true);
	});

	it("shows a taxonomy's terms row once when the manifest lists it in two locales", async () => {
		const layout = resolvedLayout({ title: "title", header: ["title", "client", "terms"] });
		const screen = await renderEditor(layout, {
			manifest: layoutManifest(layout, {
				taxonomies: [
					{ ...TAG_TAXONOMY, locale: "en", translationGroup: "tg_tag" },
					{
						...TAG_TAXONOMY,
						id: "tax_tag_fr",
						label: "Disciplines (fr)",
						locale: "fr",
						translationGroup: "tg_tag",
					},
				],
			}),
		});

		const terms = screen.getByRole("group", { name: "Disciplines" });
		await expect.element(terms.getByRole("button", { name: "Remove Design" })).toBeVisible();
		expect(terms.elements()).toHaveLength(1);
	});

	it("opens the terms menu from an empty terms row among property rows", async () => {
		mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: {
				terms: [],
				unresolved: [],
				entryLocale: "en",
				defaultLocale: "en",
				implicitDefaultLocale: true,
			},
		});
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "client", "terms:tag"] }),
		);

		const terms = screen.getByRole("group", { name: "Disciplines" });
		await expect.element(terms.getByText("Empty", { exact: true })).toBeVisible();
		await terms.getByRole("combobox", { name: /Add disciplines/ }).click();
		await expect.element(screen.getByRole("dialog", { name: "Disciplines" })).toBeVisible();
	});

	it("doesn't call a terms row empty when its term is in another language, and leads to it", async () => {
		mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: SPANISH_TERM_ONLY,
		});
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "client", "terms:tag"] }),
		);

		const terms = screen.getByRole("group", { name: "Disciplines" });
		const elsewhere = terms.getByRole("button", { name: "1 term in another language" });
		await expect.element(elsewhere).toBeVisible();
		await expect.element(terms.getByRole("combobox", { name: "Add disciplines" })).toBeVisible();
		expect(terms.getByText("Empty", { exact: true }).query()).toBeNull();

		await screen.getByRole("tab", { name: "Outline" }).click();
		await expect.element(screen.getByTestId("taxonomy-picker")).not.toBeVisible();
		await elsewhere.click();
		await expect.element(screen.getByTestId("taxonomy-picker")).toBeVisible();
	});

	it("reads the count of terms in other languages in order in a right-to-left entry", async () => {
		mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: { ...SPANISH_TERM_ONLY, entryLocale: "ar" },
		});
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "client", "terms:tag"] }),
			{ item: makeItem({ locale: "ar" }) },
		);

		const count = screen.getByText("1 term in another language");
		await expect.element(count).toBeVisible();
		expect(getComputedStyle(header()).direction).toBe("rtl");
		const text = count.element().firstChild!;
		const range = document.createRange();
		range.setStart(text, 0);
		range.setEnd(text, 1);
		const digit = range.getBoundingClientRect();
		range.setStart(text, 2);
		range.setEnd(text, text.textContent!.length);
		expect(digit.left).toBeLessThan(range.getBoundingClientRect().left);
	});

	it.each([false, true])(
		"doesn't call a terms row empty when its terms can't be read (read-only: %s)",
		async (readOnly) => {
			mockFetch.on(
				"GET",
				"/_emdash/api/content/posts/item-1/terms/tag",
				{ error: { code: "TERMS_GET_ERROR", message: "Failed to get entry terms" } },
				500,
			);
			const screen = await renderEditor(
				resolvedLayout({ title: "title", header: ["title", "client", "terms:tag"] }),
				{ readOnly },
			);

			const label = screen.getByText("Disciplines", { exact: true }).first();
			await expect.element(label).toBeVisible();
			const terms = screen.getByRole("group", { name: "Disciplines" });
			await expect.element(terms).toBeInTheDocument();
			expect(terms.getByText("Empty", { exact: true }).query()).toBeNull();
			expect(terms.getByRole("combobox").elements()).toHaveLength(readOnly ? 0 : 1);
		},
	);

	it("shows an empty terms row as text to someone who can't edit the entry", async () => {
		mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: { terms: [], unresolved: [], entryLocale: "en" },
		});
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "client", "terms:tag"] }),
			{ readOnly: true },
		);

		const terms = screen.getByRole("group", { name: "Disciplines" });
		await expect.element(terms.getByText("Empty", { exact: true })).toBeVisible();
		expect(terms.getByRole("combobox").query()).toBeNull();
	});

	it("marks a required property row as required while it holds a value", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "client", "year"] }),
			{ item: makeItem({ data: { title: "My Post", client: "Acme", year: "2024" } }) },
		);

		await expect.element(screen.getByRole("textbox", { name: "Year" })).toHaveValue("2024");
		const label = (name: string) => document.getElementById(`field-${name}-frame-label`)!;
		expect(label("year").parentElement!.textContent).toContain("Year*");
		expect(label("client").parentElement!.textContent).not.toContain("*");
	});

	it("puts bylines, date and reading time on one line", async () => {
		const words = Array.from({ length: 450 }, (_, index) => `word${index}`).join(" ");
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "bylines", "publishedAt", "readingTime"],
			}),
			{
				item: makeItem({
					status: "published",
					publishedAt: "2025-03-02T12:00:00Z",
					data: { title: "My Post", content: [paragraph("b1", words)] },
					bylines: [credit(SAM, 0), credit(LEE, 1)],
				}),
				onPublishedAtChange: vi.fn(),
			},
		);

		const bylines = screen.getByRole("toolbar", { name: "Bylines" });
		const date = inHeader().getByRole("button", { name: "Mar 2, 2025" });
		await expect.element(bylines.getByText("Sam Rivera", { exact: true })).toBeVisible();
		await expect.element(bylines.getByText("Lee Chen", { exact: true })).toBeVisible();
		const line = bylines.element().closest("[data-emdash-editor-header] > *")!;
		expect(line.contains(date.element())).toBe(true);
		await expect.poll(() => line.textContent).toContain("3 min read");
	});

	it("keeps each dot clear of the controls beside it, and hides it where a line starts", async () => {
		await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "bylines", "publishedAt", "readingTime"],
			}),
			{
				item: makeItem({
					status: "published",
					publishedAt: "2025-03-02T12:00:00Z",
					data: { title: "My Post", content: [paragraph("b1", "Hello world")] },
					bylines: [credit(SAM, 0)],
				}),
				availableBylines: [SAM, LEE],
				availableBylinesLoaded: true,
				onPublishedAtChange: vi.fn(),
			},
		);
		const add = inHeader().getByRole("combobox", { name: "Add byline" });
		const date = inHeader().getByRole("button", { name: "Mar 2, 2025" });
		await expect.element(inHeader().getByText("1 min read")).toBeVisible();
		const line = date.element().closest<HTMLElement>("[data-header-block] > *")!;
		const dots = () =>
			inHeader()
				.getByText("·")
				.elements()
				.map((dot) => {
					const range = document.createRange();
					range.selectNodeContents(dot);
					return range.getBoundingClientRect();
				});
		const box = (locator: typeof add) => locator.element().getBoundingClientRect();

		const [first, second] = dots();
		const before = first!.left - box(add).right;
		const after = box(date).left - first!.right;
		// A focus ring is 2px wide.
		expect(before).toBeGreaterThan(3);
		expect(after).toBeCloseTo(before, 0);
		expect(second!.left - box(date).right).toBeCloseTo(after, 0);

		line.style.width = "150px";
		const clipped = line.getBoundingClientRect().left;
		expect(box(date).top).toBeGreaterThan(box(add).bottom);
		expect(dots()[0]!.right).toBeLessThanOrEqual(clipped);
	});

	it("saves the bylines chosen in the header, which the settings panel shows too", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
			{
				onSave,
				item: makeItem({ data: { title: "My Post", year: "2025" } }),
				availableBylines: [SAM, LEE],
				availableBylinesLoaded: true,
			},
		);

		await screen.getByRole("combobox", { name: "Add byline" }).click();
		await screen.getByRole("option", { name: "Lee Chen" }).click();
		await screen.getByRole("option", { name: "Sam Rivera" }).click();
		await userEvent.keyboard("{Escape}");

		await expect
			.element(
				screen
					.getByRole("complementary", { name: "Settings" })
					.getByRole("button", { name: "Reorder Lee Chen" }),
			)
			.toBeInTheDocument();
		await screen.getByRole("button", { name: "Save", exact: true }).first().click();
		expect(onSave.mock.lastCall![0].bylines).toEqual([
			{ bylineId: "by-lee", roleLabel: null },
			{ bylineId: "by-sam", roleLabel: null },
		]);
	});

	it("names the automatic byline again once the chosen one is removed and saved", async () => {
		const automatic = { ...credit(SAM, 0), source: "inferred" as const };
		function Page() {
			const [saved, setSaved] = React.useState({
				item: makeItem({ data: { title: "My Post", year: "2025" }, bylines: [credit(LEE, 0)] }),
				token: 0,
			});
			return (
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={FIELDS}
					item={saved.item}
					autosaveCompletionToken={saved.token}
					onSave={vi.fn()}
					onAutosave={() =>
						setSaved(({ item, token }) => ({
							item: { ...item, bylines: [automatic], _rev: "rev-2" },
							token: token + 1,
						}))
					}
					availableBylines={[SAM, LEE]}
					availableBylinesLoaded
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(
						resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
					)}
				/>
			);
		}
		await render(<Page />, { wrapper: Toasty });

		await inHeader().getByRole("button", { name: "Remove Lee Chen" }).click();
		expect(header().textContent).not.toContain("Sam Rivera");
		await vi.waitFor(() => expect(header().textContent).toContain("Sam Rivera"), {
			timeout: 5000,
		});
	});

	it("keeps the automatic byline when a saved addition is undone and someone else is added", async () => {
		const automatic = { ...credit(SAM, 0), source: "inferred" as const };
		const autosaved = vi.fn();
		function Page() {
			const [saved, setSaved] = React.useState({
				item: makeItem({ bylines: [automatic] }),
				token: 0,
			});
			return (
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={FIELDS}
					item={saved.item}
					autosaveCompletionToken={saved.token}
					onSave={vi.fn()}
					onAutosave={({ bylines = [] }) => {
						autosaved(bylines.map(({ bylineId }) => bylineId));
						const people = bylines.map(({ bylineId }, index) =>
							credit(
								[SAM, LEE, KIM].find(({ id }) => id === bylineId)!,
								index,
							),
						);
						setSaved(({ item, token }) => ({
							item: { ...item, bylines: people.length > 0 ? people : [automatic] },
							token: token + 1,
						}));
					}}
					availableBylines={[SAM, LEE, KIM]}
					availableBylinesLoaded
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(
						resolvedLayout({ title: "title", header: ["title", "bylines"] }),
					)}
				/>
			);
		}
		const screen = await render(<Page />, { wrapper: Toasty });
		const add = inHeader().getByRole("combobox", { name: "Add byline" });

		await add.click();
		await screen.getByRole("option", { name: "Lee Chen" }).click();
		await vi.waitFor(() => expect(autosaved).toHaveBeenCalledTimes(1), { timeout: 5000 });
		expect(autosaved).toHaveBeenLastCalledWith([SAM.id, LEE.id]);

		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(() => header().textContent).toContain("Removed Lee Chen");
		expect(header().textContent).toContain("Automatic, from the entry's owner.");
		await screen.getByRole("option", { name: "Kim Park" }).click();
		await vi.waitFor(() => expect(autosaved).toHaveBeenCalledTimes(2), { timeout: 5000 });
		expect(autosaved).toHaveBeenLastCalledWith([SAM.id, KIM.id]);
	});

	it("offers to read the bylines again when that failed", async () => {
		const onRetryBylines = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
			{ availableBylinesLoaded: false, onRetryBylines },
		);

		await inHeader().getByRole("combobox", { name: "Add byline" }).click();
		const menu = screen.getByRole("dialog", { name: "Bylines" });
		await menu.getByRole("button", { name: "Retry" }).click();
		expect(onRetryBylines).toHaveBeenCalledOnce();
		expect(menu.getByText("Loading…").query()).toBeNull();
	});

	it("saves with the keyboard shortcut from an open header menu", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
			{
				onSave,
				item: makeItem({ data: { title: "My Post", year: "2025" } }),
				availableBylines: [SAM, LEE],
				availableBylinesLoaded: true,
			},
		);

		await inHeader().getByRole("combobox", { name: "Add byline" }).click();
		await screen.getByRole("option", { name: "Lee Chen" }).click();
		await userEvent.keyboard("{Control>}s{/Control}");
		await vi.waitFor(() => expect(onSave).toHaveBeenCalledOnce());
		expect(onSave.mock.lastCall![0].bylines).toEqual([{ bylineId: "by-lee", roleLabel: null }]);
	});

	it("takes a removal back only on the entry it was made on", async () => {
		const noTags = {
			data: {
				terms: [],
				unresolved: [],
				entryLocale: "en",
				defaultLocale: "en",
				implicitDefaultLocale: true,
			},
		};
		mockFetch
			.on("POST", "/_emdash/api/content/posts/item-1/terms/tag", noTags)
			.on("GET", "/_emdash/api/content/posts/item-2/terms/tag", noTags);
		const fetched = vi.spyOn(globalThis, "fetch");
		const editor = (id: string, bylines: BylineSummary[]) => (
			<PluginAdminProvider pluginAdmins={{}}>
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={FIELDS}
					item={makeItem({ id, bylines: bylines.map(credit) })}
					onSave={vi.fn()}
					availableBylines={[SAM, LEE]}
					availableBylinesLoaded
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(
						resolvedLayout({
							title: "title",
							body: "content",
							header: ["terms:tag", "title", "bylines"],
						}),
						{ taxonomies: [TAG_TAXONOMY] },
					)}
				/>
			</PluginAdminProvider>
		);
		const screen = await render(editor("item-2", [SAM]), { wrapper: Toasty });
		const tags = screen.getByRole("toolbar", { name: "Disciplines" });
		const people = screen.getByRole("toolbar", { name: "Bylines" });
		await expect.element(tags).toBeVisible();
		await screen.rerender(editor("item-1", [SAM, LEE]));
		await tags.getByRole("button", { name: "Remove Design" }).click();
		await people.getByRole("button", { name: "Remove Lee Chen" }).click();

		await screen.rerender(editor("item-2", [SAM]));
		for (const add of [tags.getByRole("combobox"), people.getByRole("combobox")]) {
			await expect.element(add).toBeVisible();
			(add.element() as HTMLElement).focus();
			await userEvent.keyboard("{Control>}z{/Control}");
		}
		await expect.element(people.getByRole("button", { name: "Remove Sam Rivera" })).toBeVisible();
		expect(people.getByRole("button", { name: "Remove Lee Chen" }).query()).toBeNull();
		const saves = fetched.mock.calls.filter(([, init]) => init?.method === "POST");
		expect(saves.map(([url]) => url)).toEqual(["/_emdash/api/content/posts/item-1/terms/tag"]);
	});

	it("only names the bylines for someone who can't change them", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
			{ item: makeItem({ bylines: [credit(SAM, 0)] }), currentUser: { id: "u-1", role: 30 } },
		);

		await expect.poll(() => header().textContent).toContain("Sam Rivera");
		expect(screen.getByRole("combobox", { name: "Add byline" }).query()).toBeNull();
		expect(screen.getByRole("button", { name: "Remove Sam Rivera" }).query()).toBeNull();
	});

	it("pastes text with line breaks into the title on one line, in one undo step", async () => {
		const screen = await renderEditor(resolvedLayout({ title: "title", header: ["title"] }));
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.click();
		await userEvent.keyboard("{End} now");
		const source = document.createElement("textarea");
		source.value = " first\nnew\n";
		document.body.append(source);
		onTestFinished(() => source.remove());
		source.select();
		await userEvent.copy();
		await title.click();
		const input = title.element() as HTMLTextAreaElement;
		input.setSelectionRange(2, 2);

		await userEvent.paste();

		await expect.element(title).toHaveValue("My first new Post now");
		expect([input.selectionStart, input.selectionEnd]).toEqual([12, 12]);
		document.execCommand("undo");
		await expect.element(title).toHaveValue("My Post now");
	});

	it("keeps the caret after a line break that reaches the title another way", async () => {
		const screen = await renderEditor(resolvedLayout({ title: "title", header: ["title"] }));
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.click();
		const input = title.element() as HTMLTextAreaElement;
		input.setSelectionRange(2, 2);

		document.execCommand("insertText", false, " first\nnew");

		await expect.element(title).toHaveValue("My first new Post");
		expect([input.selectionStart, input.selectionEnd]).toEqual([12, 12]);
	});

	it("fits the title again when its font arrives after it was measured", async () => {
		const screen = await renderEditor(resolvedLayout({ title: "title", header: ["title"] }));
		const title = screen.getByRole("textbox", { name: "Title" }).element();
		await expect.poll(() => title.scrollHeight - title.clientHeight).toBe(0);
		title.style.letterSpacing = "20rem";
		expect(title.scrollHeight).toBeGreaterThan(title.clientHeight);

		document.fonts.dispatchEvent(new Event("loadingdone"));

		expect(title.scrollHeight).toBe(title.clientHeight);
	});

	it("wraps the title and lead at the header's width", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "summary"] }),
			{ item: makeItem({ data: { title: "A title", summary: "A summary" } }) },
		);

		const title = screen.getByRole("textbox", { name: "Title" });
		await expect.element(title).toBeVisible();
		const width = header().getBoundingClientRect().width;
		for (const name of ["Title", "Summary"]) {
			const box = screen.getByRole("textbox", { name }).element().getBoundingClientRect();
			expect(box.width).toBeLessThanOrEqual(width);
			expect(box.width).toBeGreaterThan(width - 48);
		}
	});

	it("offers to add terms, bylines and a date an entry doesn't have, and leaves out a reading time of nothing", async () => {
		mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
			data: {
				terms: [],
				unresolved: [],
				entryLocale: "en",
				defaultLocale: "en",
				implicitDefaultLocale: true,
			},
		});
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["terms", "title", "bylines", "publishedAt", "readingTime"],
			}),
		);

		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		expect(header().textContent).not.toMatch(/min read/);
		await expect.element(screen.getByRole("combobox", { name: "Add disciplines" })).toBeVisible();
		await expect.element(screen.getByRole("combobox", { name: "Add byline" })).toBeVisible();
		await expect.element(screen.getByText("Not published yet", { exact: true })).toBeVisible();
	});

	it("moves from the title to the next header field on Enter", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "summary"] }),
		);
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.click();

		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByRole("textbox", { name: "Summary" })).toHaveFocus();
		await expect.element(title).toHaveValue("My Post");
	});

	it("moves from the title to the body on Enter when nothing else is in the header", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "bylines"] }),
		);
		await screen.getByRole("textbox", { name: "Title" }).click();

		await userEvent.keyboard("{Enter}");

		await expect.poll(() => document.activeElement?.closest(".ProseMirror")).not.toBeNull();
	});
});

const COVER = {
	id: "",
	src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
	width: 1600,
	height: 900,
};

function noTerms() {
	mockFetch.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
		data: {
			terms: [],
			unresolved: [],
			entryLocale: "en",
			defaultLocale: "en",
			implicitDefaultLocale: true,
		},
	});
}

describe("header rhythm", () => {
	const box = (element: Element) => element.getBoundingClientRect();
	const rule = () => header().querySelector("hr");

	it("holds a lead closest to its title, then the date, then the image", async () => {
		await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "summary", "publishedAt", "cover"],
			}),
			{
				item: makeItem({
					status: "published",
					publishedAt: "2025-03-02T12:00:00Z",
					data: { title: "My Post", summary: "A summary", cover: COVER },
				}),
				onPublishedAtChange: vi.fn(),
			},
		);

		const title = box(document.querySelector("#field-title")!.closest("[data-editorial-field]")!);
		const lead = box(document.querySelector("#field-summary")!.closest("[data-editorial-field]")!);
		const date = box(
			inHeader()
				.getByRole("button", { name: "Mar 2, 2025" })
				.element()
				.closest("[data-emdash-editor-header] > *")!,
		);
		const cover = box(header().querySelector("img")!);
		const gaps = [lead.top - title.bottom, date.top - lead.bottom, cover.top - date.bottom];
		expect(gaps[0]).toBeGreaterThan(0);
		expect(gaps[1]).toBeGreaterThan(gaps[0]!);
		expect(gaps[2]).toBeGreaterThan(gaps[1]!);
	});

	it("keeps a terms row's chips level with the first line of a label that takes two", async () => {
		const label = "Disciplines this project draws on";
		mockFetch.on("GET", "/_emdash/api/taxonomies", {
			data: { taxonomies: [{ ...TAG_TAXONOMY, label }] },
		});
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "client", "terms:tag"] }),
		);
		const chip = screen.getByRole("toolbar", { name: label }).getByText("Design", { exact: true });
		await expect.element(chip).toBeVisible();

		const lines = document.createRange();
		lines.selectNodeContents(screen.getByText(label, { exact: true }).element());
		const [first, second] = lines.getClientRects();
		expect(second).toBeDefined();
		const middle = ({ top, bottom }: DOMRect) => (top + bottom) / 2;
		expect(Math.abs(middle(box(chip.element())) - middle(first!))).toBeLessThan(2);
	});

	it("takes no space for a terms line with no terms, where terms can't be added", async () => {
		noTerms();
		const layout = (items: string[]) =>
			resolvedLayout({ title: "title", body: "content", header: items });
		const titleTop = async (items: string[]) => {
			const screen = await renderEditor(layout(items), { readOnly: true });
			const title = screen.getByRole("textbox", { name: "Title" });
			await expect.element(title).toBeVisible();
			const top = box(title.element()).top - box(header()).top;
			await screen.unmount();
			return top;
		};

		expect(await titleTop(["terms", "title"])).toBe(await titleTop(["title"]));
	});

	it("closes the header with a line only when it holds more than the title and lead", async () => {
		noTerms();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "summary", "terms"] }),
			{ readOnly: true },
		);
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		await expect.poll(rule).toBeNull();
		await screen.unmount();

		await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "client"] }),
		);
		await expect.poll(rule).not.toBeNull();
		expect(precedes(document.querySelector("#field-client")!, rule()!)).toBe(true);
	});

	it("draws the line above an image that ends the header, and under the text after one that starts it", async () => {
		const item = makeItem({ data: { title: "My Post", client: "Acme", cover: COVER } });
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "client", "cover"] }),
			{ item },
		);
		await expect.poll(rule).not.toBeNull();
		expect(precedes(document.querySelector("#field-client")!, rule()!)).toBe(true);
		expect(precedes(rule()!, header().querySelector("img")!)).toBe(true);
		await screen.unmount();

		await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["cover", "title", "client"] }),
			{ item },
		);
		await expect.poll(rule).not.toBeNull();
		expect(precedes(document.querySelector("#field-client")!, rule()!)).toBe(true);
	});

	it("reads in the entry's direction under an admin in the other one", async () => {
		const layout = resolvedLayout({
			title: "title",
			body: "content",
			header: ["title", "client"],
		});
		await renderEditor(layout, {
			manifest: {
				...layoutManifest(layout, { extra: { supports: ["drafts"] } }),
				contentLocale: { defaultLocale: "en", implicit: false },
			},
			item: makeItem({ locale: "ar", data: { title: "", client: "" } }),
		});

		const title = document.querySelector("#field-title")!;
		expect(getComputedStyle(document.documentElement).direction).toBe("ltr");
		expect(getComputedStyle(title).direction).toBe("rtl");
		const label = document.getElementById("field-client-frame-label")!;
		expect(box(label).left).toBeGreaterThan(box(document.querySelector("#field-client")!).left);
		const body = document.querySelector("[data-emdash-editor-variant='document'] .ProseMirror")!;
		expect(getComputedStyle(body).direction).toBe("rtl");

		await userEvent.fill(title, "«2026»");
		expect(getComputedStyle(title).direction).toBe("rtl");
		await userEvent.fill(title, "«2026» release");
		await expect.poll(() => getComputedStyle(title).direction).toBe("ltr");
	});

	it("doesn't move the page when the first word typed gives it a reading time", async () => {
		const pageTop = () =>
			box(document.querySelector("[data-emdash-editor-variant='document'] .ProseMirror")!).top;
		const typeFirstWord = async (items: string[], props: Partial<ContentEditorProps> = {}) => {
			const screen = await renderEditor(
				resolvedLayout({ title: "title", body: "content", header: items }),
				{ item: makeItem({ data: { title: "My Post", content: [] } }), ...props },
			);
			// The outline shows the same reading time, so it says when the first word was counted.
			await screen.getByRole("tab", { name: "Outline", exact: true }).click();
			await screen.getByRole("textbox", { name: "Title" }).click();
			await userEvent.keyboard("{Enter}");
			await expect.poll(() => document.activeElement?.closest(".ProseMirror")).not.toBeNull();
			const before = pageTop();
			await userEvent.keyboard("Word");
			await expect.element(screen.getByText("1 min read").first()).toBeVisible();
			const shown = header().textContent!.includes("1 min read");
			const moved = pageTop() - before;
			await screen.unmount();
			return { shown, moved };
		};

		expect(await typeFirstWord(["title", "bylines", "publishedAt", "readingTime"])).toEqual({
			shown: true,
			moved: 0,
		});
		// An author can write but not choose bylines, so there's no line for the reading time to join.
		const author = { currentUser: { id: "u-1", role: 30 } };
		expect(await typeFirstWord(["title", "bylines", "readingTime"], author)).toEqual({
			shown: false,
			moved: 0,
		});
		expect(await typeFirstWord(["title", "readingTime"])).toEqual({ shown: true, moved: 0 });
	});
});

describe("comment controls", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "summary", "client", "cover"],
	});
	const long = "A title long enough to run to the very end of its line and wrap onto the next one";

	afterEach(() => page.viewport(1280, 800));

	it.each([1280, 390])("take no width from the title and lead at %spx", async (width) => {
		await page.viewport(width, 900);
		const screen = await renderEditor(layout, {
			item: makeItem({ data: { title: long, summary: long } }),
		});

		for (const name of ["Title", "Summary", "Client"]) {
			const control = screen.getByRole("button", { name: `Comment on ${name}` });
			await expect.element(control).toBeInTheDocument();
			const edge = header().getBoundingClientRect().right;
			const rect = control.element().getBoundingClientRect();
			expect(rect.left).toBeGreaterThanOrEqual(edge - 0.5);
			expect(rect.right).toBeLessThanOrEqual(width);
		}
		const title = screen.getByRole("textbox", { name: "Title" }).element();
		expect(title.getBoundingClientRect().right).toBeCloseTo(
			header().getBoundingClientRect().right,
			0,
		);
	});

	it("sits in one row with a cover's other actions, and works where the cover can't be changed", async () => {
		const screen = await renderEditor(layout, {
			readOnly: true,
			item: makeItem({ data: { title: "My Post", cover: COVER } }),
		});

		const cover = screen.getByRole("group", { name: "Cover image" });
		await expect.element(cover.getByRole("button", { name: "Replace" })).toBeDisabled();
		await expect.element(cover.getByRole("button", { name: "Remove image" })).toBeDisabled();
		const comment = cover.getByRole("button", { name: "Comment on Cover image" });
		await expect.element(comment).toBeEnabled();
		const boxes = cover
			.getByRole("button")
			.elements()
			.map((element) => element.getBoundingClientRect())
			.toSorted((a, b) => a.left - b.left);
		expect(new Set(boxes.map((rect) => Math.round(rect.top))).size).toBe(1);
		for (let index = 1; index < boxes.length; index++) {
			expect(boxes[index]!.left).toBeGreaterThanOrEqual(boxes[index - 1]!.right);
		}
	});
});

describe("page groups and settings panel sections", () => {
	const groupedLayout = resolvedLayout({
		title: "title",
		body: "content",
		page: ["content", { id: "about", label: "About the client", fields: ["client", "year"] }],
		panel: ["featured", { id: "inventory", label: "Inventory", fields: ["sku"] }],
	});

	it("renders a page group under its heading and panel groups as their own sections after Details", async () => {
		const screen = await renderEditor(groupedLayout);

		const about = screen.getByRole("region", { name: "About the client" });
		await expect
			.element(about.getByRole("heading", { name: "About the client", level: 2 }))
			.toBeVisible();
		await expect.element(about.getByRole("textbox", { name: "Client" })).toBeVisible();

		const panel = screen.getByRole("complementary", { name: "Settings" });
		await expect
			.element(
				panel.getByRole("region", { name: "Details" }).getByRole("switch", { name: "Featured" }),
			)
			.toBeInTheDocument();
		await expect
			.element(
				panel.getByRole("region", { name: "Inventory" }).getByRole("textbox", { name: "SKU" }),
			)
			.toBeInTheDocument();
		expect(sectionIds().slice(0, 3)).toEqual(["publish", "details", "group:inventory"]);
	});

	it("starts a group's heading where its fields start in a right-to-left admin", async () => {
		document.documentElement.dir = "rtl";
		onTestFinished(() => document.documentElement.removeAttribute("dir"));
		const screen = await renderEditor(groupedLayout);
		const textRight = (element: Element) => {
			const range = document.createRange();
			range.selectNodeContents(element);
			return range.getBoundingClientRect().right;
		};

		for (const [heading, label] of [
			["About the client", "Client"],
			["Inventory", "SKU"],
		] as const) {
			const title = screen.getByRole("heading", { name: heading });
			await expect.element(title).toBeInTheDocument();
			const region = title.element().closest("section")!;
			const first = [...region.querySelectorAll("label")].find((element) =>
				element.textContent!.startsWith(label),
			)!;
			expect(textRight(title.element())).toBeCloseTo(textRight(first), 0);
		}
	});

	it("has no Details section when every panel field is in a group", async () => {
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				panel: [{ id: "inventory", label: "Inventory", fields: ["sku"] }],
			}),
		);

		await expect
			.element(
				screen
					.getByRole("complementary", { name: "Settings" })
					.getByRole("region", { name: "Inventory" }),
			)
			.toBeInTheDocument();
		expect(sectionIds()).not.toContain("details");
	});
});

describe("field frame", () => {
	it("gives property rows and panel fields the comment control, and keeps the body without one", async () => {
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "client"],
				panel: ["note"],
			}),
		);

		await expect
			.element(screen.getByRole("button", { name: "Comment on Client" }))
			.toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: "Comment on Internal note" }))
			.toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: "Comment on Title" }))
			.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Comment on Content" }).query()).toBeNull();
		for (const name of ["client", "note", "title"]) {
			expect(
				document.getElementById(`field-${name}`)?.closest(`[data-editorial-field="${name}"]`),
			).not.toBeNull();
		}
	});

	it("wraps a long label in the settings panel before the comment control", async () => {
		const label = "Primary point of contact for partner organisations and press enquiries";
		const screen = await renderEditor(resolvedLayout({ title: "title", panel: ["note"] }), {
			fields: { ...FIELDS, note: { kind: "string", label } },
		});

		const control = screen.getByRole("button", { name: `Comment on ${label}` });
		await expect.element(control).toBeInTheDocument();
		const button = control.element().getBoundingClientRect();
		const text = document.createRange();
		text.selectNodeContents(document.querySelector('[data-editorial-field="note"] label')!);
		const lines = [...text.getClientRects()];
		expect(new Set(lines.map((line) => Math.round(line.top))).size).toBeGreaterThan(1);
		for (const line of lines) expect(line.right).toBeLessThanOrEqual(button.left);
	});

	it("keeps the title's and lead's comment controls clear of their text", async () => {
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "summary"] }),
			{ item: makeItem({ data: { title: "A title", summary: "A summary" } }) },
		);

		for (const name of ["Title", "Summary"]) {
			const control = screen.getByRole("button", { name: `Comment on ${name}` });
			await expect.element(control).toBeInTheDocument();
			const button = control.element().getBoundingClientRect();
			const text = screen.getByRole("textbox", { name }).element().getBoundingClientRect();
			const overlaps =
				button.left < text.right &&
				text.left < button.right &&
				button.top < text.bottom &&
				text.top < button.bottom;
			expect(overlaps).toBe(false);
		}
	});

	it.each([
		["a property row", "Client"],
		["a settings panel field", "Internal note"],
	])("opens a comment on %s of an entry the user can't edit", async (_place, label) => {
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "client"],
				panel: ["note"],
			}),
			{ readOnly: true },
		);
		await expect.element(screen.getByRole("textbox", { name: label })).toBeDisabled();

		await screen.getByRole("button", { name: `Comment on ${label}` }).click();

		await expect
			.element(
				screen
					.getByRole("complementary", { name: "Comments" })
					.getByRole("combobox", { name: "Comment" }),
			)
			.toHaveFocus();
	});
});

describe("personal sidebar layout", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "terms:tag"],
		panel: ["note", { id: "inventory", label: "Inventory", fields: ["sku"] }],
	});

	it("shows layout sections a saved order doesn't list directly after Publish, moving nothing else", async () => {
		const screen = await renderEditor(layout, {
			adminLayout: { order: ["taxonomies", "publish", "url-language"], hidden: [] },
		});
		await expect
			.element(
				screen
					.getByRole("complementary", { name: "Settings" })
					.getByRole("region", { name: "Inventory" }),
			)
			.toBeInTheDocument();

		expect(sectionIds().slice(0, 5)).toEqual([
			"taxonomies",
			"publish",
			"details",
			"group:inventory",
			"url-language",
		]);
	});

	it("shows a hidden layout section where it holds a required field, and hides it where it doesn't", async () => {
		const adminLayout = { order: [], hidden: ["details", "group:inventory"] };
		const screen = await renderEditor(layout, {
			fields: { ...FIELDS, sku: { ...FIELDS.sku!, required: true } },
			adminLayout,
		});
		await expect
			.element(
				screen
					.getByRole("complementary", { name: "Settings" })
					.getByRole("region", { name: "Inventory" }),
			)
			.toBeInTheDocument();
		expect(sectionIds()).not.toContain("details");
	});

	it("shows a hidden Taxonomies section when a field link names it", async () => {
		const props: Partial<ContentEditorProps> = {
			adminLayout: { order: [], hidden: ["taxonomies"] },
		};
		const hidden = await renderEditor(layout, props);
		await expect.element(hidden.getByRole("textbox", { name: "Title" })).toBeVisible();
		expect(sectionIds()).not.toContain("taxonomies");
		await hidden.unmount();

		const screen = await renderEditor(layout, { ...props, focusField: "taxonomies" });

		await expect.element(screen.getByTestId("taxonomy-picker")).toBeVisible();
		expect(sectionIds()).toContain("taxonomies");
	});
});

describe("settings panel tabs", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title"],
		panel: ["note"],
	});
	const fields: Record<string, FieldDescriptor> = {
		title: FIELDS.title!,
		content: FIELDS.content!,
		note: { ...FIELDS.note!, required: true },
	};

	it("keeps the open tab when the screen gets too narrow for the panel", async () => {
		onTestFinished(() => page.viewport(1280, 800));
		const screen = await renderEditor(layout, { fields });
		await screen.getByRole("tab", { name: "Outline" }).click();

		await page.viewport(800, 800);
		await screen.getByRole("button", { name: "Show settings" }).click();

		await expect
			.element(screen.getByRole("tab", { name: "Outline" }))
			.toHaveAttribute("aria-selected", "true");
	});

	it("opens the next entry on its first tab", async () => {
		const editor = (id: string) => (
			<PluginAdminProvider pluginAdmins={{}}>
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={fields}
					item={makeItem({ id })}
					onSave={vi.fn()}
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(layout, { extra: { supports: ["drafts"] } })}
				/>
			</PluginAdminProvider>
		);
		const screen = await render(editor("item-1"), { wrapper: Toasty });
		await screen.getByRole("tab", { name: "Outline" }).click();
		await expect.element(screen.getByRole("tabpanel", { name: "Outline" })).toBeVisible();

		await screen.rerender(editor("item-2"));
		await expect.element(screen.getByRole("tabpanel", { name: "Details" })).toBeVisible();
	});

	it("opens the phone sheet on its tabs, not on Save draft", async () => {
		await page.viewport(390, 844);
		onTestFinished(() => page.viewport(1280, 800));
		const screen = await renderEditor(layout, {
			fields,
			onAutosave: vi.fn(),
			supportsDrafts: true,
			supportsRevisions: true,
		});
		await screen.getByRole("button", { name: "Show settings" }).click();

		const sheet = screen.getByRole("navigation", { name: "Settings" });
		await expect.element(sheet.getByRole("tab", { name: "Details" })).toHaveFocus();
		await expect.element(sheet.getByRole("button", { name: "Save draft" })).toBeVisible();
	});

	it("opens the tab of a field that stops a save", async () => {
		const screen = await renderEditor(layout, { fields });
		await screen.getByRole("tab", { name: "Outline" }).click();
		const note = screen.getByLabelText("Internal note", { exact: true });
		await expect.element(note).not.toBeVisible();

		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(note).toBeVisible();
		await expect.element(note).toHaveFocus();
	});

	it("has no outline of a body that can't be edited", async () => {
		const body = {
			...paragraph("a", "Text"),
			children: [{ _type: "span", _key: "a-s", text: "Text", marks: ["sparkle"] }],
		};
		const screen = await renderEditor(layout, {
			fields,
			item: makeItem({ data: { title: "My Post", note: "Kept", content: [body] } }),
		});

		await expect.element(screen.getByText("This content cannot be edited safely")).toBeVisible();
		await expect.element(screen.getByRole("tab", { name: "Outline" })).not.toBeInTheDocument();
		await expect.element(screen.getByRole("textbox", { name: "Internal note" })).toBeVisible();
	});
});

describe("validation in display order", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "year"],
		panel: ["note", { id: "inventory", label: "Inventory", fields: ["sku"] }],
	});

	it("opens the closed settings panel and focuses an empty required panel field on publish", async () => {
		localStorage.setItem("emdash-editor-settings-panel", "hidden");
		const onPublish = vi.fn();
		const screen = await renderEditor(layout, {
			fields: {
				...FIELDS,
				year: { ...FIELDS.year!, required: false },
				note: { ...FIELDS.note!, required: true },
			},
			onPublish,
		});
		expect(document.querySelector('aside[aria-label="Settings"]')).toHaveAttribute("inert");

		await screen.getByRole("button", { name: "Publish now", exact: true }).click();
		screen
			.getByRole("dialog", { name: "Publish now?" })
			.getByRole("button", { name: "Publish now", exact: true })
			.element()
			.click();

		await expect.element(screen.getByRole("textbox", { name: "Internal note" })).toHaveFocus();
		expect(document.querySelector('aside[aria-label="Settings"]')).not.toHaveAttribute("inert");
		expect(onPublish).not.toHaveBeenCalled();
	});

	it("reveals the first problem in display order: the header before the settings panel", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(layout, {
			fields: { ...FIELDS, note: { ...FIELDS.note!, required: true } },
			item: makeItem({ data: { title: "My Post", year: "", note: "" } }),
			onSave,
		});
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");

		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(screen.getByRole("textbox", { name: "Year" })).toHaveFocus();
		await expect.element(screen.getByText("This field is required").first()).toBeVisible();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("shows a hidden group section holding an over-long value when publish stops on it", async () => {
		const onPublish = vi.fn();
		const screen = await renderEditor(layout, {
			fields: { ...FIELDS, year: { ...FIELDS.year!, required: false } },
			item: makeItem({ data: { title: "My Post", sku: "TOO-LONG" } }),
			adminLayout: { order: [], hidden: ["group:inventory"] },
			onPublish,
		});
		expect(sectionIds()).not.toContain("group:inventory");

		await screen.getByRole("button", { name: "Publish now", exact: true }).click();
		screen
			.getByRole("dialog", { name: "Publish now?" })
			.getByRole("button", { name: "Publish now", exact: true })
			.element()
			.click();

		await expect.element(screen.getByRole("textbox", { name: "SKU" })).toHaveFocus();
		expect(sectionIds()).toContain("group:inventory");
		expect(onPublish).not.toHaveBeenCalled();
	});
});

describe("what a reveal points at", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "year", "bylines"],
		panel: ["note", "count"],
	});
	const fields: Record<string, FieldDescriptor> = {
		title: FIELDS.title!,
		content: FIELDS.content!,
		year: FIELDS.year!,
		note: FIELDS.note!,
		count: { kind: "number", label: "Count" },
	};

	const background = (element: Element) => getComputedStyle(element).backgroundColor;
	const panelSection = (id: string) =>
		document.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)!;
	const frameOf = (field: string) =>
		document.querySelector<HTMLElement>(`[data-editorial-field="${field}"]`)!;

	/** Where every section and field sits, which a tint must not change. */
	const places = () =>
		Array.from(
			document.querySelectorAll("[data-settings-section], [data-editorial-field]"),
			(element) => {
				const { top, left, width, height } = element.getBoundingClientRect();
				return [top, left, width, height];
			},
		);

	it("tints a section that was already on screen for a moment, moving nothing", async () => {
		const screen = await renderEditor(layout, { fields });
		await screen.getByRole("combobox", { name: "Add byline" }).click();
		const section = panelSection("bylines");
		section.scrollIntoView({ block: "center" });
		const plain = background(section);
		const before = places();

		await screen.getByRole("button", { name: "Roles and profiles" }).click();

		await expect.poll(() => background(section)).not.toBe(plain);
		expect(places()).toEqual(before);
		await expect.poll(() => background(section), { timeout: 3000 }).toBe(plain);
		expect(places()).toEqual(before);
	});

	it("tints the field a blocked save stops on, wherever it is", async () => {
		const screen = await renderEditor(layout, {
			fields: { ...fields, note: { ...fields.note!, required: true } },
			item: makeItem({ data: { title: "My Post", year: "", note: "" } }),
		});
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
		const plainYear = background(frameOf("year"));

		await screen.getByRole("button", { name: "Save" }).first().click();
		await expect.element(screen.getByRole("textbox", { name: "Year" })).toHaveFocus();
		expect(background(frameOf("year"))).not.toBe(plainYear);

		await screen.getByRole("textbox", { name: "Year" }).fill("2026");
		const plainNote = background(frameOf("note"));
		await screen.getByRole("button", { name: "Save" }).first().click();
		await expect.element(screen.getByRole("textbox", { name: "Internal note" })).toHaveFocus();
		expect(background(frameOf("note"))).not.toBe(plainNote);
	});

	it("holds the tint still, then drops it, under reduced motion", async () => {
		await cdp().send("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-motion", value: "reduce" }],
		});
		onTestFinished(() => cdp().send("Emulation.setEmulatedMedia", { features: [] }));
		const screen = await renderEditor(layout, { fields });
		await screen.getByRole("combobox", { name: "Add byline" }).click();
		const section = panelSection("bylines");
		const plain = background(section);

		const seen = new Set<string>();
		await screen.getByRole("button", { name: "Roles and profiles" }).click();
		await expect.poll(() => background(section)).not.toBe(plain);
		while (background(section) !== plain) {
			seen.add(background(section));
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
		expect(seen.size).toBe(1);
	});

	it("opens the phone sheet on a value the browser refuses to submit", async () => {
		await page.viewport(390, 844);
		onTestFinished(() => page.viewport(1280, 800));
		const onSave = vi.fn();
		const screen = await renderEditor(layout, {
			fields: { ...fields, year: { ...fields.year!, required: false } },
			onSave,
		});
		await screen.getByRole("button", { name: "Show settings" }).click();
		const count = screen.getByRole("spinbutton", { name: "Count" });
		await expect.element(count).toBeVisible();
		await userEvent.type(count, "1e");
		await screen.getByRole("button", { name: "Close settings" }).click();
		await expect.element(count).not.toBeInTheDocument();

		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(count).toBeVisible();
		await expect.element(count).toHaveFocus();
		expect(onSave).not.toHaveBeenCalled();
	});
});

describe("messages for values that stop a save", () => {
	it("says why each field stops the save, linked to its control in every place", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["title", "sku", "rating"],
				page: ["content", "count"],
				panel: ["note"],
			}),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					sku: FIELDS.sku!,
					rating: { kind: "number", label: "Rating", validation: { min: 1, max: 10 } },
					count: { kind: "number", label: "Count", integer: true },
					note: { kind: "string", label: "Internal note", required: true },
				},
				item: makeItem({
					data: { title: "My Post", sku: "TOO-LONG", rating: 50, count: 1.5, note: "" },
				}),
				onSave,
			},
		);
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.fill("");

		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(title).toHaveFocus();
		expect(onSave).not.toHaveBeenCalled();
		const expected: Array<[Element, string]> = [
			[title.element(), "This field is required"],
			[screen.getByRole("textbox", { name: "SKU" }).element(), "8 of 4 characters"],
			[screen.getByRole("spinbutton", { name: "Rating" }).element(), "Between 1 and 10"],
			[screen.getByRole("spinbutton", { name: "Count" }).element(), "Enter a whole number"],
			[screen.getByRole("textbox", { name: "Internal note" }).element(), "This field is required"],
		];
		for (const [control, message] of expected) {
			expect(control).toHaveAttribute("aria-invalid", "true");
			expect(descriptionOf(control)).toContain(message);
		}
	});

	it("describes a length limit on the title, the lead and a boxed text field", async () => {
		const limit = { validation: { maxLength: 4 } };
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "summary"], page: ["notes"] }),
			{
				fields: {
					title: { ...FIELDS.title!, ...limit },
					summary: { ...FIELDS.summary!, ...limit },
					notes: { kind: "richText", label: "Notes", ...limit },
				},
				item: makeItem({ data: { title: "My Post", summary: "abc", notes: "abc" } }),
			},
		);

		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		for (const [name, message] of [
			["Title", "7 of 4 characters"],
			["Summary", "3 of 4 characters"],
			["Notes", "3 of 4 characters"],
		] as const) {
			await expect
				.poll(() => descriptionOf(screen.getByRole("textbox", { name }).element()))
				.toContain(message);
		}
	});

	it("says an empty required header image is required once a save is tried", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", header: ["title", "cover"] }),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					cover: { ...FIELDS.cover!, required: true },
				},
				onSave,
			},
		);
		const cover = screen.getByRole("button", { name: "Add cover image", exact: true });
		await expect.element(cover).not.toHaveAttribute("aria-invalid");
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");

		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(cover).toHaveAttribute("aria-invalid", "true");
		expect(descriptionOf(cover.element())).toContain("This field is required");
	});

	it("doesn't flag an empty required field that a plugin widget draws, and saves it", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", page: ["content", "color"] }),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					color: { kind: "string", label: "Color", required: true, widget: "picker:color" },
				},
				item: makeItem({ data: { title: "My Post", color: "" } }),
				onSave,
			},
			{
				picker: {
					fields: { color: ({ id }: { id: string }) => <input id={id} aria-label="Color" /> },
				},
			},
		);
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");

		await screen.getByRole("button", { name: "Save" }).first().click();

		await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(screen.getByText("This field is required").query()).toBeNull();
	});

	it("says why a plugin widget's over-long value stops the save", async () => {
		const onSave = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", page: ["content", "code"] }),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					code: {
						kind: "string",
						label: "Code",
						widget: "picker:code",
						validation: { maxLength: 4 },
					},
				},
				item: makeItem({ data: { title: "My Post", code: "TOO-LONG" } }),
				onSave,
			},
			{
				picker: {
					fields: {
						code: ({ id, value }: { id: string; value: unknown }) => (
							<input id={id} aria-label="Code" defaultValue={String(value)} />
						),
					},
				},
			},
		);
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");

		await screen.getByRole("button", { name: "Save" }).first().click();

		await expect.element(screen.getByText("8 of 4 characters")).toBeVisible();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("stops publishing on an empty required entry ID field in the closed settings panel", async () => {
		localStorage.setItem("emdash-editor-settings-panel", "hidden");
		const onPublish = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", panel: ["related"] }),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					related: { kind: "reference", label: "Related entry", required: true },
				},
				onPublish,
			},
		);

		await publishNow(screen);

		await expect.element(screen.getByRole("textbox", { name: "Related entry" })).toHaveFocus();
		expect(onPublish).not.toHaveBeenCalled();
	});
});

describe("empty required fields in the settings panel", () => {
	const cases = [
		{
			kind: "text",
			field: { ...FIELDS.summary!, required: true },
			control: (screen: Awaited<ReturnType<typeof renderEditor>>) =>
				screen.getByRole("textbox", { name: "Summary" }),
		},
		{
			kind: "image",
			field: { ...FIELDS.cover!, required: true },
			control: (screen: Awaited<ReturnType<typeof renderEditor>>) =>
				screen.getByRole("button", { name: "Select image" }),
		},
	];

	function renderWithPanelField(field: FieldDescriptor, onPublish: () => void) {
		return renderEditor(resolvedLayout({ title: "title", body: "content", panel: ["extra"] }), {
			fields: { title: FIELDS.title!, content: FIELDS.content!, extra: field },
			item: makeItem({ data: { title: "My Post", extra: field.kind === "image" ? null : "" } }),
			onPublish,
		});
	}

	async function expectStoppedOn(
		screen: Awaited<ReturnType<typeof renderEditor>>,
		control: ReturnType<(typeof cases)[number]["control"]>,
		onPublish: () => void,
	) {
		await expect.element(control).toHaveFocus();
		expect(onPublish).not.toHaveBeenCalled();
		expect(control).toHaveAttribute("aria-invalid", "true");
		expect(descriptionOf(control.element())).toContain("This field is required");
		expect(screen.getByText("This field is required").elements()).toHaveLength(1);
	}

	it.each(cases)(
		"opens the closed panel and focuses an empty required $kind field on publish",
		async ({ field, control }) => {
			localStorage.setItem("emdash-editor-settings-panel", "hidden");
			const onPublish = vi.fn();
			const screen = await renderWithPanelField(field, onPublish);
			expect(document.querySelector('aside[aria-label="Settings"]')).toHaveAttribute("inert");

			await publishNow(screen);

			await expectStoppedOn(screen, control(screen), onPublish);
			expect(document.querySelector('aside[aria-label="Settings"]')).not.toHaveAttribute("inert");
		},
	);

	it.each(cases)(
		"opens the settings sheet and focuses an empty required $kind field on publish on a phone",
		async ({ field, control }) => {
			await page.viewport(390, 844);
			try {
				const onPublish = vi.fn();
				const screen = await renderWithPanelField(field, onPublish);
				const sheet = () =>
					document.querySelector('nav[data-sidebar="sidebar"][data-mobile="true"]');
				expect(sheet()?.getAttribute("data-state")).not.toBe("expanded");

				await publishNow(screen);

				await expectStoppedOn(screen, control(screen), onPublish);
				expect(sheet()?.getAttribute("data-state")).toBe("expanded");
			} finally {
				await page.viewport(1280, 800);
			}
		},
	);
});

describe("status changes", () => {
	it("unpublishes an entry whose required field is empty", async () => {
		const onUnpublish = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title", "year"] }),
			{
				item: makeItem({
					status: "published",
					liveRevisionId: "rev-1",
					draftRevisionId: "rev-1",
					data: { title: "My Post", year: "" },
				}),
				supportsDrafts: true,
				onUnpublish,
			},
		);

		await screen.getByRole("button", { name: "Unpublish Post", exact: true }).click();
		const confirm = screen
			.getByRole("dialog", { name: "Unpublish Post?" })
			.getByRole("button", { name: "Unpublish", exact: true });
		await expect.element(confirm).toBeVisible();
		confirm.element().click();

		await vi.waitFor(() => expect(onUnpublish).toHaveBeenCalled());
	});

	it("shows the invalid URL that stops an unpublish", async () => {
		const onUnpublish = vi.fn();
		const screen = await renderEditor(
			resolvedLayout({ title: "title", header: ["title"], panel: ["link"] }),
			{
				fields: { title: FIELDS.title!, link: { kind: "url", label: "Link" } },
				item: makeItem({
					status: "published",
					liveRevisionId: "rev-1",
					draftRevisionId: "rev-1",
					data: { title: "My Post", link: "https://intranet/page" },
				}),
				supportsDrafts: true,
				onUnpublish,
			},
		);

		await screen.getByRole("button", { name: "Unpublish Post", exact: true }).click();
		const confirm = screen
			.getByRole("dialog", { name: "Unpublish Post?" })
			.getByRole("button", { name: "Unpublish", exact: true });
		await expect.element(confirm).toBeVisible();
		confirm.element().click();

		const link = screen.getByRole("textbox", { name: "Link" });
		await expect.element(link).toHaveFocus();
		expect(descriptionOf(link.element())).toContain("Enter a valid URL");
		expect(onUnpublish).not.toHaveBeenCalled();
	});
});

describe("pinned bars", () => {
	const NOTES_BLOCK: BlockType = {
		id: "notes-type",
		slug: "notes",
		label: "Notes",
		currentVersion: 1,
		source: "seed",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		versions: [
			{
				id: "notes-v1",
				blockTypeId: "notes-type",
				version: 1,
				fields: [{ slug: "text", label: "Text", type: "portableText" }],
				fingerprint: "notes",
				active: true,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};

	it("keeps the body's toolbar clear of the bars that stick in the fields under it", async () => {
		const lines = (key: string) =>
			Array.from({ length: 30 }, (_, index) => paragraph(`${key}${index}`, `Line ${index}`));
		const screen = await renderEditor(
			resolvedLayout({ title: "title", body: "content", page: ["content", "extra", "sections"] }),
			{
				fields: {
					title: FIELDS.title!,
					content: FIELDS.content!,
					extra: { kind: "portableText", label: "Extra" },
					sections: { kind: "blocks", label: "Sections", blockTypes: [NOTES_BLOCK] },
				},
				item: makeItem({
					data: {
						title: "My Post",
						content: lines("c"),
						extra: lines("e"),
						sections: [{ _type: "notes", _key: "block-1", _version: 1, text: lines("b") }],
					},
				}),
			},
		);
		screen.container.style.height = "600px";
		const query = (selector: string) => document.querySelector<HTMLElement>(selector)!;
		await vi.waitFor(() => query("[data-block-toggle]").click());
		await expect
			.poll(() => query("[data-blocks-field] [data-emdash-editor-toolbar]"))
			.not.toBeNull();
		const canvas = query("[data-emdash-editor-canvas]");
		// Room to scroll the last field's end to the top.
		query(".emdash-editor-page").style.paddingBottom = "1000px";
		const toolbar = query('[data-emdash-editor-toolbar="document"]');
		const bold = toolbar.querySelector<HTMLElement>('[aria-label="Bold"]')!;
		const boldTakesClicks = () => {
			const { left, top, width, height } = bold.getBoundingClientRect();
			return bold.contains(document.elementFromPoint(left + width / 2, top + height / 2));
		};

		for (const [bar, field] of [
			[
				query('#field-extra [data-emdash-editor-toolbar="boxed"]'),
				query('[data-editorial-field="extra"]'),
			],
			[query("[data-block-head]"), query('[data-editorial-field="sections"]')],
		] as const) {
			const scrollPast = (edge: number) => {
				canvas.scrollTop += edge - canvas.getBoundingClientRect().top;
			};
			scrollPast(field.getBoundingClientRect().top + 300);
			expect(bar.getBoundingClientRect().top).toBeCloseTo(
				toolbar.getBoundingClientRect().bottom,
				0,
			);
			expect(boldTakesClicks()).toBe(true);

			// The end of what the bar sticks in pushes it up under the toolbar.
			scrollPast(bar.parentElement!.getBoundingClientRect().bottom - 60);
			expect(bar.getBoundingClientRect().top).toBeLessThan(toolbar.getBoundingClientRect().bottom);
			expect(boldTakesClicks()).toBe(true);
		}
	});
});

describe("read-only entries", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "summary", "client", "cover"],
		panel: ["note"],
	});

	it("disables the pinned toolbar, the header and the settings panel fields", async () => {
		const screen = await renderEditor(layout, {
			readOnly: true,
			item: makeItem({
				data: {
					title: "My Post",
					summary: "A summary",
					cover: COVER,
					content: [paragraph("p1", "Hello world")],
				},
			}),
		});

		const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
		await expect.element(toolbar.getByRole("button", { name: "Bold" })).toBeInTheDocument();
		const buttons = [...toolbar.element().querySelectorAll("button")];
		expect(buttons.length).toBeGreaterThan(10);
		for (const button of buttons) expect(button).toBeDisabled();
		for (const name of ["Title", "Summary", "Client", "Internal note"]) {
			await expect.element(screen.getByRole("textbox", { name })).toBeDisabled();
		}
		await expect.element(screen.getByRole("button", { name: "Replace" })).toBeDisabled();
	});

	it("shows a reader no prompts to add what's missing", async () => {
		noTerms();
		const screen = await renderEditor(
			resolvedLayout({
				title: "title",
				body: "content",
				header: ["terms", "title", "summary", "bylines", "publishedAt", "cover"],
			}),
			{ readOnly: true, onSchedule: vi.fn() },
		);

		await expect.element(screen.getByText("Not published yet", { exact: true })).toBeVisible();
		expect(header().textContent).not.toMatch(/Add /);
		expect(screen.getByRole("textbox", { name: "Summary" }).query()).toBeNull();
		expect(
			screen.getByRole("button", { name: "Not published yet", exact: true }).query(),
		).toBeNull();
	});
});

describe("the date in the header", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "publishedAt"],
	});
	const published = () =>
		makeItem({
			status: "published",
			publishedAt: "2025-03-02T12:00:00Z",
			liveRevisionId: "live",
			draftRevisionId: "live",
		});

	it("changes the publication date where it shows, and gives it the focus back", async () => {
		const onPublishedAtChange = vi.fn(async () => undefined);
		const screen = await renderEditor(layout, { item: published(), onPublishedAtChange });
		const date = page
			.elementLocator(header())
			.getByRole("button", { name: /Change publication date/ });
		await expect.element(date).toHaveTextContent("Mar 2, 2025");

		await date.click();
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("textbox", { name: "Minute" }).fill("41");
		await dialog.getByRole("button", { name: "Save date" }).click();

		await expect.element(dialog).not.toBeInTheDocument();
		expect(onPublishedAtChange).toHaveBeenCalledOnce();
		expect(onPublishedAtChange.mock.calls[0]![0]).toMatch(/^2025-03-02T\d\d:41/);
		await expect.element(date).toHaveFocus();
	});

	it("only shows the publication date to someone who can't publish other people's entries", async () => {
		const screen = await renderEditor(layout, {
			item: published(),
			onPublishedAtChange: vi.fn(),
			currentUser: { id: "u-1", role: 30 },
		});

		await expect.element(inHeader().getByText("Mar 2, 2025")).toBeVisible();
		expect(screen.getByRole("button", { name: /Change publication date/ }).query()).toBeNull();
	});

	it("schedules an entry that isn't published, and keeps the focus on its date", async () => {
		const onSchedule = vi.fn(async () => undefined);
		const scheduledAt = "2030-12-24T09:00:00Z";
		function Harness() {
			const [item, setItem] = React.useState(makeItem());
			return (
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={FIELDS}
					item={item}
					onSave={vi.fn()}
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(layout, { extra: { supports: ["drafts"] } })}
					onSchedule={async (...args) => {
						await onSchedule(...(args as []));
						setItem((current) => ({ ...current, scheduledAt }));
					}}
				/>
			);
		}
		const screen = await render(<Harness />, { wrapper: Toasty });

		await inHeader().getByRole("button", { name: "Not published yet" }).click();
		const dialog = screen.getByRole("dialog", { name: "Schedule publication" });
		await dialog.getByRole("button", { name: "Schedule", exact: true }).click();

		await expect.poll(() => onSchedule.mock.calls.length).toBe(1);
		const date = page
			.elementLocator(header())
			.getByRole("button", { name: /Scheduled for .*Dec 24, 2030/ });
		await expect.element(date).toHaveFocus();
		await date.click();
		await expect.element(screen.getByRole("dialog", { name: "Change schedule" })).toBeVisible();
	});

	describe("removing the schedule", () => {
		const scheduled = () => makeItem({ scheduledAt: "2030-12-24T09:00:00Z" });
		const headerDate = () => inHeader().getByRole("button", { name: /Scheduled for/ });
		const removeFromHeader = async () => {
			await headerDate().click();
			const dialog = page.getByRole("dialog", { name: "Change schedule" });
			await dialog.getByRole("button", { name: "Remove schedule" }).click();
			return dialog;
		};

		it("leaves the focus on the date, which says the entry isn't published", async () => {
			function Harness() {
				const [item, setItem] = React.useState(scheduled());
				return (
					<ContentEditor
						collection="posts"
						collectionLabel="Post"
						fields={FIELDS}
						item={item}
						onSave={vi.fn()}
						currentUser={{ id: "u-1", role: 50 }}
						manifest={layoutManifest(layout, { extra: { supports: ["drafts"] } })}
						onSchedule={vi.fn()}
						onUnschedule={async () => setItem((current) => ({ ...current, scheduledAt: null }))}
					/>
				);
			}
			await render(<Harness />, { wrapper: Toasty });
			const dialog = await removeFromHeader();
			await expect.element(dialog).not.toBeInTheDocument();
			await expect
				.element(inHeader().getByRole("button", { name: "Not published yet" }))
				.toHaveFocus();
		});

		it("shows a failure in the dialog, and gives the date the focus back when that closes", async () => {
			await renderEditor(layout, {
				item: scheduled(),
				onSchedule: vi.fn(),
				onUnschedule: vi.fn().mockRejectedValue(new Error("Server says no")),
			});
			const dialog = await removeFromHeader();
			await expect.element(dialog.getByText("Server says no")).toBeVisible();
			await userEvent.keyboard("{Escape}");
			await expect.element(dialog).not.toBeInTheDocument();
			await expect.element(headerDate()).toHaveFocus();
		});
	});

	it("takes the focus back from a schedule that a newer version of the entry stopped", async () => {
		function Harness() {
			const [conflict, setConflict] = React.useState(false);
			return (
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={FIELDS}
					item={makeItem()}
					onSave={vi.fn()}
					currentUser={{ id: "u-1", role: 50 }}
					manifest={layoutManifest(layout, { extra: { supports: ["drafts"] } })}
					hasSaveConflict={conflict}
					onSchedule={async () => {
						setConflict(true);
						throw new Error("This entry changed somewhere else.");
					}}
				/>
			);
		}
		const screen = await render(<Harness />, { wrapper: Toasty });
		const date = inHeader().getByRole("button", { name: "Not published yet" });
		await date.click();
		const dialog = screen.getByRole("dialog", { name: "Schedule publication" });
		await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
		await expect.element(dialog.getByText("This entry changed somewhere else.")).toBeVisible();

		await userEvent.keyboard("{Escape}");
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(date).toHaveFocus();
	});

	it("is text where the entry can't be scheduled", async () => {
		const screen = await renderEditor(layout, { onSchedule: vi.fn(), supportsScheduling: false });

		await expect.element(screen.getByText("Not published yet", { exact: true })).toBeVisible();
		expect(screen.getByRole("button", { name: "Not published yet" }).query()).toBeNull();
	});
});

describe("moving through the page with the keyboard", () => {
	const layout = resolvedLayout({
		title: "title",
		body: "content",
		header: ["title", "summary", "cover", "client", "publishedAt"],
	});
	const item = () =>
		makeItem({
			data: {
				title: "My Post",
				summary: "One\nTwo",
				client: "Acme",
				content: [paragraph("p1", "Hello world")],
			},
		});
	const caret = () => {
		const active = document.activeElement;
		return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
			? [active.id, active.selectionStart]
			: [active?.closest(".ProseMirror") ? "body" : null];
	};
	const placeCaret = (id: string, at: number) => {
		const control = document.querySelector<HTMLTextAreaElement>(`#${id}`)!;
		control.focus();
		control.setSelectionRange(at, at);
	};

	it("goes down through the header's text to the body, and back up", async () => {
		const screen = await renderEditor(layout, { item: item() });
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		placeCaret("field-title", "My Post".length);

		await userEvent.keyboard("{ArrowDown}");
		expect(caret()).toEqual(["field-summary", 0]);

		placeCaret("field-summary", "One\nTwo".length);
		await userEvent.keyboard("{ArrowDown}");
		expect(caret()).toEqual(["field-client", 0]);

		await userEvent.keyboard("{ArrowDown}");
		await expect.poll(caret).toEqual(["body"]);

		await userEvent.keyboard("{ArrowUp}");
		expect(caret()).toEqual(["field-client", "Acme".length]);

		await userEvent.keyboard("{ArrowUp}");
		expect(caret()).toEqual(["field-summary", "One\nTwo".length]);

		placeCaret("field-summary", 0);
		await userEvent.keyboard("{ArrowUp}");
		expect(caret()).toEqual(["field-title", "My Post".length]);
	});

	it("moves by line inside a lead of several lines", async () => {
		const screen = await renderEditor(layout, { item: item() });
		await expect.element(screen.getByRole("textbox", { name: "Summary" })).toBeVisible();

		placeCaret("field-summary", 1);
		await userEvent.keyboard("{ArrowDown}");
		expect(caret()).toEqual(["field-summary", "One\nT".length]);

		await userEvent.keyboard("{ArrowUp}");
		expect(caret()).toEqual(["field-summary", 1]);
	});

	it("goes on from the end of a lead with Enter, and breaks its line anywhere else", async () => {
		const screen = await renderEditor(layout, { item: item() });
		const lead = screen.getByRole("textbox", { name: "Summary" });
		await expect.element(lead).toBeVisible();

		placeCaret("field-summary", 1);
		await userEvent.keyboard("{Enter}");
		await expect.element(lead).toHaveValue("O\nne\nTwo");

		placeCaret("field-summary", "O\nne\nTwo".length);
		await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
		await expect.element(lead).toHaveValue("O\nne\nTwo\n");
		await expect.element(lead).toHaveFocus();

		await userEvent.keyboard("{Enter}");
		expect(caret()).toEqual(["field-client", 0]);
		await expect.element(lead).toHaveValue("O\nne\nTwo\n");
	});

	it("goes from an empty lead to the body with Enter", async () => {
		const titleLeadBody = resolvedLayout({
			title: "title",
			body: "content",
			header: ["title", "summary"],
		});
		const screen = await renderEditor(titleLeadBody, {
			item: makeItem({ data: { title: "My Post", content: [paragraph("p1", "Hello world")] } }),
		});
		const title = screen.getByRole("textbox", { name: "Title" });
		await expect.element(title).toBeVisible();
		placeCaret("field-title", "My Post".length);
		await userEvent.keyboard("{Enter}{Enter}");
		await expect.poll(caret).toEqual(["body"]);
		await expect.element(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("");
	});

	it("breaks the line at the end of a lead with nothing after it", async () => {
		const onlyLead = resolvedLayout({ title: "title", header: ["title", "summary"] });
		const screen = await renderEditor(onlyLead, { item: item() });
		const lead = screen.getByRole("textbox", { name: "Summary" });
		await expect.element(lead).toBeVisible();
		placeCaret("field-summary", "One\nTwo".length);
		await userEvent.keyboard("{Enter}");
		await expect.element(lead).toHaveValue("One\nTwo\n");
		await expect.element(lead).toHaveFocus();
	});

	it("leaves an input method's Enter in the lead", async () => {
		const screen = await renderEditor(layout, { item: item() });
		const lead = screen.getByRole("textbox", { name: "Summary" });
		await expect.element(lead).toBeVisible();
		placeCaret("field-summary", "One\nTwo".length);
		for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
			lead
				.element()
				.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
				);
			await expect.element(lead).toHaveFocus();
		}
	});

	it("leaves selections, modifier keys and an input method's own arrows alone", async () => {
		const screen = await renderEditor(layout, { item: item() });
		const title = screen.getByRole("textbox", { name: "Title" });
		await expect.element(title).toBeVisible();
		placeCaret("field-title", 0);

		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
		const input = title.element() as HTMLTextAreaElement;
		expect(input.selectionStart).toBe(0);
		expect(input.selectionEnd).toBe("My Post".length);
		await expect.element(title).toHaveFocus();

		placeCaret("field-title", "My Post".length);
		for (const init of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }]) {
			input.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ArrowDown",
					bubbles: true,
					cancelable: true,
					...init,
				}),
			);
			expect(caret()[0]).toBe("field-title");
		}
	});
});

describe("a new entry", () => {
	const layout = resolvedLayout({ title: "title", body: "content", header: ["title", "summary"] });
	const isNew = { isNew: true, item: undefined };

	afterEach(() => page.viewport(1280, 800));

	it("starts with the cursor in its title", async () => {
		const screen = await renderEditor(layout, isNew);
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
	});

	it("leaves the title alone on a small screen, where the keyboard would cover the page", async () => {
		await page.viewport(390, 800);
		const screen = await renderEditor(layout, isNew);
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		await expect.element(screen.getByRole("textbox", { name: "Title" })).not.toHaveFocus();
	});

	it("goes to the field a link names instead", async () => {
		const screen = await renderEditor(layout, { ...isNew, focusField: "summary" });
		await expect.element(screen.getByRole("textbox", { name: "Summary" })).toHaveFocus();
	});

	it("doesn't take the focus from an entry that exists", async () => {
		const screen = await renderEditor(layout);
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
		await expect.element(screen.getByRole("textbox", { name: "Title" })).not.toHaveFocus();
	});
});
