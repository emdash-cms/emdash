import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { HeaderTerms } from "../../src/components/editor-layout/HeaderTerms";
import { TaxonomySidebar } from "../../src/components/TaxonomySidebar";
import { whenOutsideValuesUnfocused } from "../../src/lib/co-editing/outside-values";
import { EntryTermsProvider } from "../../src/lib/entry-terms";
import type {
	TaxonomyDef,
	TaxonomyTerm,
	UnresolvedAssignment,
} from "../../src/lib/taxonomy-queries";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api/client.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/client.js");
	return { ...actual, apiFetch: vi.fn() };
});

import { apiFetch } from "../../src/lib/api/client.js";

function taxonomy(name: string, labels: [string, string], hierarchical = false): TaxonomyDef {
	return {
		id: `tax_${name}`,
		name,
		label: labels[0],
		labelSingular: labels[1],
		hierarchical,
		collections: ["posts"],
	};
}

const TAGS = taxonomy("tag", ["Tags", "Tag"]);
const CATEGORIES = taxonomy("category", ["Categories", "Category"], true);
const SERIES = taxonomy("series", ["Series", "Series"]);

function term(label: string, children: TaxonomyTerm[] = []): TaxonomyTerm {
	const slug = label.toLowerCase();
	return {
		id: `term_${slug}`,
		name: "",
		slug,
		label,
		parentId: null,
		children,
		locale: "en",
		translationGroup: `term_${slug}`,
	};
}

const [ALPHA, BETA, GAMMA, DELTA] = ["Alpha", "Beta", "Gamma", "Delta"].map((label) => term(label));

const flat = (terms: TaxonomyTerm[]): TaxonomyTerm[] =>
	terms.flatMap((entry) => [entry, ...flat(entry.children)]);

function json(data: unknown, status = 200) {
	return new Response(JSON.stringify(status < 400 ? { data } : { error: data }), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/**
 * The entry `post_1` and its site's taxonomies, answering as the content and taxonomy routes do.
 * `post_2` has no terms, and takes none.
 */
function serve({
	taxonomies = [TAGS],
	terms = { tag: [ALPHA!, BETA!, GAMMA!, DELTA!] },
	assigned = {},
}: {
	taxonomies?: TaxonomyDef[];
	terms?: Record<string, TaxonomyTerm[]>;
	assigned?: Record<string, TaxonomyTerm[]>;
} = {}) {
	const server = {
		assigned: { ...assigned },
		saves: [] as { taxonomy: string; termIds: string[]; expected?: string[] }[],
		created: [] as { taxonomy: string; label: string }[],
		/** The names asked for so far, created or not. */
		requested: [] as string[],
		listReads: [] as string[],
		/** Awaited before a save is answered. */
		beforeSave: undefined as ((count: number) => Promise<void> | void) | undefined,
		/** Awaited before a term is created or refused. */
		beforeCreate: undefined as ((label: string) => Promise<void> | void) | undefined,
		/** Awaited before a taxonomy's terms are listed. */
		beforeList: undefined as Promise<void> | undefined,
		/** The names that can't be created. */
		refuse: [] as string[],
		/** Answers the next save, instead of saving it. */
		refuseSave: undefined as (() => Response) | undefined,
		/** What `post_1` has in each taxonomy that its locale can't show. */
		unresolved: {} as Record<string, UnresolvedAssignment[]>,
	};
	vi.mocked(apiFetch).mockImplementation(async (input: unknown, init?: RequestInit) => {
		const { pathname } = new URL(String(input), "http://localhost");
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		if (pathname === "/_emdash/api/taxonomies") return json({ taxonomies });
		const list = /^\/_emdash\/api\/taxonomies\/(\w+)\/terms$/.exec(pathname)?.[1];
		if (list && init?.method === "POST") {
			server.requested.push(body.label);
			await server.beforeCreate?.(body.label);
			if (server.refuse.includes(body.label)) {
				return json({ code: "TERM_CREATE_ERROR", message: `No ${body.label}` }, 500);
			}
			const created = term(body.label);
			server.created.push({ taxonomy: list, label: body.label });
			terms = { ...terms, [list]: [...(terms[list] ?? []), created] };
			return json({ term: created });
		}
		if (list) {
			server.listReads.push(list);
			await server.beforeList;
			return json({ terms: terms[list] ?? [] });
		}
		const [, entryId, name] =
			/^\/_emdash\/api\/content\/posts\/(post_[12])\/terms\/(\w+)$/.exec(pathname) ?? [];
		if (!name || (entryId === "post_2" && init?.method === "POST")) {
			throw new Error(`Unexpected request to ${pathname}`);
		}
		const current = () => (entryId === "post_1" && server.assigned[name]) || [];
		if (init?.method === "POST") {
			server.saves.push({ taxonomy: name, ...body });
			await server.beforeSave?.(server.saves.length);
			if (server.refuseSave) {
				const answer = server.refuseSave();
				server.refuseSave = undefined;
				return answer;
			}
			const stored = current().map((entry) => entry.id);
			if (body.expected.toSorted().join() !== stored.toSorted().join()) {
				return json({ code: "LIST_CONFLICT", message: "The terms changed" }, 409);
			}
			const known = flat(terms[name] ?? []);
			server.assigned[name] = body.termIds.map((id: string) =>
				known.find((entry) => entry.id === id)!,
			);
		}
		return json({
			terms: current(),
			unresolved: (entryId === "post_1" && server.unresolved[name]) || [],
			entryLocale: "en",
			defaultLocale: "en",
			implicitDefaultLocale: true,
		});
	});
	return server;
}

/** Holds a save until `release`. */
function hold() {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

function Editor({
	entryId = "post_1",
	taxonomy: shownTaxonomy = null,
	canEdit = true,
	canManageTaxonomies = true,
	panel = true,
	isLive = false,
	onChange,
}: {
	entryId?: string | null;
	taxonomy?: string | null;
	canEdit?: boolean;
	canManageTaxonomies?: boolean;
	panel?: boolean;
	isLive?: boolean;
	onChange?: (taxonomy: string, terms: readonly TaxonomyTerm[]) => void;
}) {
	return (
		<Toasty>
			<EntryTermsProvider
				collection="posts"
				entryId={entryId ?? undefined}
				canEdit={canEdit}
				canManageTaxonomies={canManageTaxonomies}
				isLive={isLive}
				onChange={onChange}
			>
				<div data-testid="header">
					<HeaderTerms key={entryId} taxonomy={shownTaxonomy} variant="line" />
				</div>
				<div data-testid="panel">{panel && <TaxonomySidebar />}</div>
			</EntryTermsProvider>
		</Toasty>
	);
}

type Screen = Awaited<ReturnType<typeof render>>;

/** The chips one view shows, by the names of their remove buttons. */
function chips(screen: Screen, view: "header" | "panel"): string[] {
	return Array.from(
		screen.getByTestId(view).element().querySelectorAll('button[aria-label^="Remove "]'),
		(button) => button.getAttribute("aria-label")!.slice("Remove ".length),
	);
}

/** Every chip in the header, with the ones still being created. */
const shownInHeader = () =>
	Array.from(
		document.querySelectorAll("[data-testid=header] [data-token-label]"),
		(chip) => chip.textContent,
	);

/** The keys for Undo here. */
const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const UNDO = `{${MOD}>}z{/${MOD}}`;
const REDO = `{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`;

async function expectChips(screen: Screen, names: string[]) {
	await vi.waitFor(() => {
		expect(chips(screen, "header")).toEqual(names);
		expect(chips(screen, "panel")).toEqual(names);
	});
}

async function openMenu(screen: Screen, name: string) {
	await screen.getByTestId("header").getByRole("combobox", { name }).click();
	const input = screen.getByRole("dialog").getByRole("combobox");
	await expect.element(input).toHaveFocus();
	return input;
}

describe("HeaderTerms", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("shows a change made in one place in the other while its save is still on its way", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const { held, release } = hold();
		server.beforeSave = () => held;
		const screen = await render(<Editor />);
		await expectChips(screen, ["Alpha"]);

		await openMenu(screen, "Add tag");
		await screen.getByRole("option", { name: "Beta" }).click();
		expect(chips(screen, "header")).toEqual(["Alpha", "Beta"]);
		expect(chips(screen, "panel")).toEqual(["Alpha", "Beta"]);
		await userEvent.keyboard("{Escape}");

		await screen.getByTestId("panel").getByRole("button", { name: "Remove Alpha" }).click();
		expect(chips(screen, "header")).toEqual(["Beta"]);
		expect(chips(screen, "panel")).toEqual(["Beta"]);

		release();
		await vi.waitFor(() => expect(server.assigned.tag).toEqual([BETA]));
		await expectChips(screen, ["Beta"]);
	});

	it("saves changes made in both places during a save with one more request", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const { held, release } = hold();
		server.beforeSave = (count) => (count === 1 ? held : undefined);
		const screen = await render(<Editor />);
		await expectChips(screen, ["Alpha"]);

		await openMenu(screen, "Add tag");
		await screen.getByRole("option", { name: "Beta" }).click();
		await vi.waitFor(() => expect(server.saves).toHaveLength(1));
		await screen.getByRole("option", { name: "Gamma" }).click();
		await screen.getByRole("option", { name: "Delta" }).click();
		await userEvent.keyboard("{Escape}");
		await screen.getByTestId("panel").getByRole("button", { name: "Remove Alpha" }).click();
		release();

		await vi.waitFor(() => expect(server.assigned.tag).toEqual([BETA, GAMMA, DELTA]));
		expect(server.saves).toEqual([
			{ taxonomy: "tag", termIds: ["term_alpha", "term_beta"], expected: ["term_alpha"] },
			{
				taxonomy: "tag",
				termIds: ["term_beta", "term_gamma", "term_delta"],
				expected: ["term_alpha", "term_beta"],
			},
		]);
	});

	it("keeps another editor's term in both places when the save meets it", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		server.beforeSave = (count) => {
			if (count === 1) server.assigned.tag = [ALPHA!, GAMMA!];
		};
		const screen = await render(<Editor />);
		await expectChips(screen, ["Alpha"]);

		await openMenu(screen, "Add tag");
		await screen.getByRole("option", { name: "Beta" }).click();

		await vi.waitFor(() =>
			expect(server.assigned.tag?.map((entry) => entry.id).toSorted()).toEqual([
				"term_alpha",
				"term_beta",
				"term_gamma",
			]),
		);
		await expectChips(screen, ["Alpha", "Beta", "Gamma"]);
		expect(screen.getByText("The terms changed").query()).toBeNull();
	});

	it("goes back to the entry's terms in both places when a save fails", async () => {
		const server = serve({ assigned: { tag: [ALPHA!, BETA!] } });
		server.refuseSave = () => json({ code: "TERMS_SET_ERROR", message: "No room" }, 500);
		const screen = await render(<Editor />);
		await expectChips(screen, ["Alpha", "Beta"]);

		await screen.getByTestId("header").getByRole("button", { name: "Remove Alpha" }).click();
		await expect.element(screen.getByText("No room")).toBeInTheDocument();
		await expectChips(screen, ["Alpha", "Beta"]);

		// The failed change is gone, so the next one is sent alone.
		await screen.getByTestId("panel").getByRole("button", { name: "Remove Beta" }).click();
		await vi.waitFor(() => expect(server.assigned.tag).toEqual([ALPHA]));
		await expectChips(screen, ["Alpha"]);
	});

	it("finishes a save, and what was queued behind it, after the panel closes", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeSave = (count) => (count === 1 ? held : undefined);
		const screen = await render(<Editor />);

		await screen.getByRole("button", { name: "Choose Tags" }).click();
		await screen.getByRole("checkbox", { name: "Alpha" }).click();
		await vi.waitFor(() => expect(server.saves).toHaveLength(1));
		await screen.getByRole("checkbox", { name: "Beta" }).click();
		await screen.rerender(<Editor panel={false} />);
		expect(chips(screen, "header")).toEqual(["Alpha", "Beta"]);
		release();

		await vi.waitFor(() => expect(server.assigned.tag).toEqual([ALPHA, BETA]));
		await screen.rerender(<Editor />);
		await expectChips(screen, ["Alpha", "Beta"]);
	});

	it("reads a taxonomy's terms once, when its menu first opens", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const screen = await render(<Editor panel={false} />);
		await expect.element(screen.getByRole("button", { name: "Remove Alpha" })).toBeInTheDocument();
		expect(server.listReads).toEqual([]);

		await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		expect(server.listReads).toEqual(["tag"]);
	});

	it("counts as being edited from the menu's opening until focus leaves the chips", async () => {
		serve({ assigned: { tag: [ALPHA!] } });
		const screen = await render(<Editor panel={false} />);
		await openMenu(screen, "Add tag");
		const unfocused = vi.fn();
		void whenOutsideValuesUnfocused(["terms"]).then(unfocused);

		await userEvent.keyboard("{Escape}");
		const trigger = screen.getByTestId("header").getByRole("combobox", { name: "Add tag" });
		await expect.element(trigger).toHaveFocus();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(unfocused).not.toHaveBeenCalled();

		trigger.element().blur();
		await vi.waitFor(() => expect(unfocused).toHaveBeenCalled());
	});

	it("creates and chooses a term from the header", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const screen = await render(<Editor />);
		const input = await openMenu(screen, "Add tag");
		await input.fill("Epsilon");
		await screen.getByRole("option", { name: "Create “Epsilon”" }).click();

		await expectChips(screen, ["Alpha", "Epsilon"]);
		expect(server.created).toEqual([{ taxonomy: "tag", label: "Epsilon" }]);
		await vi.waitFor(() =>
			expect(server.saves).toEqual([
				{
					taxonomy: "tag",
					termIds: ["term_alpha", "term_epsilon"],
					expected: ["term_alpha"],
				},
			]),
		);
	});

	it("creates terms typed one after another, in order, while the first is still on its way", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const { held, release } = hold();
		server.beforeCreate = () => held;
		const screen = await render(<Editor />);
		const input = await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("Epsilon{Enter}Zeta{Enter}Eta");

		await expect.element(input).toHaveValue("Eta");
		expect(shownInHeader()).toEqual(["Alpha", "Epsilon", "Zeta"]);
		expect(chips(screen, "header")).toEqual(["Alpha"]);
		expect(server.requested).toEqual(["Epsilon"]);
		release();

		await expectChips(screen, ["Alpha", "Epsilon", "Zeta"]);
		expect(server.created.map(({ label }) => label)).toEqual(["Epsilon", "Zeta"]);
		await expect.element(input).toHaveValue("Eta");
		await vi.waitFor(() =>
			expect(server.assigned.tag?.map(({ label }) => label)).toEqual(["Alpha", "Epsilon", "Zeta"]),
		);
	});

	it("doesn't offer to create a term that's being created", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeCreate = () => held;
		const screen = await render(<Editor panel={false} />);
		const input = await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("Epsilon{Enter}epsilon");
		await expect.element(input).toHaveValue("epsilon");
		expect(screen.getByRole("option").elements()).toHaveLength(0);
		await userEvent.keyboard("{Enter}");
		await expect.element(input).toHaveValue("");
		release();
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Epsilon"]));
		expect(server.requested).toEqual(["Epsilon"]);
	});

	it("keeps what's being typed when an earlier term can't be created, and names that one", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeCreate = () => held;
		server.refuse = ["Epsilon"];
		const screen = await render(<Editor panel={false} />);
		const input = await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("Epsilon{Enter}Zet");
		release();
		await expect.element(screen.getByRole("alert")).toHaveTextContent("Couldn’t add “Epsilon”");
		await userEvent.keyboard("a");
		await expect.element(input).toHaveValue("Zeta");
		await expect.element(screen.getByRole("alert")).toHaveTextContent("No Epsilon");
		expect(shownInHeader()).toEqual([]);
	});

	it("takes back a removal before the menu was ever opened, in its place", async () => {
		const server = serve({ assigned: { tag: [ALPHA!, BETA!, GAMMA!] } });
		const screen = await render(<Editor panel={false} />);
		await expect.poll(() => chips(screen, "header")).toEqual(["Alpha", "Beta", "Gamma"]);
		await screen.getByTestId("header").getByRole("button", { name: "Remove Beta" }).click();
		await vi.waitFor(() => expect(server.assigned.tag).toEqual([ALPHA, GAMMA]));
		await userEvent.keyboard(UNDO);
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Alpha", "Beta", "Gamma"]));
		await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(3));
		expect(chips(screen, "header")).toEqual(["Alpha", "Beta", "Gamma"]);
		expect(server.listReads).toEqual([]);
	});

	it("has nothing to take back once a failed save put the chip back in its place", async () => {
		const server = serve({ assigned: { tag: [ALPHA!, BETA!] } });
		server.refuseSave = () => json({ code: "TERMS_SET_ERROR", message: "No room" }, 500);
		const screen = await render(<Editor />);
		await expectChips(screen, ["Alpha", "Beta"]);
		await screen.getByTestId("header").getByRole("button", { name: "Remove Alpha" }).click();
		await expect.element(screen.getByText("No room")).toBeInTheDocument();
		await expectChips(screen, ["Alpha", "Beta"]);
		screen.getByTestId("header").getByRole("combobox").element().focus();
		await userEvent.keyboard(UNDO);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(chips(screen, "header")).toEqual(["Alpha", "Beta"]);
		expect(server.saves).toHaveLength(1);
	});

	it("takes back terms that are still being created", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeCreate = () => held;
		const screen = await render(<Editor panel={false} />);
		await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("Epsilon{Enter}Zeta{Enter}Iota{Enter}");
		expect(shownInHeader()).toEqual(["Epsilon", "Zeta", "Iota"]);
		await userEvent.keyboard(`${UNDO}${UNDO}${UNDO}${REDO}`);
		expect(shownInHeader()).toEqual(["Epsilon"]);
		await userEvent.keyboard(UNDO);
		expect(shownInHeader()).toEqual([]);
		await userEvent.keyboard(`${REDO}${REDO}${UNDO}${UNDO}`);
		release();

		await vi.waitFor(() => expect(server.created).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(shownInHeader()).toEqual([]);
		expect(server.saves).toEqual([]);

		// The term is on the site by now, so it's chosen instead of created again.
		await userEvent.keyboard(REDO);
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Epsilon"]));
		await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(1));
		expect(server.requested).toEqual(["Epsilon"]);
	});

	it("leaves out a term taken back on its way, also when the chips are gone by then", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeCreate = () => held;
		const screen = await render(<Editor panel={false} />);
		await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard(`Epsilon{Enter}${UNDO}`);
		await screen.rerender(<Editor panel={false} taxonomy="none" />);
		release();
		await vi.waitFor(() => expect(server.created).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(server.saves).toEqual([]);
	});

	describe("with Enter pressed before the terms arrive", () => {
		async function typeAhead(text: string, props?: { canManageTaxonomies: boolean }) {
			const server = serve({ terms: { tag: [term("Alphabet"), ALPHA!, BETA!] } });
			const { held, release } = hold();
			server.beforeList = held;
			const screen = await render(<Editor panel={false} {...props} />);
			const input = await openMenu(screen, "Add tag");
			await userEvent.keyboard(text);
			return { screen, input, release, server };
		}

		it("picks the term with that name", async () => {
			const { screen, input, release, server } = await typeAhead("ALPHA{Enter}");
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Alpha"]));
			await expect.element(input).toHaveValue("");
			expect(server.requested).toEqual([]);
		});

		it("creates a term nothing matches", async () => {
			const { screen, release } = await typeAhead("Epsilon{Enter}");
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Epsilon"]));
		});

		it("only highlights a term that isn't the same", async () => {
			const { screen, input, release } = await typeAhead("Alph{Enter}");
			release();
			await expect
				.element(
					screen
						.getByRole("option", { name: "Alphabet" })
						.or(screen.getByRole("option", { name: "Alpha", exact: true }))
						.first(),
				)
				.toBeInTheDocument();
			await expect.element(input).toHaveValue("Alph");
			await expect.element(input).toHaveAttribute("aria-activedescendant");
			expect(chips(screen, "header")).toEqual([]);
		});

		it("adds each of the names typed one after another, in order", async () => {
			const typed = "Zeta{Enter}alpha{Enter}Alpha{Enter}Bet";
			const { screen, input, release, server } = await typeAhead(typed);
			await expect.element(input).toHaveValue("Bet");
			expect(shownInHeader()).toEqual(["Zeta", "alpha"]);
			expect(server.requested).toEqual([]);
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Zeta", "Alpha"]));
			expect(shownInHeader()).toEqual(["Zeta", "Alpha"]);
			expect(server.requested).toEqual(["Zeta"]);
			await expect.element(input).toHaveValue("Bet");
			await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(2));
		});

		it("takes back the last one with Undo", async () => {
			const { screen, release, server } = await typeAhead(`Zeta{Enter}Alpha{Enter}${UNDO}`);
			expect(shownInHeader()).toEqual(["Zeta"]);
			await userEvent.keyboard(`${UNDO}${REDO}`);
			expect(shownInHeader()).toEqual(["Zeta"]);
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Zeta"]));
			await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(1));
			await userEvent.keyboard(UNDO);
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual([]));
			expect(server.requested).toEqual(["Zeta"]);
		});

		it("says which name it couldn't tell, and keeps the one being typed", async () => {
			const { screen, input, release, server } = await typeAhead("Alph{Enter}Gam");
			release();
			await expect
				.element(screen.getByRole("alert"))
				.toHaveTextContent("Couldn’t add “Alph”Search for it again to choose what to add.");
			await expect.element(input).toHaveValue("Gam");
			expect(shownInHeader()).toEqual([]);
			expect(server.requested).toEqual([]);
		});

		it("brings the name back when the terms can't be read", async () => {
			const server = serve();
			const failure = Promise.withResolvers<void>();
			server.beforeList = failure.promise;
			const screen = await render(<Editor panel={false} />);
			const input = await openMenu(screen, "Add tag");
			await userEvent.keyboard("Beta{Enter}");
			expect(shownInHeader()).toEqual(["Beta"]);
			failure.reject(new Error("Offline"));
			await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
			await expect.element(input).toHaveValue("Beta");
			expect(shownInHeader()).toEqual([]);
			server.beforeList = undefined;
			await screen.getByRole("button", { name: "Retry" }).click();
			await expect.element(screen.getByRole("option", { name: "Beta" })).toBeVisible();
		});

		it("asks before the tab closes, until the name is in or taken back", async () => {
			const asks = () => {
				const event = new Event("beforeunload", { cancelable: true });
				window.dispatchEvent(event);
				return event.defaultPrevented;
			};
			const { screen, release, server } = await typeAhead("Beta{Enter}");
			await vi.waitFor(() => expect(asks()).toBe(true));
			await userEvent.keyboard(UNDO);
			await vi.waitFor(() => expect(asks()).toBe(false));
			await userEvent.keyboard(REDO);
			await vi.waitFor(() => expect(asks()).toBe(true));
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Beta"]));
			await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(1));
			await vi.waitFor(() => expect(asks()).toBe(false));
		});

		it("adds it to the entry it was typed for when another one is open by then", async () => {
			const { screen, release, server } = await typeAhead("Beta{Enter}Zeta{Enter}");
			await screen.rerender(<Editor panel={false} entryId="post_2" />);
			await expect.poll(shownInHeader).toEqual([]);
			await expect.element(screen.getByRole("combobox", { name: "Add tag" })).toBeVisible();
			release();
			await vi.waitFor(() =>
				expect(server.assigned.tag?.map(({ label }) => label)).toEqual(["Beta", "Zeta"]),
			);
			expect(shownInHeader()).toEqual([]);
		});
	});

	it("adds several comma-separated terms at once, creating the ones that don't exist", async () => {
		const server = serve();
		server.refuse = ["Zeta"];
		const screen = await render(<Editor />);
		const input = await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await input.fill("beta, Epsilon, Zeta");
		await screen.getByRole("option", { name: "Add Beta, Epsilon, and Zeta" }).click();

		await expectChips(screen, ["Beta", "Epsilon"]);
		expect(server.created).toEqual([{ taxonomy: "tag", label: "Epsilon" }]);
		await expect.element(screen.getByRole("alert")).toHaveTextContent("Couldn’t add “Zeta”");
		// What is left to do comes back to the search field to try again.
		await expect.element(input).toHaveValue("Zeta");
	});

	it("takes back everything one Enter added with one Undo, and adds it again", async () => {
		const server = serve({ assigned: { tag: [ALPHA!] } });
		const screen = await render(<Editor panel={false} />);
		await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await userEvent.keyboard("beta, Epsilon, Zeta{Enter}");
		const all = ["Alpha", "Beta", "Epsilon", "Zeta"];
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(all));
		await userEvent.keyboard(UNDO);
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Alpha"]));
		await expect.element(screen.getByText("Removed Beta, Epsilon, and Zeta")).toBeInTheDocument();
		await userEvent.keyboard(REDO);
		await vi.waitFor(() => expect(chips(screen, "header")).toEqual(all));
		await vi.waitFor(() => expect(server.assigned.tag?.map(({ label }) => label)).toEqual(all));
		expect(server.requested).toEqual(["Epsilon", "Zeta"]);
	});

	it("tells terms with the same name in the same place apart", async () => {
		const travel = term("Travel");
		const beside = { ...travel, id: "term_travel_1", slug: "travel-1" };
		const below = { ...travel, id: "term_travel_2", slug: "travel-2" };
		serve({
			taxonomies: [CATEGORIES],
			terms: { category: [travel, beside, term("Home", [below])] },
		});
		const screen = await render(<Editor panel={false} />);
		const input = await openMenu(screen, "Add category");
		const rows = () =>
			screen
				.getByRole("option")
				.elements()
				.map((row) => row.textContent);
		await expect.poll(rows).toEqual(["Traveltravel", "Traveltravel-1", "Home", "Travel"]);
		await input.fill("trav");
		await expect
			.poll(rows)
			.toEqual(["Traveltravel", "Traveltravel-1", "Travel · Home", "Create “trav”"]);
	});

	it("says nothing was added once a failed save has taken the chip away", async () => {
		const server = serve();
		const { held, release } = hold();
		server.beforeSave = () => held;
		server.refuseSave = () => json({ code: "TERMS_SET_ERROR", message: "No room" }, 500);
		const screen = await render(<Editor panel={false} />);
		await openMenu(screen, "Add tag");
		await screen.getByRole("option", { name: "Beta" }).click();
		await expect.element(screen.getByText("Added Beta")).toBeInTheDocument();
		release();
		await expect.element(screen.getByText("No room")).toBeInTheDocument();
		await expect.element(screen.getByText("Added Beta")).not.toBeInTheDocument();
	});

	it("doesn't offer to create a term without the permission", async () => {
		serve();
		const screen = await render(<Editor canManageTaxonomies={false} />);
		const input = await openMenu(screen, "Add tag");
		await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
		await input.fill("Bet");
		await expect.element(screen.getByRole("option")).toHaveTextContent("Beta");
		await input.fill("Epsilon");
		await expect.element(screen.getByText("No matches")).toBeInTheDocument();
		expect(screen.getByRole("option").elements()).toHaveLength(0);
	});

	it("shows terms without controls to someone who can't edit the entry", async () => {
		serve({ assigned: { tag: [ALPHA!] } });
		const screen = await render(<Editor canEdit={false} panel={false} />);
		const header = screen.getByTestId("header");
		await expect.element(header.getByText("Alpha")).toBeInTheDocument();
		expect(header.getByRole("button").elements()).toHaveLength(0);
		expect(header.getByRole("combobox").elements()).toHaveLength(0);
	});

	it.each([true, false])(
		"counts the terms the entry's language can't show (can edit: %s)",
		async (canEdit) => {
			const spanish = (slug: string): UnresolvedAssignment => ({
				translationGroup: `group_${slug}`,
				availableLocales: ["es"],
				translations: [{ id: `term_${slug}`, slug, locale: "es" }],
			});
			const server = serve({ taxonomies: [CATEGORIES, TAGS] });
			server.unresolved = { category: [spanish("viajes")], tag: [spanish("sol")] };
			const screen = await render(<Editor canEdit={canEdit} panel={false} />);
			const header = screen.getByTestId("header");
			await expect
				.element(header.getByRole("button", { name: "2 terms in other languages" }))
				.toBeVisible();
			expect(header.getByRole("combobox").elements()).toHaveLength(canEdit ? 1 : 0);
		},
	);

	describe("with two taxonomies on one line", () => {
		const site = {
			taxonomies: [CATEGORIES, TAGS],
			terms: { category: [term("Travel", [term("France")])], tag: [ALPHA!, BETA!] },
		};

		it("saves each term to its own taxonomy and keeps the chips before it in place", async () => {
			const server = serve({ ...site, assigned: { tag: [ALPHA!] } });
			const screen = await render(<Editor />);
			await openMenu(screen, "Add category or tag");

			const groups = screen.getByRole("dialog").getByRole("group");
			await expect.element(groups.first()).toHaveTextContent("CategoriesTravelFrance");
			await expect.element(groups.nth(1)).toHaveTextContent("TagsAlphaBeta");

			await screen.getByRole("option", { name: "France" }).click();
			await screen.getByRole("option", { name: "Beta" }).click();
			expect(chips(screen, "header")).toEqual(["Alpha", "France", "Beta"]);
			await vi.waitFor(() =>
				expect(server.saves).toEqual([
					{ taxonomy: "category", termIds: ["term_france"], expected: [] },
					{
						taxonomy: "tag",
						termIds: ["term_alpha", "term_beta"],
						expected: ["term_alpha"],
					},
				]),
			);
		});

		it("confirms a burst of changes to a live entry once, naming both taxonomies", async () => {
			const server = serve(site);
			const screen = await render(<Editor isLive />);
			await openMenu(screen, "Add category or tag");
			for (const name of ["Travel", "France", "Alpha", "Beta"]) {
				await screen.getByRole("option", { name }).click();
			}
			await expect.element(screen.getByText("Categories and Tags updated")).toBeInTheDocument();
			await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(2));
			expect(
				screen
					.getByText("Saved immediately; term changes do not wait for Publish changes.")
					.elements(),
			).toHaveLength(1);
		});

		it("confirms a later change of a burst too once the first confirmation is gone", async () => {
			serve(site);
			const screen = await render(<Editor isLive />);
			await openMenu(screen, "Add category or tag");
			await screen.getByRole("option", { name: "Alpha" }).click();
			const first = screen.getByText("Tags updated");
			await first.hover();
			await screen.getByRole("button", { name: "Close", includeHidden: true }).click();
			await expect.element(first).not.toBeInTheDocument();

			await openMenu(screen, "Add category or tag");
			await screen.getByRole("option", { name: "Travel" }).click();
			await expect.element(screen.getByText("Categories updated")).toBeVisible();
		});

		it("says where a new term goes, the flat taxonomy unless another one is shown", async () => {
			const server = serve(site);
			const screen = await render(<Editor />);
			const input = await openMenu(screen, "Add category or tag");
			await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
			await input.fill("Paris");
			const create = screen.getByRole("option", { name: "Create “Paris”" });
			await expect.element(create).toHaveAccessibleName("Create “Paris” in Tags");
			await screen.getByRole("radio", { name: "Categories" }).click();
			await expect.element(create).toHaveAccessibleName("Create “Paris” in Categories");
			await create.click();
			await vi.waitFor(() =>
				expect(server.assigned.category?.map(({ label }) => label)).toEqual(["Paris"]),
			);
			expect(server.assigned.tag).toBeUndefined();

			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Paris"]));
			// A name one taxonomy has can still be new to the other.
			await input.fill("Travel");
			await expect.element(screen.getByRole("option", { name: "Travel" })).toBeInTheDocument();
			expect(screen.getByRole("option", { name: /^Create/ }).query()).toBeNull();
			await screen.getByRole("radio", { name: "Tags" }).click();
			await expect
				.element(screen.getByRole("option", { name: "Create “Travel” in Tags" }))
				.toBeInTheDocument();
		});

		it("doesn't create a name in the next taxonomy while the first is still creating it", async () => {
			const server = serve(site);
			const { held, release } = hold();
			server.beforeCreate = () => held;
			const screen = await render(<Editor panel={false} />);
			const input = await openMenu(screen, "Add category or tag");
			await expect.element(screen.getByRole("option", { name: "Beta" })).toBeInTheDocument();
			await userEvent.keyboard("Paris{Enter}Paris{Enter}");
			await expect.element(input).toHaveValue("");
			release();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Paris"]));
			expect(server.created).toEqual([{ taxonomy: "tag", label: "Paris" }]);
			expect(shownInHeader()).toEqual(["Paris"]);
		});

		it("still says which taxonomy a name couldn't be added to once the other one has it", async () => {
			const server = serve(site);
			const answer = Promise.withResolvers<void>();
			server.beforeCreate = () => (server.requested.length === 1 ? answer.promise : undefined);
			const screen = await render(<Editor panel={false} />);
			const input = await openMenu(screen, "Add category or tag");
			for (const place of ["Tags", "Categories"]) {
				await screen.getByRole("radio", { name: place }).click();
				await input.fill("Paris");
				await screen.getByRole("option", { name: `Create “Paris” in ${place}` }).click();
			}
			await userEvent.keyboard("Oslo");
			answer.reject(new Error("No room"));

			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Paris"]));
			await expect
				.element(screen.getByRole("alert"))
				.toHaveTextContent("Couldn’t add “Paris” to TagsNo room");
		});

		it("keeps a new term apart from one with the same name in the other taxonomy", async () => {
			const travel = { ...term("Travel"), id: "category_travel" };
			const server = serve({ ...site, terms: { ...site.terms, category: [travel] } });
			const { held, release } = hold();
			server.beforeCreate = () => held;
			const screen = await render(<Editor panel={false} />);
			const input = await openMenu(screen, "Add category or tag");
			await input.fill("Travel");
			await screen.getByRole("option", { name: "Create “Travel” in Tags" }).click();
			await screen.getByRole("option", { name: "Travel" }).click();
			await vi.waitFor(() => expect(chips(screen, "header")).toEqual(["Travel"]));
			// The new one is still on its way.
			expect(shownInHeader()).toEqual(["Travel", "Travel"]);
			release();
			await vi.waitFor(() =>
				expect(chips(screen, "header")).toEqual(["Travel (Categories)", "Travel (Tags)"]),
			);
			await vi.waitFor(() => expect(server.assigned.tag).toHaveLength(1));

			await userEvent.keyboard(UNDO);
			await vi.waitFor(() => expect(server.assigned.category).toHaveLength(0));
			expect(chips(screen, "header")).toEqual(["Travel"]);
			expect(server.assigned.tag).toHaveLength(1);
		});
	});

	it("names the prompt after the taxonomies it adds to", async () => {
		serve({ taxonomies: [CATEGORIES, TAGS, SERIES], terms: {} });
		const screen = await render(<Editor panel={false} />);
		const header = screen.getByTestId("header");
		await expect.element(header.getByText("Add terms")).toBeInTheDocument();
		await expect.element(header.getByRole("toolbar", { name: "Terms", exact: true })).toBeVisible();
		await screen.rerender(<Editor panel={false} taxonomy="category" />);
		await expect.element(header.getByText("Add category")).toBeInTheDocument();
	});

	it("keeps an unsaved entry's terms in both places and reports them", async () => {
		const server = serve();
		let draft: Record<string, readonly TaxonomyTerm[]> = {};
		const screen = await render(
			<Editor
				entryId={null}
				onChange={(name, terms) => {
					draft = { ...draft, [name]: terms };
				}}
			/>,
		);
		const input = await openMenu(screen, "Add tag");
		await screen.getByRole("option", { name: "Beta" }).click();
		await input.fill("Epsilon");
		await screen.getByRole("option", { name: "Create “Epsilon”" }).click();
		await expectChips(screen, ["Beta", "Epsilon"]);
		await userEvent.keyboard("{Escape}");
		await screen.getByTestId("panel").getByRole("button", { name: "Remove Beta" }).click();

		await expectChips(screen, ["Epsilon"]);
		expect(draft.tag?.map(({ slug }) => slug)).toEqual(["epsilon"]);
		expect(server.saves).toEqual([]);
	});

	it("doesn't re-render as the page around it does", async () => {
		serve({ assigned: { tag: [ALPHA!] } });
		const rendered = vi.fn();
		const views = (
			<React.Profiler id="terms" onRender={rendered}>
				<HeaderTerms taxonomy={null} variant="line" />
				<TaxonomySidebar />
			</React.Profiler>
		);
		function Page({ text }: { text: string }) {
			return (
				<Toasty>
					<p>{text}</p>
					<EntryTermsProvider
						collection="posts"
						entryId="post_1"
						canEdit
						canManageTaxonomies
						isLive
						onChange={() => text}
					>
						{views}
					</EntryTermsProvider>
				</Toasty>
			);
		}
		const screen = await render(<Page text="a" />);
		await expect
			.element(screen.getByRole("button", { name: "Remove Alpha" }).first())
			.toBeInTheDocument();
		await vi.waitFor(() => expect(vi.mocked(apiFetch)).toHaveBeenCalledTimes(3));
		await new Promise(requestAnimationFrame);
		rendered.mockClear();
		await screen.rerender(<Page text="ab" />);
		await expect.element(screen.getByText("ab")).toBeInTheDocument();
		expect(rendered).not.toHaveBeenCalled();
	});
});
