import { Toasty } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { userEvent } from "vitest/browser";

import { TaxonomySidebar as TaxonomySection } from "../../src/components/TaxonomySidebar";
import { EntryTermsProvider, type EntryTermsProviderProps } from "../../src/lib/entry-terms";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api/client.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/client.js");
	return {
		...actual,
		apiFetch: vi.fn(),
	};
});

import { apiFetch } from "../../src/lib/api/client.js";

interface TestTaxonomy {
	id: string;
	name: string;
	label: string;
	locale?: string;
	translationGroup?: string;
	labelSingular?: string;
	hierarchical: boolean;
	collections: string[];
}

interface TestTerm {
	id: string;
	name: string;
	slug: string;
	label: string;
	parentId?: string | null;
	children: TestTerm[];
	locale: string;
	translationGroup: string;
}

type TestTermMutationResponse = Omit<TestTerm, "children"> & {
	children?: TestTerm[];
};

interface TestUnresolvedAssignment {
	translationGroup: string;
	availableLocales: string[];
	translations: Array<{ id: string; slug: string; locale: string }>;
}

const tagsTaxonomy: TestTaxonomy = {
	id: "tax_tags",
	name: "tags",
	label: "Tags",
	labelSingular: "Tag",
	hierarchical: false,
	collections: ["products"],
};

const categoriesTaxonomy: TestTaxonomy = {
	id: "tax_categories",
	name: "categories",
	label: "Categories",
	labelSingular: "Category",
	hierarchical: true,
	collections: ["products"],
};

const alphaTerm = makeTerm("term_alpha", "Alpha");
const betaTerm = makeTerm("term_beta", "Beta");

function makeTerm(id: string, label: string): TestTerm {
	return {
		id,
		name: label.toLowerCase(),
		slug: label.toLowerCase(),
		label,
		parentId: null,
		children: [],
		locale: "en",
		translationGroup: id,
	};
}

function dataResponse(data: unknown) {
	return Promise.resolve(
		new Response(JSON.stringify({ data }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		}),
	);
}

function requestUrl(input: unknown): string {
	return input instanceof Request ? input.url : String(input);
}

function mockApiFetch({
	taxonomies = [tagsTaxonomy],
	terms = [alphaTerm, betaTerm],
	entryTerms = [],
	createdTerm = makeTerm("term_created", "Gamma"),
	createError,
	createErrorFor,
	createTermRequest,
	unresolved = [],
	saveEntryTerms,
	otherEntryTerms = [],
}: {
	taxonomies?: TestTaxonomy[];
	terms?: TestTerm[];
	entryTerms?: TestTerm[];
	createdTerm?: TestTermMutationResponse;
	createError?: string;
	createErrorFor?: string[];
	createTermRequest?: (label: string) => Promise<Response>;
	unresolved?: TestUnresolvedAssignment[];
	saveEntryTerms?: (init?: RequestInit) => Promise<Response>;
	/** The terms of `entry_2`, which no test saves. */
	otherEntryTerms?: TestTerm[];
} = {}) {
	let currentTerms = terms;
	let currentEntryTerms = entryTerms;
	vi.mocked(apiFetch).mockImplementation((url: unknown, init?: RequestInit) => {
		const urlString = requestUrl(url);
		const path = new URL(urlString, "http://localhost").pathname;
		const method = init?.method ?? "GET";

		if (method === "GET" && path === "/_emdash/api/taxonomies") {
			return dataResponse({ taxonomies });
		}

		if (method === "GET" && path === "/_emdash/api/taxonomies/tags/terms") {
			return dataResponse({ terms: currentTerms });
		}

		if (method === "GET" && path === "/_emdash/api/taxonomies/categories/terms") {
			return dataResponse({ terms: currentTerms });
		}

		if (
			method === "GET" &&
			(path === "/_emdash/api/content/products/entry_1/terms/tags" ||
				path === "/_emdash/api/content/products/entry_1/terms/categories")
		) {
			return dataResponse({
				terms: currentEntryTerms,
				unresolved,
				entryLocale: "fr",
				defaultLocale: "en",
				implicitDefaultLocale: false,
			});
		}

		if (method === "GET" && path === "/_emdash/api/content/products/entry_2/terms/tags") {
			return dataResponse({
				terms: otherEntryTerms,
				unresolved: [],
				entryLocale: "fr",
				defaultLocale: "en",
				implicitDefaultLocale: false,
			});
		}

		if (
			method === "POST" &&
			(path === "/_emdash/api/content/products/entry_1/terms/tags" ||
				path === "/_emdash/api/content/products/entry_1/terms/categories")
		) {
			const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
			return (saveEntryTerms?.(init) ?? dataResponse({})).then((response) => {
				// The entry keeps what a successful save sent.
				if (response.ok && Array.isArray(body?.termIds)) {
					const known = new Map([...currentTerms, ...entryTerms].map((term) => [term.id, term]));
					currentEntryTerms = body.termIds.flatMap((id: string) => known.get(id) ?? []);
				}
				return response;
			});
		}

		if (method === "POST" && path === "/_emdash/api/taxonomies/tags/terms/nyusu/translations") {
			return dataResponse({ term: { ...alphaTerm, id: "term_fr", locale: "fr" } });
		}

		if (
			method === "POST" &&
			(path === "/_emdash/api/taxonomies/tags/terms" ||
				path === "/_emdash/api/taxonomies/categories/terms")
		) {
			const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
			const requestedLabel =
				body && typeof body === "object" && "label" in body ? body.label : undefined;
			if (typeof requestedLabel === "string" && createTermRequest) {
				return createTermRequest(requestedLabel);
			}
			if (createError || createErrorFor?.includes(requestedLabel)) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							error: {
								code: "TERM_CREATE_ERROR",
								message: createError ?? `Could not create ${String(requestedLabel)}`,
							},
						}),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					),
				);
			}
			currentTerms = [...currentTerms, { ...createdTerm, children: createdTerm.children ?? [] }];
			return dataResponse({ term: createdTerm });
		}

		return dataResponse({});
	});
	return {
		/** Another editor's change to the entry's terms. */
		setEntryTerms(next: TestTerm[]) {
			currentEntryTerms = next;
		},
	};
}

/** The section with the entry's terms around it, as in the editor. */
function TaxonomySidebar({
	canManageTaxonomies = false,
	isLive = false,
	onChange,
	...entry
}: Pick<EntryTermsProviderProps, "collection" | "entryId" | "entryLocale" | "defaultLocale"> &
	Partial<Pick<EntryTermsProviderProps, "canManageTaxonomies" | "isLive">> & {
		onChange?: (taxonomy: string, termIds: string[]) => void;
	}) {
	return (
		<EntryTermsProvider
			{...entry}
			canEdit
			canManageTaxonomies={canManageTaxonomies}
			isLive={isLive}
			onChange={(taxonomy, terms) =>
				onChange?.(
					taxonomy,
					terms.map((term) => term.id),
				)
			}
		>
			<TaxonomySection />
		</EntryTermsProvider>
	);
}

function Wrapper({ children }: { children: React.ReactNode }) {
	const queryClient = React.useMemo(
		() =>
			new QueryClient({
				defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
			}),
		[],
	);

	return (
		<QueryClientProvider client={queryClient}>
			<Toasty>{children}</Toasty>
		</QueryClientProvider>
	);
}

/** Waits for `count` saves and the read that follows the last, which a confirmation comes before. */
async function savesSettled(count: number) {
	await vi.waitFor(() => {
		const methods = vi
			.mocked(apiFetch)
			.mock.calls.filter(([url]) => requestUrl(url).includes("/content/products/entry_1/terms/"))
			.map(([, init]) => init?.method ?? "GET");
		expect(methods.filter((method) => method === "POST")).toHaveLength(count);
		expect(methods.at(-1)).toBe("GET");
	});
	await new Promise(requestAnimationFrame);
}

type TestScreen = Awaited<ReturnType<typeof render>>;

async function openPicker(screen: TestScreen, label: string, canCreate = true) {
	const trigger = screen.getByRole("button", { name: `Choose ${label}` });
	await expect.element(trigger).toBeInTheDocument();
	await trigger.click();
	const input = screen.getByRole("searchbox", {
		name: canCreate ? `Search or create ${label}` : `Search ${label}`,
	});
	await expect.element(input).toHaveFocus();
	return input;
}

describe("TaxonomySidebar", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockApiFetch();
	});

	describe.each([tagsTaxonomy, categoriesTaxonomy])("$label IME input", (taxonomy) => {
		describe.each([
			{ name: "active composition", eventInit: { isComposing: true } },
			{
				name: "composition ending with keyCode 229",
				eventInit: { isComposing: false, keyCode: 229 },
			},
		])("$name", ({ eventInit }) => {
			async function composeKey(input: Element, key: string) {
				const event = new KeyboardEvent("keydown", {
					key,
					...eventInit,
					bubbles: true,
					cancelable: true,
				});
				input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
				if (!eventInit.isComposing) {
					input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
				}
				input.dispatchEvent(event);
				if (eventInit.isComposing) {
					input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
				}
				await new Promise(requestAnimationFrame);
				return event;
			}

			it("waits for Enter after composition before creating and assigning a term", async () => {
				const term = makeTerm("term_japanese", "日本語");
				const createTermRequests = () =>
					vi
						.mocked(apiFetch)
						.mock.calls.filter(
							([url, init]) =>
								requestUrl(url).endsWith(`/taxonomies/${taxonomy.name}/terms`) &&
								init?.method === "POST",
						);
				const saveEntryTerms = vi.fn(() => dataResponse({}));
				mockApiFetch({ taxonomies: [taxonomy], terms: [], createdTerm: term, saveEntryTerms });
				const screen = await render(
					<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
					{ wrapper: Wrapper },
				);
				const input = await openPicker(screen, taxonomy.label);
				await input.fill(term.label);

				const event = await composeKey(input.element(), "Enter");
				expect(createTermRequests()).toHaveLength(0);
				expect(saveEntryTerms).not.toHaveBeenCalled();
				expect(event.defaultPrevented).toBe(false);
				await expect.element(input).toHaveValue(term.label);
				await expect.element(input).toHaveFocus();

				await userEvent.keyboard("{Enter}");
				await vi.waitFor(() => {
					expect(createTermRequests()).toEqual([
						[
							expect.anything(),
							expect.objectContaining({ body: JSON.stringify({ label: term.label }) }),
						],
					]);
					expect(saveEntryTerms).toHaveBeenCalledExactlyOnceWith(
						expect.objectContaining({ body: JSON.stringify({ termIds: [term.id], expected: [] }) }),
					);
				});
				await expect.element(screen.getByLabelText(`Remove ${term.label}`)).toBeInTheDocument();
			});

			it("waits for Enter after composition before selecting an existing term", async () => {
				const term = makeTerm("term_japanese", "日本語");
				const saveEntryTerms = vi.fn(() => dataResponse({}));
				mockApiFetch({ taxonomies: [taxonomy], terms: [term], saveEntryTerms });
				const screen = await render(
					<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
					{ wrapper: Wrapper },
				);
				const input = await openPicker(screen, taxonomy.label);
				await input.fill(term.label);
				const option = screen.getByRole("checkbox", { name: term.label });
				await expect.element(option).not.toBeChecked();

				await composeKey(input.element(), "Enter");
				expect(saveEntryTerms).not.toHaveBeenCalled();
				await expect.element(option).not.toBeChecked();
				await expect.element(input).toHaveValue(term.label);

				await userEvent.keyboard("{Enter}");
				await expect.element(option).toBeChecked();
				await vi.waitFor(() =>
					expect(saveEntryTerms).toHaveBeenCalledExactlyOnceWith(
						expect.objectContaining({ body: JSON.stringify({ termIds: [term.id], expected: [] }) }),
					),
				);
			});

			it.each(["ArrowDown", "ArrowUp", "Escape"])(
				"keeps the input focused when composition uses %s",
				async (key) => {
					mockApiFetch({ taxonomies: [taxonomy] });
					const screen = await render(
						<TaxonomySidebar collection="products" canManageTaxonomies />,
						{ wrapper: Wrapper },
					);
					const input = await openPicker(screen, taxonomy.label);
					await input.fill("Alpha");

					const event = await composeKey(input.element(), key);
					expect(event.defaultPrevented).toBe(false);
					await expect.element(input).toHaveFocus();
					await expect.element(input).toHaveValue("Alpha");
					await expect.element(screen.getByRole("checkbox", { name: "Alpha" })).toBeVisible();
				},
			);

			it("keeps the assigned term when composition uses Backspace in an empty input", async () => {
				const saveEntryTerms = vi.fn(() => dataResponse({}));
				mockApiFetch({ taxonomies: [taxonomy], entryTerms: [alphaTerm], saveEntryTerms });
				const screen = await render(
					<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
					{ wrapper: Wrapper },
				);
				await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
				const input = await openPicker(screen, taxonomy.label);

				await composeKey(input.element(), "Backspace");
				expect(saveEntryTerms).not.toHaveBeenCalled();
				await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
			});
		});
	});

	it("shows flat terms in the shared searchable picker", async () => {
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});
		await openPicker(screen, "Tags");
		await expect.element(screen.getByRole("checkbox", { name: "Alpha" })).toBeInTheDocument();
		await expect.element(screen.getByRole("checkbox", { name: "Beta" })).toBeInTheDocument();
	});

	it.each([tagsTaxonomy, categoriesTaxonomy])(
		"says how to create in $label, and offers to once there's a new name",
		async (taxonomy) => {
			mockApiFetch({ taxonomies: [taxonomy] });
			const onChange = vi.fn();
			const screen = await render(
				<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
				{ wrapper: Wrapper },
			);
			const input = await openPicker(screen, taxonomy.label);
			const create = screen.getByRole("button", { name: /^Create/ });
			const hint = `Type a name above to create a new ${taxonomy.labelSingular}.`;

			await expect.element(screen.getByText(hint)).toBeVisible();
			await expect.element(input).toHaveAccessibleDescription(hint);
			await input.fill("   ");
			expect(create.query()).toBeNull();
			expect(onChange).not.toHaveBeenCalled();
			expect(vi.mocked(apiFetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(
				false,
			);

			await input.fill("Alpha");
			await expect.element(screen.getByRole("checkbox", { name: "Beta" })).not.toBeInTheDocument();
			expect(create.query()).toBeNull();
			await input.fill("Gamma");
			await expect.element(create).toHaveAccessibleName("Create “Gamma”");
			await create.click();
			await expect.element(screen.getByLabelText("Remove Gamma")).toBeVisible();
			expect(onChange).toHaveBeenCalledWith(taxonomy.name, ["term_created"]);
			await expect.element(create).not.toBeInTheDocument();
		},
	);

	it("places the picker trigger beside the visible taxonomy label", async () => {
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});
		const label = screen.getByText("Tags", { exact: true });
		const trigger = screen.getByRole("button", { name: "Choose Tags" });

		await expect.element(label).toBeVisible();
		expect(label.element().closest("label")).toBeNull();
		await expect.element(trigger).toBeInTheDocument();
		expect(trigger.element().parentElement).toBe(label.element().parentElement);
	});

	it("hard-bounds large option lists while exact selected matches remain reachable", async () => {
		const terms = Array.from({ length: 250 }, (_, index) =>
			makeTerm(`term_${index + 1}`, `Term ${index + 1}`),
		);
		mockApiFetch({ terms, entryTerms: terms });
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		const input = await openPicker(screen, "Tags");
		const options = screen.getByRole("group", { name: "Tags options" });

		await expect.element(screen.getByLabelText("Remove Term 250")).toBeInTheDocument();
		await expect.element(options).toBeInTheDocument();
		expect(options.element().querySelectorAll('[role="checkbox"]')).toHaveLength(100);
		expect(screen.getByRole("checkbox", { name: "Term 250" }).query()).toBeNull();

		await input.fill("Term");
		await vi.waitFor(() => {
			expect(options.element().querySelectorAll('[role="checkbox"]')).toHaveLength(100);
		});

		await input.fill("Term 250");
		await expect.element(screen.getByRole("checkbox", { name: "Term 250" })).toBeChecked();
	});

	it("assigns an existing flat term by label", async () => {
		const onChange = vi.fn();
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("Alpha");
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("tags", ["term_alpha"]);
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
	});

	it("explains once per burst that a live entry's term changes are already on the site", async () => {
		mockApiFetch();
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies isLive />,
			{ wrapper: Wrapper },
		);
		await (await openPicker(screen, "Tags")).fill("Alpha");
		await userEvent.keyboard("{Enter}");
		const explanation = screen.getByText(
			"Saved immediately; term changes do not wait for Publish changes.",
		);
		await expect.element(explanation).toBeInTheDocument();

		await screen.getByRole("searchbox").fill("Beta");
		await userEvent.keyboard("{Enter}");
		await savesSettled(2);
		expect(explanation.elements()).toHaveLength(1);
	});

	it("saves a draft's terms without a confirmation", async () => {
		mockApiFetch();
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		await (await openPicker(screen, "Tags")).fill("Alpha");
		await userEvent.keyboard("{Enter}");
		await savesSettled(1);
		expect(screen.getByText("Tags updated").query()).toBeNull();
	});

	it("assigns comma-separated existing terms together", async () => {
		const onChange = vi.fn();
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("Alpha, Beta");
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("tags", ["term_alpha", "term_beta"]);
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
		await expect.element(screen.getByLabelText("Remove Beta")).toBeInTheDocument();
	});

	it("preserves pasted line breaks and creates separate tags", async () => {
		mockApiFetch({ terms: [] });
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});
		const input = await openPicker(screen, "Tags");
		const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", {
			value: { getData: () => "First line\rSecond line\nThird line" },
		});

		input.element().dispatchEvent(paste);
		await expect.element(input).toHaveValue("First line, Second line, Third line");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			const bodies = vi
				.mocked(apiFetch)
				.mock.calls.filter(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				)
				.map(([, init]) => (typeof init?.body === "string" ? JSON.parse(init.body) : null));
			expect(bodies).toEqual([
				{ label: "First line" },
				{ label: "Second line" },
				{ label: "Third line" },
			]);
		});
	});

	it("creates pasted tags sequentially", async () => {
		const releases: Array<() => void> = [];
		let activeRequests = 0;
		let maxActiveRequests = 0;
		const createTermRequest = vi.fn(async (label: string) => {
			activeRequests += 1;
			maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
			await new Promise<void>((resolve) => releases.push(resolve));
			activeRequests -= 1;
			return dataResponse({ term: makeTerm(`term_${label.toLowerCase()}`, label) });
		});
		mockApiFetch({ terms: [], createTermRequest });
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		await (await openPicker(screen, "Tags")).fill("First, Second, Third");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(createTermRequest).toHaveBeenCalledTimes(1));
		releases.shift()?.();
		await vi.waitFor(() => expect(createTermRequest).toHaveBeenCalledTimes(2));
		releases.shift()?.();
		await vi.waitFor(() => expect(createTermRequest).toHaveBeenCalledTimes(3));
		releases.shift()?.();
		await vi.waitFor(() => expect(activeRequests).toBe(0));
		expect(maxActiveRequests).toBe(1);
	});

	it("preserves configured taxonomy label casing in picker copy", async () => {
		mockApiFetch({
			taxonomies: [{ ...tagsTaxonomy, label: "SEO Tags", labelSingular: "SEO Tag" }],
			terms: [],
		});
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		const input = await openPicker(screen, "SEO Tags");
		await expect.element(input).toHaveAttribute("placeholder", "Search or create SEO Tags…");
		await expect.element(screen.getByText("No SEO Tags found.")).toBeInTheDocument();
		await expect
			.element(screen.getByText("Type a name above to create a new SEO Tag."))
			.toBeInTheDocument();
	});

	it("creates new terms and assigns exact matches in one update", async () => {
		const onChange = vi.fn();
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("Alpha, Gamma");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			expect(onChange).toHaveBeenCalledWith("tags", ["term_alpha", "term_created"]);
		});
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
	});

	it("maps a folded exact label to the existing term instead of creating a duplicate", async () => {
		const onChange = vi.fn();
		mockApiFetch({ terms: [makeTerm("term_mexico", "México")] });
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("Mexico");
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("tags", ["term_mexico"]);
		expect(
			vi
				.mocked(apiFetch)
				.mock.calls.some(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				),
		).toBe(false);
	});

	it("deduplicates folded labels within one tag batch", async () => {
		mockApiFetch({ terms: [] });
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		await (await openPicker(screen, "Tags")).fill("México, Mexico");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			const createCalls = vi
				.mocked(apiFetch)
				.mock.calls.filter(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				);
			expect(createCalls).toHaveLength(1);
			const body = createCalls[0]?.[1]?.body;
			expect(typeof body === "string" ? JSON.parse(body) : null).toEqual({ label: "México" });
		});
	});

	it("marks assigned flat terms as selected in the shared picker", async () => {
		mockApiFetch({ entryTerms: [alphaTerm] });
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
		await openPicker(screen, "Tags");
		await expect.element(screen.getByRole("checkbox", { name: "Alpha" })).toBeChecked();
		await expect.element(screen.getByRole("checkbox", { name: "Beta" })).not.toBeChecked();
	});

	it("removes the last selected flat term with Backspace", async () => {
		const onChange = vi.fn();
		mockApiFetch({ entryTerms: [alphaTerm] });

		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				canManageTaxonomies
				onChange={onChange}
			/>,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
		await openPicker(screen, "Tags");
		await userEvent.keyboard("{Backspace}");

		expect(onChange).toHaveBeenCalledWith("tags", []);
	});

	it("serializes rapid flat-term saves", async () => {
		let resolveFirstSave: (response: Response) => void = () => undefined;
		const firstSave = new Promise<Response>((resolve) => {
			resolveFirstSave = resolve;
		});
		const saveEntryTerms = vi.fn((init?: RequestInit) => dataResponse({ init }));
		saveEntryTerms.mockImplementationOnce(() => firstSave);
		mockApiFetch({ entryTerms: [alphaTerm], saveEntryTerms });

		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
		const input = await openPicker(screen, "Tags");
		await userEvent.keyboard("{Backspace}");
		await input.fill("Beta");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(saveEntryTerms).toHaveBeenCalledTimes(1));
		resolveFirstSave(new Response(null, { status: 200 }));
		await vi.waitFor(() => expect(saveEntryTerms).toHaveBeenCalledTimes(2));

		const requestBodies = saveEntryTerms.mock.calls.map(([init]) =>
			typeof init?.body === "string" ? JSON.parse(init.body) : null,
		);
		expect(requestBodies).toEqual([
			{ termIds: [], expected: ["term_alpha"] },
			{ termIds: ["term_beta"], expected: [] },
		]);
	});

	it("sends a change queued on one entry with that entry's terms after switching to another", async () => {
		let resolveFirstSave: (response: Response) => void = () => undefined;
		const firstSave = new Promise<Response>((resolve) => {
			resolveFirstSave = resolve;
		});
		const gamma = makeTerm("term_gamma", "Gamma");
		const saveEntryTerms = vi.fn((init?: RequestInit) => dataResponse({ init }));
		saveEntryTerms.mockImplementationOnce(() => firstSave);
		mockApiFetch({
			terms: [alphaTerm, betaTerm, gamma],
			entryTerms: [alphaTerm],
			otherEntryTerms: [gamma],
			saveEntryTerms,
		});

		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();
		const input = await openPicker(screen, "Tags");
		await userEvent.keyboard("{Backspace}");
		await input.fill("Beta");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(saveEntryTerms).toHaveBeenCalledTimes(1));

		await screen.rerender(
			<TaxonomySidebar collection="products" entryId="entry_2" canManageTaxonomies />,
		);
		await expect.element(screen.getByLabelText("Remove Gamma")).toBeInTheDocument();
		resolveFirstSave(new Response(null, { status: 200 }));

		await vi.waitFor(() => expect(saveEntryTerms).toHaveBeenCalledTimes(2));
		const requestBodies = saveEntryTerms.mock.calls.map(([init]) =>
			typeof init?.body === "string" ? JSON.parse(init.body) : null,
		);
		expect(requestBodies[1]).toEqual({ termIds: ["term_beta"], expected: [] });
	});

	it("keeps another editor's term when that editor's change arrives first", async () => {
		const gamma = makeTerm("term_gamma", "Gamma");
		const bodies: unknown[] = [];
		const server = mockApiFetch({
			terms: [alphaTerm, betaTerm, gamma],
			entryTerms: [alphaTerm],
			saveEntryTerms: (init) => {
				bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
				if (bodies.length > 1) return dataResponse({});
				server.setEntryTerms([alphaTerm, gamma]);
				return Promise.resolve(
					new Response(
						JSON.stringify({ error: { code: "LIST_CONFLICT", message: "The terms changed" } }),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					),
				);
			},
		});
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		await expect.element(screen.getByLabelText("Remove Alpha")).toBeInTheDocument();

		await (await openPicker(screen, "Tags")).fill("Beta");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(bodies).toHaveLength(2));
		expect(bodies).toEqual([
			{ termIds: ["term_alpha", "term_beta"], expected: ["term_alpha"] },
			{
				termIds: ["term_alpha", "term_gamma", "term_beta"],
				expected: ["term_alpha", "term_gamma"],
			},
		]);
		await expect.element(screen.getByLabelText("Remove Gamma")).toBeInTheDocument();
		await expect.element(screen.getByLabelText("Remove Beta")).toBeInTheDocument();
		expect(screen.getByText("The terms changed").query()).toBeNull();
	});

	it("creates a flat term from the tag input", async () => {
		const onChange = vi.fn();
		mockApiFetch({ terms: [] });

		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{
				wrapper: Wrapper,
			},
		);

		const input = await openPicker(screen, "Tags");
		await input.fill("Gamma");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			const call = vi.mocked(apiFetch).mock.calls.find(([, init]) => init?.method === "POST");
			expect(requestUrl(call?.[0])).toBe("/_emdash/api/taxonomies/tags/terms");
			expect(call?.[1]).toEqual(
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ label: "Gamma" }),
				}),
			);
		});
		expect(onChange).toHaveBeenCalledWith("tags", ["term_created"]);
	});

	it("lets the server derive the slug for an inline Unicode term", async () => {
		mockApiFetch({ terms: [] });
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		await (await openPicker(screen, "Tags")).fill("音楽");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			const call = vi.mocked(apiFetch).mock.calls.find(([, init]) => init?.method === "POST");
			expect(call).toBeDefined();
			const body = typeof call?.[1]?.body === "string" ? JSON.parse(call[1].body) : undefined;
			expect(body).toEqual({ label: "音楽" });
		});
	});

	it("shows flat-term creation errors below the tag input", async () => {
		mockApiFetch({ terms: [], createError: "Term could not be created" });
		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		await (await openPicker(screen, "Tags")).fill("Gamma");
		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByText("Term could not be created")).toBeInTheDocument();
	});

	it("selects successful terms and reports failed labels from a partial batch", async () => {
		const onChange = vi.fn();
		mockApiFetch({ terms: [], createErrorFor: ["Second", "Third"] });
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("First, Second, Third");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			expect(onChange).toHaveBeenCalledWith("tags", ["term_created"]);
		});
		await expect.element(screen.getByText("Failed to create Second and Third")).toBeInTheDocument();
		expect(
			vi
				.mocked(apiFetch)
				.mock.calls.filter(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				),
		).toHaveLength(3);
	});

	it("keeps an existing match when the new label in its batch fails", async () => {
		const onChange = vi.fn();
		mockApiFetch({ terms: [alphaTerm], createErrorFor: ["Second"] });
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Tags")).fill("Alpha, Second");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			expect(onChange).toHaveBeenCalledWith("tags", ["term_alpha"]);
		});
		await expect.element(screen.getByText("Failed to create Second")).toBeInTheDocument();
		expect(
			vi
				.mocked(apiFetch)
				.mock.calls.filter(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				),
		).toHaveLength(1);
	});

	it("renders hierarchical taxonomies as a searchable category picker", async () => {
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms: [alphaTerm] });

		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});
		expect(
			screen.getByRole("searchbox", { name: "Search or create Categories" }).query(),
		).toBeNull();
		expect(screen.getByRole("checkbox", { name: "Alpha" }).query()).toBeNull();

		await openPicker(screen, "Categories");
		await expect.element(screen.getByRole("checkbox", { name: "Alpha" })).toBeInTheDocument();
	});

	it("moves focus to the announced checkbox with arrow navigation", async () => {
		const onChange = vi.fn();
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms: [alphaTerm, betaTerm] });
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);
		await openPicker(screen, "Categories");
		const alpha = screen.getByRole("checkbox", { name: "Alpha" });

		await userEvent.keyboard("{ArrowDown}");
		await expect.element(alpha).toHaveFocus();
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("categories", ["term_alpha"]);
	});

	it("finds and assigns nested categories with the keyboard", async () => {
		const onChange = vi.fn();
		const child = { ...makeTerm("term_child", "Child"), parentId: alphaTerm.id };
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: [{ ...alphaTerm, children: [child] }],
		});
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies onChange={onChange} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Categories")).fill("Child");
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("categories", ["term_child"]);
		await expect.element(screen.getByLabelText("Remove Child")).toBeInTheDocument();
	});

	it("keeps the focus among the chips while terms are removed with the keyboard", async () => {
		const [alpha, beta, gamma] = ["Alpha", "Beta", "Gamma"].map((label) => ({
			...alphaTerm,
			id: `term_${label}`,
			slug: label.toLowerCase(),
			label,
		}));
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: [alpha!, beta!, gamma!],
			entryTerms: [alpha!, beta!, gamma!],
		});
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />,
			{ wrapper: Wrapper },
		);
		const remove = (label: string) => screen.getByRole("button", { name: `Remove ${label}` });
		await expect.element(remove("Beta")).toBeInTheDocument();
		remove("Beta").element().focus();

		await userEvent.keyboard("{Enter>4/}");
		await expect.element(remove("Beta")).not.toBeInTheDocument();
		await expect.element(remove("Gamma")).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect.element(remove("Alpha")).toHaveFocus();
		await userEvent.keyboard("{Enter>4/}");
		await expect.element(screen.getByRole("button", { name: "Edit Categories" })).toHaveFocus();
		await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
	});

	it("removes a selected category from its chip", async () => {
		const onChange = vi.fn();
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: [alphaTerm],
			entryTerms: [alphaTerm],
		});
		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				canManageTaxonomies
				onChange={onChange}
			/>,
			{ wrapper: Wrapper },
		);

		await screen.getByLabelText("Remove Alpha").click();

		expect(onChange).toHaveBeenCalledWith("categories", []);
		await expect
			.element(screen.getByRole("button", { name: "Choose Categories" }))
			.toBeInTheDocument();
	});

	it("opens the picker from the selected category field and supports keyboard selection", async () => {
		const onChange = vi.fn();
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: [alphaTerm, betaTerm],
			entryTerms: [alphaTerm],
		});
		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				canManageTaxonomies
				onChange={onChange}
			/>,
			{ wrapper: Wrapper },
		);

		const fieldTrigger = screen.getByRole("button", { name: "Edit Categories" });
		await screen.getByText("Alpha", { exact: true }).click();
		const input = screen.getByRole("searchbox", { name: "Search or create Categories" });
		await expect.element(input).toHaveFocus();

		await input.fill("Beta");
		await userEvent.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledWith("categories", ["term_alpha", "term_beta"]);

		await userEvent.keyboard("{Escape}");
		await expect.element(fieldTrigger).toHaveFocus();
		expect(
			screen.getByRole("searchbox", { name: "Search or create Categories" }).query(),
		).toBeNull();
	});

	it("puts terms that start with the text first, and names a match's parent", async () => {
		const onChange = vi.fn();
		const opera = { ...makeTerm("term_opera", "Opera"), parentId: "term_music" };
		const terms = [
			makeTerm("term_web", "Web Development"),
			{ ...makeTerm("term_music", "Music"), children: [opera] },
			makeTerm("term_opinion", "Opinion"),
		];
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms });
		const screen = await render(<TaxonomySidebar collection="products" onChange={onChange} />, {
			wrapper: Wrapper,
		});
		await openPicker(screen, "Categories", false);
		const rows = () =>
			Array.from(document.querySelectorAll("[role=checkbox]"), (row) => row.textContent);
		expect(rows()).toEqual(["Web Development", "Music", "Opera", "Opinion"]);

		await userEvent.keyboard("op");
		await expect.poll(rows).toEqual(["Opera · Music", "Opinion", "Web Development"]);
		await expect
			.element(screen.getByRole("checkbox", { name: "Opera Music", exact: true }))
			.toBeVisible();
		await userEvent.keyboard("{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("categories", ["term_opera"]);
	});

	it("picks what's highlighted, wherever the pointer rests", async () => {
		const onChange = vi.fn();
		const terms = ["Alps", "Beta", "Etna", "Zeta"].map((label) => makeTerm(`term_${label}`, label));
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms });
		const screen = await render(
			<TaxonomySidebar collection="products" entryId="entry_1" onChange={onChange} />,
			{ wrapper: Wrapper },
		);
		await screen.getByRole("button", { name: "Choose Categories" }).click();
		const search = screen.getByRole("searchbox");
		await expect.element(search).toHaveFocus();
		const row = (name: string) => screen.getByRole("checkbox", { name });

		// Zeta takes the place of Beta, under the pointer, while the first match is Beta.
		await row("Beta").hover();
		await userEvent.keyboard("ta");
		await expect.element(row("Alps")).not.toBeInTheDocument();
		await new Promise((resolve) => setTimeout(resolve, 100));
		await expect.element(row("Beta")).toHaveAttribute("data-highlighted");
		await expect.element(row("Zeta")).not.toHaveAttribute("data-highlighted");
		await userEvent.keyboard("{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("categories", ["term_Beta"]);

		await userEvent.keyboard("{ArrowDown}");
		await expect.element(row("Beta")).toHaveFocus();
		await row("Zeta").hover();
		await userEvent.keyboard("{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("categories", ["term_Beta", "term_Zeta"]);
	});

	it("keeps selected chips inside the control and scrolls after three rows", async () => {
		const selectedTerms = Array.from({ length: 8 }, (_, index) =>
			makeTerm(`term_${index}`, `Long category ${index + 1}`),
		);
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: selectedTerms,
			entryTerms: selectedTerms,
		});
		const screen = await render(
			<div style={{ width: "320px" }}>
				<TaxonomySidebar collection="products" entryId="entry_1" canManageTaxonomies />
			</div>,
			{ wrapper: Wrapper },
		);

		const selectedList = screen.getByRole("list", { name: "Selected Categories" });
		await expect.element(selectedList).toBeInTheDocument();
		const listElement = selectedList.element();
		const listRect = listElement.getBoundingClientRect();
		const chips = [...listElement.querySelectorAll<HTMLElement>('[role="listitem"]')];
		const firstChip = chips[0];
		if (!firstChip) {
			throw new Error("Expected visible selected-term chips");
		}
		const firstChipRect = firstChip.getBoundingClientRect();

		expect(listElement.clientHeight).toBeLessThanOrEqual(86);
		expect(listElement.scrollHeight).toBeGreaterThan(listElement.clientHeight);
		expect(firstChipRect.left).toBeGreaterThan(listRect.left);
		expect(firstChipRect.top).toBeGreaterThan(listRect.top);
		expect(listElement.scrollWidth).toBe(listElement.clientWidth);
	});

	it("closes the category picker with Escape and restores focus to its trigger", async () => {
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms: [alphaTerm] });

		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});
		const trigger = screen.getByRole("button", { name: "Choose Categories" });
		const input = await openPicker(screen, "Categories");

		await input.fill("Alpha");
		await expect.element(screen.getByRole("checkbox", { name: "Alpha" })).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");

		expect(screen.getByRole("checkbox", { name: "Alpha" }).query()).toBeNull();
		await expect.element(trigger).toHaveFocus();
		expect(
			screen.getByRole("searchbox", { name: "Search or create Categories" }).query(),
		).toBeNull();
	});

	it("keeps rendering after creating a hierarchical term", async () => {
		mockApiFetch({
			taxonomies: [categoriesTaxonomy],
			terms: [alphaTerm],
			createdTerm: {
				id: "term_created",
				name: "gamma",
				slug: "gamma",
				label: "Gamma",
				parentId: null,
				locale: "en",
				translationGroup: "term_created",
			},
		});

		const screen = await render(<TaxonomySidebar collection="products" canManageTaxonomies />, {
			wrapper: Wrapper,
		});

		await (await openPicker(screen, "Categories")).fill("Gamma");
		await userEvent.keyboard("{Enter}");

		await expect.element(screen.getByLabelText("Remove Gamma")).toBeInTheDocument();
	});

	it("renders only the entry-locale definition for a translated taxonomy", async () => {
		mockApiFetch({
			taxonomies: [
				{ ...tagsTaxonomy, id: "tags-en", label: "Tags", locale: "en", translationGroup: "tags" },
				{
					...tagsTaxonomy,
					id: "tags-de",
					label: "Schlagwörter",
					locale: "de",
					translationGroup: "tags",
				},
				{
					...tagsTaxonomy,
					id: "tags-fr",
					label: "Étiquettes",
					locale: "fr",
					translationGroup: "tags",
				},
			],
		});

		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryLocale="de"
				defaultLocale="en"
				canManageTaxonomies
			/>,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByText("Schlagwörter", { exact: true }).first()).toBeVisible();
		expect(screen.getByText("Tags").query()).toBeNull();
		expect(screen.getByText("Étiquettes").query()).toBeNull();
		await openPicker(screen, "Schlagwörter");
	});

	it("selects Arabic matches when the interface direction is RTL", async () => {
		const previousDirection = document.documentElement.dir;
		document.documentElement.dir = "rtl";
		const onChange = vi.fn();
		mockApiFetch({
			terms: [
				makeTerm("term_network", "أمن الشبكات"),
				makeTerm("term_information", "أمن المعلومات"),
				makeTerm("term_cloud", "الأمن السحابي"),
			],
		});

		try {
			const screen = await render(<TaxonomySidebar collection="products" onChange={onChange} />, {
				wrapper: Wrapper,
			});
			await (await openPicker(screen, "Tags", false)).fill("أمن المعلومات");
			await userEvent.keyboard("{Enter}");

			expect(onChange).toHaveBeenCalledWith("tags", ["term_information"]);
		} finally {
			document.documentElement.dir = previousDirection;
		}
	});

	it("shows the actual locale when a selected term uses the default fallback", async () => {
		mockApiFetch({ entryTerms: [alphaTerm] });

		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				entryLocale="fr"
				canManageTaxonomies
			/>,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByText("EN fallback")).toBeInTheDocument();
	});

	it("labels fallback terms in the shared picker", async () => {
		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				entryLocale="fr"
				canManageTaxonomies
			/>,
			{ wrapper: Wrapper },
		);

		await openPicker(screen, "Tags");
		await expect
			.element(screen.getByRole("checkbox", { name: /Alpha.*EN fallback/ }))
			.toBeInTheDocument();
	});

	it("keeps unresolved groups visible and preserves them when another term is assigned", async () => {
		mockApiFetch({
			unresolved: [
				{
					translationGroup: "group_ja",
					availableLocales: ["ja"],
					translations: [{ id: "term_ja", slug: "nyusu", locale: "ja" }],
				},
			],
		});

		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				entryLocale="fr"
				canManageTaxonomies
			/>,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByText("Unresolved assignment")).toBeInTheDocument();
		await expect.element(screen.getByText("Available in JA")).toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: "Create FR translation" }))
			.toBeInTheDocument();

		await (await openPicker(screen, "Tags")).fill("Beta");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => {
			const save = vi
				.mocked(apiFetch)
				.mock.calls.find(
					([url, init]) =>
						requestUrl(url).includes("/content/products/entry_1/terms/tags") &&
						init?.method === "POST",
				);
			expect(save).toBeDefined();
			if (!save) throw new Error("Expected an entry-terms save request");
			expect(requestUrl(save[0])).not.toContain("locale=");
			const body = save?.[1]?.body;
			expect(typeof body).toBe("string");
			if (typeof body !== "string") throw new Error("Expected a JSON request body");
			expect(JSON.parse(body)).toEqual({
				termIds: expect.arrayContaining(["term_beta", "term_ja"]),
				expected: ["term_ja"],
			});
		});
	});

	it("requests exact/default resolution for the entry-locale picker", async () => {
		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				entryLocale="fr"
				canManageTaxonomies
			/>,
			{ wrapper: Wrapper },
		);
		await expect.element(screen.getByRole("button", { name: "Choose Tags" })).toBeInTheDocument();

		const termListCall = vi
			.mocked(apiFetch)
			.mock.calls.find(([url]) => requestUrl(url).includes("/taxonomies/tags/terms"));
		expect(termListCall).toBeDefined();
		if (!termListCall) throw new Error("Expected a taxonomy term-list request");
		expect(requestUrl(termListCall[0])).toContain("resolveFallback=true");

		const entryTermsCall = vi
			.mocked(apiFetch)
			.mock.calls.find(([url]) => requestUrl(url).includes("/content/products/entry_1/terms/tags"));
		expect(entryTermsCall).toBeDefined();
		if (!entryTermsCall) throw new Error("Expected an entry-terms request");
		expect(requestUrl(entryTermsCall[0])).not.toContain("locale=");
	});

	it("hides flat-term and translation creation without taxonomy management permission", async () => {
		mockApiFetch({
			unresolved: [
				{
					translationGroup: "group_ja",
					availableLocales: ["ja"],
					translations: [{ id: "term_ja", slug: "nyusu", locale: "ja" }],
				},
			],
		});
		const screen = await render(
			<TaxonomySidebar
				collection="products"
				entryId="entry_1"
				entryLocale="fr"
				canManageTaxonomies={false}
			/>,
			{ wrapper: Wrapper },
		);

		await expect.element(screen.getByText("Unresolved assignment")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Create FR translation" }).query()).toBeNull();
		await (await openPicker(screen, "Tags", false)).fill("Gamma");
		await expect.element(screen.getByText("No tags found.")).toBeInTheDocument();
		await userEvent.keyboard("{Enter}");
		expect(
			vi
				.mocked(apiFetch)
				.mock.calls.some(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/tags/terms") && init?.method === "POST",
				),
		).toBe(false);
	});

	it("hides hierarchical term creation without taxonomy management permission", async () => {
		mockApiFetch({ taxonomies: [categoriesTaxonomy], terms: [alphaTerm] });
		const screen = await render(
			<TaxonomySidebar collection="products" canManageTaxonomies={false} />,
			{ wrapper: Wrapper },
		);

		await (await openPicker(screen, "Categories", false)).fill("Gamma");
		await expect.element(screen.getByText("No categories found.")).toBeInTheDocument();
		await userEvent.keyboard("{Enter}");
		expect(
			vi
				.mocked(apiFetch)
				.mock.calls.some(
					([url, init]) =>
						requestUrl(url).endsWith("/taxonomies/categories/terms") && init?.method === "POST",
				),
		).toBe(false);
	});
});
