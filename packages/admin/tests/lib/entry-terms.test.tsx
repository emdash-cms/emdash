import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { ContentItem } from "../../src/lib/api/content.js";
import { EntryTermsProvider, type NewEntryTerms, useEntryTerms } from "../../src/lib/entry-terms";
import type { TaxonomyTerm, UnresolvedAssignment } from "../../src/lib/taxonomy-queries";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api/client.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/client.js");
	return { ...actual, apiFetch: vi.fn() };
});

import { ApiResponseError, apiFetch } from "../../src/lib/api/client.js";

const TAGS = {
	id: "tax_tag",
	name: "tag",
	label: "Tags",
	labelSingular: "Tag",
	hierarchical: false,
	collections: ["posts"],
};

const TERMS = ["Alpha", "Beta", "Gamma"].map((label): TaxonomyTerm => ({
	id: `term_${label.toLowerCase()}`,
	name: "tag",
	slug: label.toLowerCase(),
	label,
	parentId: null,
	children: [],
	locale: "en",
	translationGroup: `group_${label.toLowerCase()}`,
}));
const [, BETA, GAMMA] = TERMS;

/** Any entry, which has every term, answering as the content routes do. */
function serve() {
	const server = {
		assigned: TERMS.map(({ id }) => id),
		/** What the entry can have that its locale can't show. */
		unresolved: [] as UnresolvedAssignment[],
		listed: TERMS,
		/** The ids no term has any more. */
		deleted: [] as string[],
		saves: 0,
		/** Runs before a request is answered, which it can hold back or fail. */
		before: undefined as ((method: string) => Promise<void> | void) | undefined,
		/** Runs once a request has done its work, and can lose its answer. */
		after: undefined as ((method: string) => void) | undefined,
	};
	const json = (data: unknown) =>
		new Response(JSON.stringify({ data }), { headers: { "Content-Type": "application/json" } });
	vi.mocked(apiFetch).mockImplementation(async (input: unknown, init?: RequestInit) => {
		if (String(input) === "/_emdash/api/taxonomies") return json({ taxonomies: [TAGS] });
		if (String(input).startsWith("/_emdash/api/taxonomies/")) return json({ terms: server.listed });
		const method = init?.method ?? "GET";
		if (method === "POST") server.saves++;
		await server.before?.(method);
		if (typeof init?.body === "string") {
			const { termIds } = JSON.parse(init.body);
			if (server.deleted.some((id) => termIds.includes(id))) {
				return new Response(
					JSON.stringify({ error: { code: "NOT_FOUND", message: "Term not found" } }),
					{ status: 404, headers: { "Content-Type": "application/json" } },
				);
			}
			server.assigned = termIds;
		}
		server.after?.(method);
		return json({
			terms: TERMS.filter(({ id }) => server.assigned.includes(id)),
			unresolved: server.unresolved.filter(({ translations }) =>
				server.assigned.includes(translations[0]!.id),
			),
			entryLocale: "en",
			defaultLocale: "en",
			implicitDefaultLocale: true,
		});
	});
	return server;
}

/** The entry's tags, each a button that removes it, and a button to change several at once. */
function Tags({ add = [], remove = [] }: Partial<Record<"add" | "remove", string[]>>) {
	const { chosen, change } = useEntryTerms("tag");
	const named = (labels: string[]) => TERMS.filter(({ label }) => labels.includes(label));
	return (
		<>
			<button
				type="button"
				onClick={() => change({ add: named(add), remove: named(remove).map(({ id }) => id) })}
			>
				Change several
			</button>
			<ul aria-label="Tags">
				{chosen.map((term) => (
					<li key={term.id}>
						<button type="button" onClick={() => change({ remove: [term.id] })}>
							{term.label}
						</button>
					</li>
				))}
			</ul>
		</>
	);
}

async function renderTags({
	initial = ["Alpha", "Beta", "Gamma"],
	isLive = false,
	onUnsentChange,
	several,
}: {
	initial?: string[];
	isLive?: boolean;
	onUnsentChange?: (unsent: boolean) => void;
	several?: React.ComponentProps<typeof Tags>;
} = {}) {
	const editor = (shownId: string, shownLive: boolean) => (
		<Toasty>
			<EntryTermsProvider
				collection="posts"
				entryId={shownId}
				canEdit
				canManageTaxonomies
				isLive={shownLive}
				onUnsentChange={onUnsentChange}
			>
				<Tags {...several} />
				<input aria-label="Title" />
			</EntryTermsProvider>
		</Toasty>
	);
	const screen = await render(editor("post_1", isLive));
	const tags = screen.getByRole("list", { name: "Tags" });
	const expectTags = (labels: string[]) =>
		vi.waitFor(() =>
			expect(Array.from(tags.element().children, (tag) => tag.textContent)).toEqual(labels),
		);
	await expectTags(initial);
	return {
		screen,
		expectTags,
		remove: (label: string) => tags.getByText(label).click(),
		/** Shows another entry in the same editor. */
		open: (id: string, live: boolean) => screen.rerender(editor(id, live)),
	};
}

function hold() {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

const offline = () => {
	throw new TypeError("Failed to fetch");
};

describe("an entry's terms after a failed save", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("keeps what an earlier save stored when the change queued behind it fails", async () => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags();
		const first = hold();
		server.before = () => first.held;
		await remove("Alpha");
		await vi.waitFor(() => expect(server.assigned).toHaveLength(3));
		await remove("Beta");
		await expectTags(["Gamma"]);
		// The first save lands, and the connection drops before the second one can go out.
		server.after = (method) => {
			if (method === "POST") server.before = offline;
		};
		first.release();

		await expect.element(screen.getByText("Couldn’t remove Beta")).toBeInTheDocument();
		server.before = undefined;
		await expectTags(["Beta", "Gamma"]);
		expect(server.assigned).toEqual(["term_beta", "term_gamma"]);
	});

	it("shows a change that was saved although its answer never arrived", async () => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags();
		server.after = (method) => {
			if (method !== "POST") return;
			server.after = undefined;
			offline();
		};
		await remove("Alpha");

		await expect.element(screen.getByText("Couldn’t remove Alpha")).toBeInTheDocument();
		await expectTags(["Beta", "Gamma"]);
	});

	it("says nothing about a failure the next change made up for", async () => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags();
		const first = hold();
		server.before = async (method) => {
			if (method !== "POST") return;
			server.before = undefined;
			await first.held;
			offline();
		};
		await remove("Alpha");
		await vi.waitFor(() => expect(server.saves).toBe(1));
		await remove("Beta");
		first.release();

		await vi.waitFor(() => expect(server.assigned).toEqual(["term_gamma"]));
		await expectTags(["Gamma"]);
		expect(screen.getByText(/^Couldn’t/).query()).toBeNull();
	});

	it("makes the change again on request", async () => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags();
		server.before = offline;
		await remove("Alpha");
		await expectTags(["Alpha", "Beta", "Gamma"]);
		server.before = undefined;
		await screen.getByRole("button", { name: "Try again" }).click();

		await vi.waitFor(() => expect(server.assigned).toEqual(["term_beta", "term_gamma"]));
		await expectTags(["Beta", "Gamma"]);
		await expect.element(screen.getByText("Couldn’t remove Alpha")).not.toBeInTheDocument();
	});

	it.each([
		[{ add: ["Alpha", "Beta"] }, "Couldn’t add Alpha and Beta"],
		[{ remove: ["Gamma"] }, "Couldn’t remove Gamma"],
		[{ add: ["Alpha"], remove: ["Gamma"] }, "Couldn’t update tags"],
	])("says what wasn't saved: %o", async (several, title) => {
		const server = serve();
		server.assigned = ["term_gamma"];
		const { screen } = await renderTags({ initial: ["Gamma"], several });
		server.before = offline;
		await screen.getByRole("button", { name: "Change several" }).click();

		await expect.element(screen.getByText(title)).toBeInTheDocument();
		await expect.element(screen.getByText("Check your connection.")).toBeInTheDocument();
		expect(screen.getByText("Failed to fetch").query()).toBeNull();
	});

	it("says nothing about a failed change that was taken back meanwhile", async () => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags({ several: { add: ["Alpha"] } });
		const first = hold();
		server.before = async () => {
			await first.held;
			offline();
		};
		await remove("Alpha");
		await expectTags(["Beta", "Gamma"]);
		await screen.getByRole("button", { name: "Change several" }).click();
		first.release();

		await expectTags(["Alpha", "Beta", "Gamma"]);
		await new Promise((resolve) => {
			setTimeout(resolve, 100);
		});
		expect(screen.getByText(/^Couldn’t/).query()).toBeNull();
	});

	it("keeps an assignment the entry's language can't show when a deleted term is left out", async () => {
		const server = serve();
		server.assigned = ["term_sol"];
		server.unresolved = [
			{
				translationGroup: "group_sol",
				availableLocales: ["es"],
				translations: [{ id: "term_sol", slug: "sol", locale: "es" }],
			},
		];
		server.listed = [BETA!, GAMMA!];
		server.deleted = ["term_alpha"];
		const { screen, expectTags } = await renderTags({
			initial: [],
			several: { add: ["Alpha", "Beta"] },
		});
		await screen.getByRole("button", { name: "Change several" }).click();

		await expect.element(screen.getByText("Couldn’t add Alpha", { exact: true })).toBeVisible();
		await vi.waitFor(() => expect(server.assigned).toEqual(["term_sol", "term_beta"]));
		await expectTags(["Beta"]);
	});

	it("adds a term that was translated meanwhile when a deleted one is left out", async () => {
		const server = serve();
		server.assigned = [];
		server.listed = [{ ...BETA!, id: "term_beta_translated" }, GAMMA!];
		server.deleted = ["term_alpha"];
		const { screen } = await renderTags({ initial: [], several: { add: ["Alpha", "Beta"] } });
		await screen.getByRole("button", { name: "Change several" }).click();

		await expect.element(screen.getByText("Couldn’t add Alpha", { exact: true })).toBeVisible();
		await vi.waitFor(() => expect(server.assigned).toEqual(["term_beta"]));
	});

	it("shows the server's own words when it refused the change", async () => {
		const server = serve();
		const { screen, remove } = await renderTags();
		server.before = () => {
			throw new ApiResponseError(422, "VALIDATION_ERROR", "Tags are locked this week");
		};
		await remove("Alpha");

		await expect.element(screen.getByText("Tags are locked this week")).toBeInTheDocument();
	});

	it.each(["mouse", "keyboard"])("gives the focus back after Try again by %s", async (by) => {
		const server = serve();
		const { screen, remove, expectTags } = await renderTags();
		server.before = offline;
		await remove("Alpha");
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.click();
		const again = screen.getByRole("button", { name: "Try again" });
		await expect.element(again).toBeVisible();
		server.before = undefined;
		if (by === "mouse") {
			await again.click();
		} else {
			while (document.activeElement !== again.element()) await userEvent.tab();
			await userEvent.keyboard("{Enter}");
		}

		await expectTags(["Beta", "Gamma"]);
		await expect.element(again).not.toBeInTheDocument();
		await expect.element(title).toHaveFocus();
	});
});

describe("the confirmation that terms save at once", () => {
	const confirmations = (screen: Awaited<ReturnType<typeof render>>) =>
		screen.getByText(/^Saved immediately/).elements().length;

	it("shows for each live entry, however soon after another one's", async () => {
		const server = serve();
		const { screen, remove, open, expectTags } = await renderTags({ isLive: true });
		await remove("Alpha");
		await expect.poll(() => confirmations(screen)).toBe(1);
		await remove("Beta");
		await vi.waitFor(() => expect(server.assigned).toEqual(["term_gamma"]));

		await open("post_2", true);
		await expectTags(["Gamma"]);
		expect(confirmations(screen)).toBe(1);
		await remove("Gamma");
		await expect.poll(() => confirmations(screen)).toBe(2);
	});

	it.each([
		["a live entry's", true, 1],
		["a draft's", false, 0],
	])("goes by the entry when %s save finishes after another one opened", async (_, live, count) => {
		const server = serve();
		const unsent = vi.fn();
		const { screen, remove, open } = await renderTags({ isLive: live, onUnsentChange: unsent });
		const save = hold();
		server.before = (method) => (method === "POST" ? save.held : undefined);
		await remove("Alpha");
		await vi.waitFor(() => expect(server.saves).toBe(1));
		await open("post_2", !live);
		save.release();

		await vi.waitFor(() => expect(unsent).toHaveBeenLastCalledWith(false));
		await new Promise((resolve) => {
			setTimeout(resolve, 100);
		});
		expect(confirmations(screen)).toBe(count);
	});
});

it("reports a change until it is saved", async () => {
	const server = serve();
	const unsent = vi.fn();
	const { remove } = await renderTags({ onUnsentChange: unsent });
	const save = hold();
	server.before = (method) => (method === "POST" ? save.held : undefined);
	await remove("Alpha");
	await vi.waitFor(() => expect(server.saves).toBe(1));
	expect(unsent).toHaveBeenLastCalledWith(true);
	save.release();
	await vi.waitFor(() => expect(unsent).toHaveBeenLastCalledWith(false));
});

it("saves to a new entry the terms of a taxonomy first shown once the entry was made", async () => {
	const server = serve();
	server.assigned = [];
	const newEntry = React.createRef<NewEntryTerms>();
	const editor = (shown: boolean) => (
		<Toasty>
			<EntryTermsProvider
				collection="posts"
				newEntryRef={newEntry}
				canEdit
				canManageTaxonomies
				isLive={false}
			>
				{shown && <Tags add={["Beta"]} />}
			</EntryTermsProvider>
		</Toasty>
	);
	const screen = await render(editor(false));
	const entry = { id: "post_1", locale: "en" } as ContentItem;
	await expect(newEntry.current!.createEntry(async () => entry)).resolves.toBe(entry);
	await screen.rerender(editor(true));
	await screen.getByRole("button", { name: "Change several" }).click();
	await vi.waitFor(() => expect(server.assigned).toEqual(["term_beta"]));
});
