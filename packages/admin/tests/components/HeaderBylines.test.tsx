import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { BylineCreditsEditor } from "../../src/components/BylineCreditsEditor.js";
import type { BylineFormValues } from "../../src/components/BylineFormDialog.js";
import { HeaderBylines } from "../../src/components/editor-layout/HeaderBylines.js";
import { fetchBylines, type BylineCreditInput, type BylineSummary } from "../../src/lib/api";
import { BylineDirectoryContext, useBylineDirectory } from "../../src/lib/byline-directory.js";
import { whenOutsideValuesUnfocused } from "../../src/lib/co-editing/outside-values.js";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchBylines: vi.fn(),
		fetchUsers: vi.fn(async () => ({ items: [] })),
	};
});

vi.mock("../../src/lib/api/byline-fields.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/byline-fields.js");
	return { ...actual, listBylineFields: vi.fn(async () => ({ items: [] })) };
});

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
		createdAt: "2026-08-26T12:00:00Z",
		updatedAt: "2026-08-26T12:00:00Z",
		locale: "en",
		translationGroup: null,
	};
}

const MINA = makeByline("mina", "Mina Patel");
const OMAR = makeByline("omar", "Omar Haddad");
/** Past the first page, so only a search finds them. */
const ZOE = makeByline("zoe", "Zoë Lindqvist");
const ADA = makeByline("ada", "Ada Obi");
const PAGE = [MINA, OMAR];

/** Credits someone from another tab. */
let creditElsewhere = (_credit: BylineCreditInput) => {};

const onCredits = vi.fn<(credits: BylineCreditInput[]) => void>();

function Editor({
	entry = "post_1",
	initial = [],
	inferred = null,
	canEdit = true,
	panel = false,
	page = PAGE,
	named,
	onQuickCreate,
	onSubmit,
}: {
	entry?: string;
	initial?: BylineCreditInput[];
	inferred?: BylineSummary | null;
	canEdit?: boolean;
	panel?: boolean;
	page?: BylineSummary[];
	/** The people the saved entry names. */
	named?: BylineSummary[];
	onQuickCreate?: (values: BylineFormValues) => Promise<BylineSummary>;
	onSubmit?: () => void;
}) {
	const [credits, setCredits] = React.useState(initial);
	const directory = useBylineDirectory(page, named);
	const change = React.useCallback((next: BylineCreditInput[]) => {
		onCredits(next);
		setCredits(next);
	}, []);
	React.useLayoutEffect(() => {
		creditElsewhere = (credit) => setCredits((current) => [...current, credit]);
	}, []);
	return (
		<Toasty>
			<BylineDirectoryContext.Provider value={directory}>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						onSubmit?.();
					}}
				>
					<HeaderBylines
						key={entry}
						credits={credits}
						inferred={inferred}
						directory={directory}
						options={page}
						entryLocale="en"
						canEdit={canEdit}
						onChange={change}
						onQuickCreate={onQuickCreate}
						onOpenSettings={() => {}}
					/>
					<input aria-label="Title" />
				</form>
				{panel && (
					<section aria-label="Panel">
						<BylineCreditsEditor credits={credits} bylines={PAGE} onChange={change} />
					</section>
				)}
			</BylineDirectoryContext.Provider>
		</Toasty>
	);
}

type Screen = Awaited<ReturnType<typeof render>>;

const header = (screen: Screen) => screen.getByRole("toolbar", { name: "Bylines" });
const addButton = (screen: Screen) => header(screen).getByRole("combobox", { name: "Add byline" });
const names = () =>
	Array.from(document.querySelectorAll("[data-token-label]"), (chip) => chip.textContent);

async function search(screen: Screen, query: string) {
	await addButton(screen).click();
	const input = screen.getByRole("dialog", { name: "Bylines" }).getByRole("combobox");
	await expect.element(input).toHaveFocus();
	await userEvent.keyboard(query);
}

describe("HeaderBylines", () => {
	beforeEach(() => {
		onCredits.mockClear();
		vi.mocked(fetchBylines).mockImplementation(async ({ search: query } = {}) => ({
			items: [MINA, OMAR, ZOE].filter((byline) => byline.slug.includes(query ?? "")),
		}));
	});

	it("credits someone a search finds, after the people already credited and with their roles kept", async () => {
		const screen = await render(<Editor initial={[{ bylineId: "omar", roleLabel: "Editor" }]} />);
		await search(screen, "zoe");
		await screen.getByRole("option", { name: "Zoë Lindqvist" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([
			{ bylineId: "omar", roleLabel: "Editor" },
			{ bylineId: "zoe", roleLabel: null },
		]);
		await userEvent.keyboard("{Escape}");
		await expect.poll(names).toEqual(["Omar Haddad", "Zoë Lindqvist"]);
	});

	it("gives the settings panel the name of someone found here, and the other way round", async () => {
		const screen = await render(<Editor panel />);
		await search(screen, "zoe");
		await screen.getByRole("option", { name: "Zoë Lindqvist" }).click();
		await userEvent.keyboard("{Escape}");
		const panel = screen.getByRole("region", { name: "Panel" });
		await expect
			.element(panel.getByRole("button", { name: "Reorder Zoë Lindqvist" }))
			.toBeInTheDocument();

		await header(screen).getByRole("button", { name: "Remove Zoë Lindqvist" }).click();
		await screen.rerender(<Editor key="panel-first" panel />);
		await panel.getByRole("button", { name: "Choose bylines" }).click();
		await screen.getByRole("textbox", { name: "Search bylines" }).fill("zoe");
		await screen.getByRole("button", { name: "Add Zoë Lindqvist" }).click();
		await expect.poll(names).toEqual(["Zoë Lindqvist"]);
	});

	it("keeps someone's role when they're unticked and ticked again, and when Undo brings them back", async () => {
		const editor = { bylineId: "omar", roleLabel: "Editor" };
		const writer = { bylineId: "mina", roleLabel: "Words" };
		const screen = await render(<Editor initial={[editor, writer]} />);
		await addButton(screen).click();
		await screen.getByRole("option", { name: "Omar Haddad" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([writer]);
		await screen.getByRole("option", { name: "Omar Haddad" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([writer, editor]);
		await userEvent.keyboard("{Escape}");
		await header(screen).getByRole("button", { name: "Remove Mina Patel" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([editor]);
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(() => onCredits.mock.lastCall).toEqual([[writer, editor]]);
	});

	it("still names someone Undo brings back after a save, whom the first page of bylines leaves out", async () => {
		const initial = [{ bylineId: "zoe", roleLabel: null }];
		const screen = await render(<Editor initial={initial} named={[ZOE]} />);
		await header(screen).getByRole("button", { name: "Remove Zoë Lindqvist" }).click();
		await expect.poll(names).toEqual([]);
		await screen.rerender(<Editor initial={initial} named={[]} />);
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(names).toEqual(["Zoë Lindqvist"]);
	});

	it("tells people with the same name apart before anyone searches", async () => {
		const twins = [makeByline("jo-one", "Jo Park"), makeByline("jo-two", "Jo Park"), MINA];
		const screen = await render(<Editor page={twins} />);
		await addButton(screen).click();
		await expect.element(screen.getByRole("option").first()).toHaveTextContent("jo-one");
		await expect.element(screen.getByRole("option").nth(1)).toHaveTextContent("jo-two");
		await expect.element(screen.getByRole("option").nth(2)).toHaveTextContent("Mina Patel");
		await expect.element(screen.getByRole("option").nth(2)).not.toHaveTextContent("mina");
	});

	it("lists people by name", async () => {
		const people = ["Zed Abel", "Émile Roy", "omar haddad", "Mina Patel"].map((name) =>
			makeByline(name, name),
		);
		const screen = await render(<Editor page={people} />);
		await addButton(screen).click();
		const rows = () =>
			Array.from(document.querySelectorAll("[role=option] bdi"), (name) => name.textContent);
		await expect.poll(rows).toEqual(["Émile Roy", "Mina Patel", "omar haddad", "Zed Abel"]);
	});

	describe("with Enter pressed before the search answers", () => {
		beforeEach(() => {
			vi.mocked(fetchBylines).mockImplementation(async ({ search: query = "" } = {}) => ({
				items:
					ZOE.displayName.startsWith("Zo") && query.toLowerCase().startsWith("zo") ? [ZOE] : [],
			}));
		});

		it("credits the person with that name", async () => {
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "zoe lindqvist{Enter}");
			await expect.poll(names).toEqual(["Zoë Lindqvist"]);
		});

		it("credits everyone typed one after another, in order", async () => {
			vi.mocked(fetchBylines).mockImplementation(async ({ search: query = "" } = {}) => {
				// Only the first search takes a while.
				if (query.startsWith("zoe")) await new Promise((resolve) => setTimeout(resolve, 60));
				return { items: [ZOE, ADA].filter(({ slug }) => query.startsWith(slug)) };
			});
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "zoe lindqvist{Enter}ada obi{Enter}");
			await expect
				.poll(() => onCredits.mock.lastCall?.[0].map(({ bylineId }) => bylineId))
				.toEqual(["zoe", "ada"]);
			await expect.poll(names).toEqual(["Zoë Lindqvist", "Ada Obi"]);
			await userEvent.keyboard("{Control>}z{/Control}");
			await expect.poll(names).toEqual(["Zoë Lindqvist"]);
		});

		it("doesn't open the form while the next name is being typed", async () => {
			const answer = Promise.withResolvers<{ items: BylineSummary[] }>();
			vi.mocked(fetchBylines).mockImplementation(() => answer.promise);
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "Rebekah{Enter}Om");
			answer.resolve({ items: [] });
			await expect
				.element(screen.getByRole("alert"))
				.toHaveTextContent("Couldn’t add “Rebekah”Search for it again to choose what to add.");
			await userEvent.keyboard("ar");
			await expect
				.element(screen.getByRole("dialog", { name: "Bylines" }).getByRole("combobox"))
				.toHaveValue("Omar");
			expect(screen.getByRole("dialog", { name: "New byline" }).query()).toBeNull();
		});

		it("doesn't open the form for a name taken back with Undo", async () => {
			const answer = Promise.withResolvers<{ items: BylineSummary[] }>();
			vi.mocked(fetchBylines).mockImplementation(() => answer.promise);
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "Rebekah{Enter}");
			await expect.poll(names).toEqual(["Rebekah"]);
			await userEvent.keyboard("{Control>}z{/Control}");
			await expect.poll(names).toEqual([]);
			answer.resolve({ items: [] });
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(screen.getByRole("dialog", { name: "New byline" }).query()).toBeNull();
			await expect
				.element(screen.getByRole("dialog", { name: "Bylines" }).getByRole("combobox"))
				.toHaveFocus();
		});

		it("stops saying a name couldn't be added once it is", async () => {
			const answer = Promise.withResolvers<{ items: BylineSummary[] }>();
			vi.mocked(fetchBylines).mockImplementation(() => answer.promise);
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "zoe lindqvist{Enter}Om");
			answer.reject(new Error("Offline"));
			const alert = screen.getByText("Couldn’t add “zoe lindqvist”");
			await expect.element(alert).toBeVisible();
			vi.mocked(fetchBylines).mockResolvedValue({ items: [ZOE] });
			await userEvent.keyboard("{Backspace}{Backspace}Zoë Lindqvist");
			await screen.getByRole("option", { name: "Zoë Lindqvist", exact: true }).click();
			await expect.poll(names).toEqual(["Zoë Lindqvist"]);
			await expect.element(alert).not.toBeInTheDocument();
		});

		it("credits nobody on the entry that's open by then", async () => {
			const answer = Promise.withResolvers<{ items: BylineSummary[] }>();
			vi.mocked(fetchBylines).mockImplementation(() => answer.promise);
			const screen = await render(<Editor />);
			await search(screen, "zoe lindqvist{Enter}");
			await expect.poll(names).toEqual(["zoe lindqvist"]);
			await screen.rerender(<Editor entry="post_2" />);
			answer.resolve({ items: [ZOE] });
			await expect.element(screen.getByText("Couldn’t add “zoe lindqvist”")).toBeVisible();
			expect(onCredits).not.toHaveBeenCalled();
		});

		it("only highlights someone else", async () => {
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "zoe{Enter}");
			await expect
				.element(screen.getByRole("option", { name: "Zoë Lindqvist" }))
				.toHaveAttribute("data-highlighted");
			expect(onCredits).not.toHaveBeenCalled();
		});

		it("opens the form for a name nobody has", async () => {
			const screen = await render(<Editor onQuickCreate={vi.fn()} />);
			await search(screen, "Rebekah{Enter}");
			await expect
				.element(screen.getByRole("dialog", { name: "New byline" }).getByLabelText("Display name"))
				.toHaveValue("Rebekah");
		});
	});

	it("keeps a credit someone else adds while a new byline is saved, and takes back only the new one", async () => {
		const onQuickCreate = vi.fn(async (values: BylineFormValues) => {
			creditElsewhere({ bylineId: "omar", roleLabel: "Editor" });
			await new Promise((resolve) => setTimeout(resolve, 20));
			return makeByline("rebekah", values.displayName);
		});
		const screen = await render(
			<Editor initial={[{ bylineId: "mina" }]} onQuickCreate={onQuickCreate} />,
		);
		await search(screen, "Rebekah{Enter}");
		await expect
			.element(screen.getByRole("dialog", { name: "New byline" }).getByLabelText("Display name"))
			.toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect.poll(names).toEqual(["Mina Patel", "Omar Haddad", "Rebekah"]);
		await expect.element(addButton(screen)).toHaveFocus();
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(names).toEqual(["Mina Patel", "Omar Haddad"]);
	});

	it("keeps a credit it can't name", async () => {
		const screen = await render(<Editor initial={[{ bylineId: "gone", roleLabel: "Photos" }]} />);
		await addButton(screen).click();
		await screen.getByRole("option", { name: "Mina Patel" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([
			{ bylineId: "gone", roleLabel: "Photos" },
			{ bylineId: "mina", roleLabel: null },
		]);
	});

	it("adds to the automatic byline, which can be removed from then on", async () => {
		const screen = await render(<Editor inferred={OMAR} />);
		await expect.element(header(screen)).toHaveTextContent("Omar Haddad");
		await expect
			.element(
				screen.getByText(
					"Automatic, from the entry's owner. Once you add another byline, you can remove this one.",
				),
			)
			.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove Omar Haddad" }).query()).toBeNull();

		await addButton(screen).click();
		await screen.getByRole("option", { name: "Mina Patel" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([
			{ bylineId: "omar", roleLabel: null },
			{ bylineId: "mina", roleLabel: null },
		]);
		await expect.poll(names).toEqual(["Omar Haddad", "Mina Patel"]);
		await expect.element(screen.getByText("Added Mina Patel")).toBeInTheDocument();

		// Undo makes it automatic again. It doesn't credit the owner by name.
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(() => onCredits.mock.lastCall).toEqual([[]]);
		await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}{Escape}");
		await screen.getByRole("button", { name: "Remove Omar Haddad" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([{ bylineId: "mina", roleLabel: null }]);
	});

	it("keeps the owner when an addition is undone after someone else was credited", async () => {
		const screen = await render(<Editor inferred={OMAR} />);
		await addButton(screen).click();
		await screen.getByRole("option", { name: "Mina Patel" }).click();
		await userEvent.keyboard("{Escape}");
		await expect.poll(names).toEqual(["Omar Haddad", "Mina Patel"]);
		creditElsewhere({ bylineId: "zoe", roleLabel: null });
		await expect.poll(() => names().length).toBe(3);

		await userEvent.keyboard("{Control>}z{/Control}");
		await expect
			.poll(() => onCredits.mock.lastCall?.[0].map(({ bylineId }: BylineCreditInput) => bylineId))
			.toEqual(["omar", "zoe"]);
	});

	it("creates a byline in the form without submitting the entry, and credits it", async () => {
		const onSubmit = vi.fn();
		const onQuickCreate = vi.fn(async (values: BylineFormValues) =>
			makeByline("rebekah", values.displayName),
		);
		const screen = await render(<Editor onQuickCreate={onQuickCreate} onSubmit={onSubmit} />);
		await search(screen, "Rebekah Aultman");
		await expect
			.element(screen.getByRole("option", { name: "Create “Rebekah Aultman”" }))
			.toBeVisible();
		await userEvent.keyboard("{Enter}");
		const form = screen.getByRole("dialog", { name: "New byline" });
		await expect
			.element(form.getByRole("textbox", { name: "Display name" }))
			.toHaveValue("Rebekah Aultman");
		await form.getByRole("textbox", { name: "Display name" }).click();
		await userEvent.keyboard("{Enter}");
		await expect.poll(names).toEqual(["Rebekah Aultman"]);
		expect(onCredits).toHaveBeenLastCalledWith([{ bylineId: "rebekah", roleLabel: null }]);
		await expect.element(addButton(screen)).toHaveFocus();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("offers no new byline for a name that exists", async () => {
		const screen = await render(<Editor onQuickCreate={vi.fn()} />);
		vi.mocked(fetchBylines).mockResolvedValue({ items: [OMAR] });
		await search(screen, "omar haddad");
		await vi.waitFor(() => expect(fetchBylines).toHaveBeenCalled());
		await expect.element(screen.getByRole("option", { name: "Omar Haddad" })).toBeVisible();
		await expect.element(screen.getByText("Loading…")).not.toBeInTheDocument();
		expect(screen.getByRole("option", { name: "Create" }).query()).toBeNull();
	});

	it("holds back other people's changes while its menu is open or it has the focus", async () => {
		const screen = await render(<Editor initial={[{ bylineId: "mina" }]} />);
		await addButton(screen).click();
		await expect.element(screen.getByRole("listbox")).toBeVisible();
		let adopted = false;
		const adopt = async () => {
			await whenOutsideValuesUnfocused(["bylines"]);
			adopted = true;
		};
		void adopt();
		await userEvent.keyboard("{Escape}");
		await expect.element(addButton(screen)).toHaveFocus();
		expect(adopted).toBe(false);
		await screen.getByRole("textbox", { name: "Title" }).click();
		await expect.poll(() => adopted).toBe(true);
	});

	it("is only names for someone who can't edit them", async () => {
		const screen = await render(<Editor initial={[{ bylineId: "mina" }]} canEdit={false} />);
		await expect.element(screen.getByText("Mina Patel")).toBeVisible();
		expect(document.querySelector("form button")).toBeNull();
	});
});
