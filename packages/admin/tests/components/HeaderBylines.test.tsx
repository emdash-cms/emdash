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
/** Past the first page, so only a search finds her. */
const ZOE = makeByline("zoe", "Zoë Lindqvist");
const PAGE = [MINA, OMAR];

const onCredits = vi.fn<(credits: BylineCreditInput[]) => void>();

function Editor({
	initial = [],
	inferred = null,
	canEdit = true,
	panel = false,
	onQuickCreate,
	onSubmit,
}: {
	initial?: BylineCreditInput[];
	inferred?: BylineSummary | null;
	canEdit?: boolean;
	panel?: boolean;
	onQuickCreate?: (values: BylineFormValues) => Promise<BylineSummary>;
	onSubmit?: () => void;
}) {
	const [credits, setCredits] = React.useState(initial);
	const directory = useBylineDirectory(PAGE, undefined);
	const change = React.useCallback((next: BylineCreditInput[]) => {
		onCredits(next);
		setCredits(next);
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
						credits={credits}
						inferred={inferred}
						directory={directory}
						options={PAGE}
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

	it("keeps a credit it can't name", async () => {
		const screen = await render(<Editor initial={[{ bylineId: "gone", roleLabel: "Photos" }]} />);
		await addButton(screen).click();
		await screen.getByRole("option", { name: "Mina Patel" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([
			{ bylineId: "gone", roleLabel: "Photos" },
			{ bylineId: "mina", roleLabel: null },
		]);
	});

	it("shows the automatic byline until someone is chosen", async () => {
		const screen = await render(<Editor inferred={OMAR} />);
		await expect.element(header(screen)).toHaveTextContent("Omar Haddad");
		await expect
			.element(
				screen.getByText("Automatic, from the entry's owner. Choosing a byline replaces it."),
			)
			.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Remove Omar Haddad" }).query()).toBeNull();

		await addButton(screen).click();
		await screen.getByRole("option", { name: "Mina Patel" }).click();
		expect(onCredits).toHaveBeenLastCalledWith([{ bylineId: "mina", roleLabel: null }]);
		await expect.poll(names).toEqual(["Mina Patel"]);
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
