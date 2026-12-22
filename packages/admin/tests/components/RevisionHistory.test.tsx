import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
	ContentSettingsSection,
	ContentSettingsSections,
} from "../../src/components/ContentSettingsSections";
import { RevisionHistory } from "../../src/components/RevisionHistory";
import {
	REVISION_LIST_LIMIT,
	REVISION_LIST_LIMIT_ALL,
} from "../../src/components/revisions/revision-query.js";
import {
	RevisionViewProvider,
	type RevisionViewContextValue,
} from "../../src/components/revisions/revision-view-context.js";
import { EMPTY_LIST_LAYOUT, type EditorTabId } from "../../src/lib/admin-layout.js";
import type { RevisionListItem, RevisionListResponse } from "../../src/lib/api";
import type { ChangeItem, RevisionDiff } from "../../src/lib/revision-diff/types.js";
import { USER_AVATAR_PALETTES, userAvatarVariant } from "../../src/lib/user-avatar.js";
import { render } from "../utils/render.tsx";

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return { ...actual, fetchRevisions: vi.fn() };
});

import { fetchRevisions } from "../../src/lib/api";

const mockFetchRevisions = fetchRevisions as Mock;

/** The name `data-author-color` takes for the palette of a user's avatar. */
const paletteOf = (id: string) =>
	USER_AVATAR_PALETTES[userAvatarVariant(id).palette]!.name.toLowerCase();
const MAYA_ROW = /^Today, 12:00\sPM, Current version, Maya Chen$/;
const SAM_ROW = /^Yesterday, 11:30\sPM, Published, Sam Okafor$/;
const UNKNOWN_ROW = /^Yesterday, 10:00\sAM, Unknown author$/;
const RESTORED_FROM_YESTERDAY = /^Restored the version from \u2068Yesterday, 10:00\sAM\u2069$/;

/** A SQLite timestamp (UTC, no zone) for a local wall-clock time `daysAgo` days back. */
function localTimestamp(daysAgo: number, hours: number, minutes: number): string {
	const now = new Date();
	const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hours, minutes);
	return date.toISOString().replace("T", " ").slice(0, 19);
}

function makeRevision(overrides: Partial<RevisionListItem> = {}): RevisionListItem {
	return {
		id: "rev-1",
		collection: "posts",
		entryId: "entry-1",
		data: { title: "Hello World" },
		authorId: "u-maya",
		author: { id: "u-maya", name: "Maya Chen" },
		createdAt: localTimestamp(0, 12, 0),
		...overrides,
	};
}

// Yesterday 11:30 PM in New York is already today in UTC, so grouping by UTC date would misfile it.
const threeVersions: RevisionListResponse = {
	items: [
		makeRevision({ id: "rev-3" }),
		makeRevision({
			id: "rev-2",
			authorId: "u-sam",
			author: { id: "u-sam", name: "Sam Okafor" },
			createdAt: localTimestamp(1, 23, 30),
		}),
		makeRevision({
			id: "rev-1",
			authorId: "u-gone",
			author: null,
			createdAt: localTimestamp(1, 10, 0),
		}),
	],
	total: 3,
};

function makeView(overrides: Partial<RevisionViewContextValue> = {}): RevisionViewContextValue {
	return {
		viewingId: null,
		viewingDiff: null,
		currentRevisionId: "rev-3",
		liveRevisionId: "rev-2",
		fields: { title: { kind: "string", label: "Title" } },
		rowToFocus: null,
		clearRowToFocus: vi.fn(),
		listLimit: REVISION_LIST_LIMIT,
		showOlderVersions: vi.fn(),
		view: vi.fn(),
		exit: vi.fn(),
		goToChange: vi.fn(),
		...overrides,
	};
}

function makeDiff(changes: ChangeItem[]): RevisionDiff {
	return { hasPrevious: true, fields: [], slug: null, changes };
}

function renderHistory(view: RevisionViewContextValue | null) {
	const history = <RevisionHistory collection="posts" entryId="entry-1" />;
	return render(
		view ? <RevisionViewProvider value={view}>{history}</RevisionViewProvider> : history,
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	mockFetchRevisions.mockResolvedValue(threeVersions);
});

describe("RevisionHistory", () => {
	it.each(["", "not a date", "0000-00-00 00:00:00", undefined])(
		"keeps revisions usable when a timestamp is %s",
		async (createdAt) => {
			mockFetchRevisions.mockResolvedValue({
				items: [makeRevision({ id: "rev-bad", createdAt }), ...threeVersions.items],
				total: 4,
			});
			const view = makeView();
			const screen = await renderHistory(view);

			await expect.element(screen.getByRole("button", { name: MAYA_ROW })).toBeVisible();
			const row = document.querySelector<HTMLElement>('[data-revision-id="rev-bad"]')!;
			expect(row).not.toBeNull();
			const time = row.querySelector("time")!;
			expect(time.textContent).toBe("");
			expect(time.hasAttribute("datetime")).toBe(false);
			expect(row.querySelector(".sr-only")?.textContent).not.toContain(", ,");
			expect(
				document.querySelector('[data-revision-id="rev-3"] time')?.getAttribute("datetime"),
			).toBe(new Date(threeVersions.items[0]!.createdAt.replace(" ", "T") + "Z").toISOString());
			row.click();
			expect(view.view).toHaveBeenCalledWith("rev-bad", { opener: row });
		},
	);

	it("reads the versions only while its tab is open", async () => {
		const queryClient = new QueryClient();
		const panel = (tab: EditorTabId) => (
			<QueryClientProvider client={queryClient}>
				<ContentSettingsSections layout={EMPTY_LIST_LAYOUT} tab={tab} onTabSelect={() => {}}>
					<ContentSettingsSection id="publish">Publish</ContentSettingsSection>
					<ContentSettingsSection id="revisions">
						<RevisionHistory collection="posts" entryId="entry-1" />
					</ContentSettingsSection>
				</ContentSettingsSections>
			</QueryClientProvider>
		);
		const screen = await render(panel("revisions"));
		await expect.element(screen.getByText("Maya Chen", { exact: true })).toBeVisible();
		expect(mockFetchRevisions).toHaveBeenCalledOnce();

		await screen.rerender(panel("details"));
		await queryClient.invalidateQueries({ queryKey: ["revisions"] });
		expect(mockFetchRevisions).toHaveBeenCalledOnce();

		await screen.rerender(panel("revisions"));
		await vi.waitFor(() => expect(mockFetchRevisions).toHaveBeenCalledTimes(2));
	});

	it("groups versions by local day with their status and author", async () => {
		const screen = await renderHistory(makeView());

		const today = screen.getByRole("list", { name: "Today" });
		const yesterday = screen.getByRole("list", { name: "Yesterday" });
		await expect.element(today.getByRole("button", { name: MAYA_ROW })).toBeInTheDocument();
		await expect.element(yesterday.getByRole("button", { name: SAM_ROW })).toBeInTheDocument();
		await expect.element(yesterday.getByRole("button", { name: UNKNOWN_ROW })).toBeInTheDocument();
		await expect.element(screen.getByText("Current version", { exact: true })).toBeVisible();
		await expect.element(screen.getByText("Published", { exact: true })).toBeVisible();
	});

	it("says which version a restored copy came from", async () => {
		mockFetchRevisions.mockResolvedValue({
			items: [
				makeRevision({ id: "rev-3", data: { title: "First draft" } }),
				makeRevision({ id: "rev-2", data: { title: "Second draft" } }),
				makeRevision({
					id: "rev-1",
					data: { title: "First draft" },
					createdAt: localTimestamp(1, 10, 0),
				}),
			],
			total: 3,
		});
		const screen = await renderHistory(makeView({ liveRevisionId: null }));

		await expect
			.element(
				screen.getByRole("button", {
					name: /^Today, 12:00\sPM, Current version, Maya Chen, Restored from \u2068Yesterday, 10:00\sAM\u2069$/,
				}),
			)
			.toBeInTheDocument();
		expect(screen.getByText(/^Restored from/).elements()).toHaveLength(1);
	});

	it("doesn't repeat which version a restored copy came from in its changes", async () => {
		mockFetchRevisions.mockResolvedValue({
			items: [
				makeRevision({ id: "rev-3", data: { title: "First draft" } }),
				makeRevision({ id: "rev-2", data: { title: "Second draft" } }),
				makeRevision({
					id: "rev-1",
					data: { title: "First draft" },
					createdAt: localTimestamp(1, 10, 0),
				}),
			],
			total: 3,
		});
		const screen = await renderHistory(
			makeView({
				liveRevisionId: null,
				viewingId: "rev-3",
				viewingDiff: makeDiff([
					{ kind: "restored", revisionId: "rev-1" },
					{ kind: "title", field: { slug: "title", label: "Title" }, target: "f-title" },
				]),
			}),
		);

		const changes = screen.getByRole("list", { name: "Changes in this version" });
		await expect.element(changes.getByRole("button", { name: "Changed the title" })).toBeVisible();
		expect(changes.getByRole("listitem").elements()).toHaveLength(1);
		expect(screen.getByText(/^Restored from/).elements()).toHaveLength(1);
	});

	it("moves focus from the version that was restored to the new current one", async () => {
		const history = <RevisionHistory collection="posts" entryId="entry-1" />;
		const screen = await renderHistory(makeView());
		const sam = screen.getByRole("button", { name: SAM_ROW });
		await expect.element(sam).toBeInTheDocument();
		sam.element().focus();

		const clearRowToFocus = vi.fn();
		const rowToFocus = { revisionId: "rev-3", opener: sam.element() as HTMLElement };
		await screen.rerender(
			<RevisionViewProvider value={makeView({ rowToFocus, clearRowToFocus })}>
				{history}
			</RevisionViewProvider>,
		);
		await expect.element(screen.getByRole("button", { name: MAYA_ROW })).toHaveFocus();
		expect(clearRowToFocus).toHaveBeenCalled();
	});

	it("leaves focus where the writer moved it after the restore", async () => {
		const history = <RevisionHistory collection="posts" entryId="entry-1" />;
		const screen = await renderHistory(makeView());
		const sam = screen.getByRole("button", { name: SAM_ROW });
		const unknown = screen.getByRole("button", { name: UNKNOWN_ROW });
		await expect.element(unknown).toBeInTheDocument();
		unknown.element().focus();

		const clearRowToFocus = vi.fn();
		const rowToFocus = { revisionId: "rev-3", opener: sam.element() as HTMLElement };
		await screen.rerender(
			<RevisionViewProvider value={makeView({ rowToFocus, clearRowToFocus })}>
				{history}
			</RevisionViewProvider>,
		);
		await vi.waitFor(() => expect(clearRowToFocus).toHaveBeenCalled());
		await expect.element(unknown).toHaveFocus();
	});

	it("names an account without a display name differently from a missing author", async () => {
		mockFetchRevisions.mockResolvedValue({
			items: [
				makeRevision({ id: "rev-2", authorId: "u-anon", author: { id: "u-anon", name: null } }),
				makeRevision({ id: "rev-1", authorId: null, author: null }),
			],
			total: 2,
		});
		const screen = await renderHistory(makeView({ currentRevisionId: null, liveRevisionId: null }));

		await expect
			.element(screen.getByRole("button", { name: /, Unnamed user$/ }))
			.toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: /, Unknown author$/ }))
			.toBeInTheDocument();
	});

	it("gives each author their avatar's colour and an unknown author the neutral one", async () => {
		const screen = await renderHistory(makeView());
		const colorOf = async (name: RegExp) => {
			const row = screen.getByRole("button", { name });
			await expect.element(row).toBeInTheDocument();
			return row.element().querySelector("[data-author-color]")?.getAttribute("data-author-color");
		};

		expect(await colorOf(MAYA_ROW)).toBe(paletteOf("u-maya"));
		expect(await colorOf(SAM_ROW)).toBe(paletteOf("u-sam"));
		expect(await colorOf(UNKNOWN_ROW)).toBe("neutral");
	});

	it("names everyone who edited a version, counting deleted accounts among the others", async () => {
		const ana = { id: "u-ana", name: "Ana Lima" };
		const sam = { id: "u-sam", name: "Sam Okafor" };
		const maya = { id: "u-maya", name: "Maya Chen" };
		const lee = { id: "u-lee", name: "Lee Park" };
		mockFetchRevisions.mockResolvedValue({
			items: [
				makeRevision({ id: "rev-7", editedBy: [maya] }),
				makeRevision({ id: "rev-6", editedBy: [sam, maya] }),
				makeRevision({ id: "rev-5", editedBy: [ana, sam, maya] }),
				makeRevision({ id: "rev-4", editedBy: [ana, sam, maya, lee] }),
				makeRevision({ id: "rev-3", editedBy: [sam, null, maya, null] }),
				makeRevision({ id: "rev-2", editedBy: [null, sam] }),
				makeRevision({ id: "rev-1", editedBy: [null, null] }),
			],
			total: 7,
		});
		const screen = await renderHistory(makeView({ currentRevisionId: null, liveRevisionId: null }));

		const named = [
			"Maya Chen",
			`${isolated("Sam Okafor")} and ${isolated("Maya Chen")}`,
			`${isolated("Ana Lima")}, ${isolated("Sam Okafor")}, and 1 other person`,
			`${isolated("Ana Lima")}, ${isolated("Sam Okafor")}, and 2 other people`,
			`${isolated("Sam Okafor")}, ${isolated("Maya Chen")}, and 2 other people`,
			`${isolated("Sam Okafor")} and 1 other person`,
			"Unknown author",
		];
		for (const people of named) {
			const row = screen.getByRole("button", {
				name: new RegExp(`^Today, 12:00\\sPM, ${people}$`),
			});
			await expect.element(row).toBeInTheDocument();
			await expect.element(row.getByText(people, { exact: true })).toBeVisible();
		}
	});

	it("marks a version that names several people in the neutral colour", async () => {
		const sam = { id: "u-sam", name: "Sam Okafor" };
		const maya = { id: "u-maya", name: "Maya Chen" };
		mockFetchRevisions.mockResolvedValue({
			items: [
				makeRevision({ id: "rev-4", authorId: "u-sam", author: sam, editedBy: [sam, maya] }),
				makeRevision({ id: "rev-3", authorId: "u-sam", author: sam, editedBy: [sam, null] }),
				makeRevision({ id: "rev-2", authorId: "u-sam", author: sam, editedBy: [sam] }),
				makeRevision({ id: "rev-1", authorId: "u-maya", author: maya, editedBy: null }),
			],
			total: 4,
		});
		const screen = await renderHistory(makeView({ currentRevisionId: null, liveRevisionId: null }));

		const rows = screen.getByRole("list", { name: "Today" }).getByRole("button");
		await expect.poll(() => rows.elements().length).toBe(4);
		const [both, samAndDeleted, samAlone, mayaAlone] = rows
			.elements()
			.map((row) => row.querySelector("[data-author-color]")?.getAttribute("data-author-color"));
		expect(both).toBe("neutral");
		expect(samAndDeleted).toBe("neutral");
		expect(samAlone).toBe(paletteOf(sam.id));
		expect(mayaAlone).toBe(paletteOf(maya.id));
	});

	it("shows a version in the canvas when its row is clicked", async () => {
		const view = makeView();
		const screen = await renderHistory(view);

		const row = screen.getByRole("button", { name: SAM_ROW });
		await row.click();

		expect(view.view).toHaveBeenCalledWith("rev-2", { opener: row.element() });
	});

	it("marks the version being shown", async () => {
		const view = makeView({ viewingId: "rev-2", viewingDiff: makeDiff([{ kind: "noChanges" }]) });
		const screen = await renderHistory(view);

		await expect
			.element(screen.getByRole("button", { name: SAM_ROW }))
			.toHaveAttribute("aria-current", "true");
		await expect
			.element(screen.getByRole("button", { name: MAYA_ROW }))
			.not.toHaveAttribute("aria-current");
	});

	it("lists what changed in the version being viewed and jumps to a change", async () => {
		const view = makeView({
			viewingId: "rev-2",
			viewingDiff: makeDiff([
				{ kind: "restored", revisionId: "rev-1" },
				{ kind: "title", field: { slug: "title", label: "Title" }, target: "f-title" },
				{ kind: "slug", after: "hello-world" },
			]),
		});
		const screen = await renderHistory(view);

		const changes = screen.getByRole("list", { name: "Changes in this version" });
		await expect.element(changes.getByText(RESTORED_FROM_YESTERDAY)).toBeInTheDocument();
		await expect.element(changes.getByText("Changed the slug to", { exact: false })).toBeVisible();
		expect(changes.getByRole("button").elements()).toHaveLength(1);

		await changes.getByRole("button", { name: "Changed the title" }).click();
		expect(view.goToChange).toHaveBeenCalledWith("f-title");
	});

	it("keeps a picked version under the pointer when the changes listed above it close", async () => {
		const changes = ["A", "B", "C", "D", "E"].map((label): ChangeItem => ({
			kind: "field",
			field: { slug: label.toLowerCase(), label: `Field ${label}` },
			target: `f-${label}`,
		}));
		function Picking() {
			const [viewingId, setViewingId] = React.useState("rev-3");
			const view = makeView({
				viewingId,
				viewingDiff: makeDiff(viewingId === "rev-3" ? changes : []),
				view: (revisionId) => setViewingId(revisionId),
			});
			return (
				<div data-testid="scroller" style={{ height: 240, overflowY: "auto" }}>
					<RevisionViewProvider value={view}>
						<RevisionHistory collection="posts" entryId="entry-1" />
					</RevisionViewProvider>
					<div style={{ height: 1000 }} />
				</div>
			);
		}
		const screen = await render(<Picking />);
		await expect.element(screen.getByText("Field E", { exact: false })).toBeVisible();

		const scroller = screen.getByTestId("scroller").element();
		const row = screen.getByRole("button", { name: UNKNOWN_ROW });
		scroller.scrollTop = 200;
		const top = row.element().getBoundingClientRect().top;
		await row.click();

		await expect.element(screen.getByText("Field E", { exact: false })).not.toBeInTheDocument();
		expect(row.element().getBoundingClientRect().top).toBe(top);
	});

	it("shows five changes, then reveals the rest and focuses the first new one", async () => {
		const fields = ["A", "B", "C", "D", "E", "F", "G"].map((label): ChangeItem => ({
			kind: "field",
			field: { slug: label.toLowerCase(), label: `Field ${label}` },
			target: `f-${label}`,
		}));
		const screen = await renderHistory(
			makeView({ viewingId: "rev-3", viewingDiff: makeDiff(fields) }),
		);

		const changes = screen.getByRole("list", { name: "Changes in this version" });
		await expect.element(changes.getByText("Field E", { exact: false })).toBeInTheDocument();
		await expect.element(changes.getByText("Field F", { exact: false })).not.toBeInTheDocument();

		await changes.getByRole("button", { name: "Show 2 more" }).click();

		const fieldF = changes.getByRole("button", { name: "Field F" });
		await expect.element(fieldF).toHaveFocus();
		await expect.element(changes.getByText("Field G", { exact: false })).toBeInTheDocument();
		await expect
			.element(changes.getByRole("button", { name: "Show 2 more" }))
			.not.toBeInTheDocument();
	});

	it("offers older versions when the list holds back some", async () => {
		const items = Array.from({ length: 21 }, (_, index) =>
			makeRevision({ id: `rev-${30 - index}`, createdAt: localTimestamp(0, 12, 0) }),
		);
		mockFetchRevisions.mockResolvedValue({ items, total: 30 });
		const view = makeView({ currentRevisionId: "rev-30" });
		const screen = await renderHistory(view);

		const rows = screen.getByRole("list", { name: "Today" }).getByRole("button");
		await expect.poll(() => rows.elements().length).toBe(20);

		await screen.getByRole("button", { name: "Show older versions" }).click();
		expect(view.showOlderVersions).toHaveBeenCalledOnce();
	});

	it("asks for every version and stops offering older ones once they are requested", async () => {
		const items = Array.from({ length: 21 }, (_, index) =>
			makeRevision({ id: `rev-${30 - index}` }),
		);
		mockFetchRevisions.mockResolvedValue({ items, total: 30 });
		const screen = await renderHistory(makeView({ listLimit: REVISION_LIST_LIMIT_ALL }));

		await expect.element(screen.getByRole("list", { name: "Today" })).toBeInTheDocument();
		expect(mockFetchRevisions).toHaveBeenCalledWith(
			"posts",
			"entry-1",
			expect.objectContaining({ limit: REVISION_LIST_LIMIT_ALL }),
		);
		await expect
			.element(screen.getByRole("button", { name: "Show older versions" }))
			.not.toBeInTheDocument();
	});

	it("lists versions without buttons outside the content editor", async () => {
		const screen = await renderHistory(null);

		await expect.element(screen.getByText("Maya Chen", { exact: true })).toBeVisible();
		expect(screen.getByRole("button").query()).toBeNull();
	});

	it("says so when there are no versions yet", async () => {
		mockFetchRevisions.mockResolvedValue({ items: [], total: 0 });
		const screen = await renderHistory(makeView());

		await expect.element(screen.getByText(/^Versions show up here/)).toBeVisible();
	});

	it("offers to try again when the versions can't be loaded", async () => {
		mockFetchRevisions.mockRejectedValueOnce(new Error("Network error"));
		const screen = await renderHistory(makeView());

		await expect.element(screen.getByText("Couldn't load versions")).toBeVisible();
		await screen.getByRole("button", { name: "Try again" }).click();

		await expect.element(screen.getByRole("button", { name: MAYA_ROW })).toBeInTheDocument();
	});
});

/** A name in a sentence that names several people, isolated from the text around it. */
function isolated(name: string): string {
	return `\u2068${name}\u2069`;
}
