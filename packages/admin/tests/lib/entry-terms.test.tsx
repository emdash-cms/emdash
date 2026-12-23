import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EntryTermsProvider, useEntryTerms } from "../../src/lib/entry-terms";
import type { TaxonomyTerm } from "../../src/lib/taxonomy-queries";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api/client.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/client.js");
	return { ...actual, apiFetch: vi.fn() };
});

import { apiFetch } from "../../src/lib/api/client.js";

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
	translationGroup: null,
}));

/** The entry `post_1`, which has every term, answering as the content routes do. */
function serve() {
	const server = {
		assigned: TERMS.map(({ id }) => id),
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
		const method = init?.method ?? "GET";
		if (method === "POST") server.saves++;
		await server.before?.(method);
		if (typeof init?.body === "string") server.assigned = JSON.parse(init.body).termIds;
		server.after?.(method);
		return json({
			terms: TERMS.filter(({ id }) => server.assigned.includes(id)),
			unresolved: [],
			entryLocale: "en",
			defaultLocale: "en",
			implicitDefaultLocale: true,
		});
	});
	return server;
}

/** The entry's tags, each a button that removes it. */
function Tags() {
	const { chosen, change } = useEntryTerms("tag");
	return (
		<ul aria-label="Tags">
			{chosen.map((term) => (
				<li key={term.id}>
					<button type="button" onClick={() => change({ remove: [term.id] })}>
						{term.label}
					</button>
				</li>
			))}
		</ul>
	);
}

async function renderTags(onUnsentChange?: (unsent: boolean) => void) {
	const screen = await render(
		<Toasty>
			<EntryTermsProvider
				collection="posts"
				entryId="post_1"
				canEdit
				canManageTaxonomies
				isLive={false}
				onUnsentChange={onUnsentChange}
			>
				<Tags />
			</EntryTermsProvider>
		</Toasty>,
	);
	const tags = screen.getByRole("list", { name: "Tags" });
	const expectTags = (labels: string[]) =>
		vi.waitFor(() =>
			expect(Array.from(tags.element().children, (tag) => tag.textContent)).toEqual(labels),
		);
	await expectTags(["Alpha", "Beta", "Gamma"]);
	return { screen, expectTags, remove: (label: string) => tags.getByText(label).click() };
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

		await expect.element(screen.getByText("Failed to fetch")).toBeInTheDocument();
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

		await expect.element(screen.getByText("Failed to fetch")).toBeInTheDocument();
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
		expect(screen.getByText("Failed to fetch").query()).toBeNull();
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
		await expect.element(screen.getByText("Failed to update tags")).not.toBeInTheDocument();
	});
});

it("reports a change until it is saved", async () => {
	const server = serve();
	const unsent = vi.fn();
	const { remove } = await renderTags(unsent);
	const save = hold();
	server.before = (method) => (method === "POST" ? save.held : undefined);
	await remove("Alpha");
	await vi.waitFor(() => expect(server.saves).toBe(1));
	expect(unsent).toHaveBeenLastCalledWith(true);
	save.release();
	await vi.waitFor(() => expect(unsent).toHaveBeenLastCalledWith(false));
});
