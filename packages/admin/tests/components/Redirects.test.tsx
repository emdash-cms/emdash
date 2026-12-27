import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { ApiResponseError, fetchManifest } from "../../src/lib/api/client.js";
import type { AdminManifest } from "../../src/lib/api/client.js";
import type { NotFoundSummary, Redirect } from "../../src/lib/api/redirects.js";
import { pressOutside } from "../utils/mouse.ts";
import { render as renderWithProviders } from "../utils/render.tsx";

vi.mock("../../src/lib/api/client.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/lib/api/client.js")>()),
	fetchManifest: vi.fn(),
}));

vi.mock("../../src/lib/api/redirects.js", () => ({
	createRedirect: vi.fn(),
	deleteRedirect: vi.fn(),
	fetch404Summary: vi.fn(),
	fetchRedirects: vi.fn(),
	updateRedirect: vi.fn(),
}));

import { Redirects } from "../../src/components/Redirects.js";
import {
	createRedirect,
	deleteRedirect,
	fetch404Summary,
	fetchRedirects,
	updateRedirect,
} from "../../src/lib/api/redirects.js";

const TAKEN_SOURCE = "Another redirect already uses this source path. Enter a different one.";
const TRANSLATED_REDIRECT_SOURCE_REGEX = /転送元/;

function render(ui: React.ReactElement) {
	return renderWithProviders(ui, {
		wrapper: ({ children }: { children: React.ReactNode }) => <Toasty>{children}</Toasty>,
	});
}

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	let reject: (reason: unknown) => void = () => {};
	const promise = new Promise<T>((settle, fail) => {
		resolve = settle;
		reject = fail;
	});
	return { promise, resolve, reject };
}

async function openNewRedirect(screen: Awaited<ReturnType<typeof render>>) {
	await expect.element(screen.getByText("/source-1", { exact: true })).toBeInTheDocument();
	await screen.getByRole("button", { name: "New Redirect" }).click();
	const dialog = screen.getByRole("dialog", { name: "New Redirect" });
	await expect.element(dialog).toBeVisible();
	return dialog;
}

function makeRedirect(index: number): Redirect {
	return {
		id: `redirect-${index}`,
		source: `/source-${index}`,
		destination: `/destination-${index}`,
		type: 301,
		isPattern: false,
		enabled: true,
		hits: 0,
		lastHitAt: null,
		groupName: null,
		auto: false,
		createdAt: "2026-08-10T00:00:00.000Z",
		updatedAt: "2026-08-10T00:00:00.000Z",
	};
}

const missingPage: NotFoundSummary = {
	path: "/missing-page",
	count: 2,
	lastSeen: "2026-10-29T10:00:00.000Z",
	topReferrer: null,
};

function makeManifest(overrides: Partial<AdminManifest> = {}): AdminManifest {
	return {
		version: "1.0.0",
		hash: "manifest-hash",
		authMode: "passkey",
		collections: {},
		plugins: {},
		taxonomies: [],
		...overrides,
	};
}

async function renderNotFoundTab(item: NotFoundSummary = missingPage) {
	vi.mocked(fetch404Summary).mockResolvedValue([item]);
	const screen = await render(<Redirects />);
	await screen.getByRole("tab", { name: "404 Errors" }).click();
	return screen;
}

describe("Redirects", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(fetch404Summary).mockResolvedValue([]);
		vi.mocked(fetchManifest).mockResolvedValue(makeManifest({ notFoundLog: true }));
		vi.mocked(updateRedirect).mockResolvedValue(makeRedirect(1));
		vi.mocked(deleteRedirect).mockResolvedValue(undefined);
		vi.mocked(fetchRedirects).mockImplementation(async ({ cursor } = {}) => {
			if (cursor === "page-2") {
				return { items: [makeRedirect(101)] };
			}

			return {
				items: Array.from({ length: 100 }, (_, index) => makeRedirect(index + 1)),
				nextCursor: "page-2",
			};
		});
	});

	it("translates the redirect Source header separately from other Source labels", async () => {
		const genericSource = msg`Source`;
		const redirectSource = msg({ message: "Source", context: "redirect source" });
		i18n.loadAndActivate({
			locale: "ja",
			messages: { [genericSource.id]: "ソース", [redirectSource.id]: "転送元" },
		});
		try {
			const screen = await render(<Redirects />);
			await expect
				.element(screen.getByRole("columnheader", { name: TRANSLATED_REDIRECT_SOURCE_REGEX }))
				.toBeInTheDocument();
		} finally {
			i18n.loadAndActivate({ locale: "en", messages: {} });
		}
	});

	it("loads redirects beyond the first page", async () => {
		const screen = await render(<Redirects />);

		await expect.element(screen.getByText("/source-100")).toBeInTheDocument();
		await screen.getByRole("button", { name: "Load more" }).click();

		await expect.element(screen.getByText("/source-101")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Load more" }).query()).toBeNull();
		expect(fetchRedirects).toHaveBeenLastCalledWith(
			expect.objectContaining({ cursor: "page-2", limit: 100 }),
		);
	});

	it("restarts pagination after a redirect mutation", async () => {
		const screen = await render(<Redirects />);

		await expect.element(screen.getByText("/source-100")).toBeInTheDocument();
		await screen.getByRole("button", { name: "Load more" }).click();
		await expect.element(screen.getByText("/source-101")).toBeInTheDocument();

		await screen.getByRole("switch", { name: "Disable redirect" }).first().click();

		await expect.element(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
		expect(screen.getByText("/source-101").query()).toBeNull();
	});

	it("loads the next page after the reload when Load more is pressed while the list reloads", async () => {
		let redirects = Array.from({ length: 102 }, (_, index) => makeRedirect(index + 1));
		let reloaded: Promise<void> = Promise.resolve();
		let finishReload: () => void = () => {};
		vi.mocked(fetchRedirects).mockImplementation(async ({ cursor } = {}) => {
			await reloaded;
			const start = cursor === "page-2" ? 100 : 0;
			return {
				items: redirects.slice(start, start + 100),
				nextCursor: start === 0 && redirects.length > 100 ? "page-2" : undefined,
			};
		});
		vi.mocked(deleteRedirect).mockImplementation(async (id) => {
			redirects = redirects.filter((redirect) => redirect.id !== id);
			reloaded = new Promise((resolve) => {
				finishReload = () => resolve();
			});
		});
		const screen = await render(<Redirects />);
		const loadMore = screen.getByRole("button", { name: "Load more" });
		await loadMore.click();
		await expect.element(screen.getByText("/source-101")).toBeInTheDocument();
		await screen
			.getByRole("button", { name: "Actions for redirect /source-2", exact: true })
			.click();
		await screen.getByRole("menuitem", { name: "Delete redirect /source-2", exact: true }).click();
		const dialog = screen.getByRole("dialog", { name: "Delete Redirect?" });
		dialog.getByRole("button", { name: "Delete", exact: true }).element().click();
		await expect.element(dialog).not.toBeInTheDocument();

		loadMore.element().click();
		finishReload();

		await expect.element(screen.getByText("/source-102")).toBeInTheDocument();
		expect(screen.getByText("/source-2", { exact: true }).query()).toBeNull();
	});

	it("edits a redirect from its source", async () => {
		const screen = await render(<Redirects />);
		const source = screen.getByRole("button", { name: "Edit redirect /source-2", exact: true });

		await expect.element(source).toHaveTextContent("/source-2");
		await source.click();

		const dialog = screen.getByRole("dialog", { name: "Edit Redirect" });
		await expect
			.element(dialog.getByRole("textbox", { name: "Source path" }))
			.toHaveValue("/source-2");
		await dialog.getByRole("textbox", { name: "Destination path" }).fill("/moved");
		// Direct DOM clicks bypass Base UI's inert overlay, which covers the unstyled dialog.
		dialog.getByRole("button", { name: "Save" }).element().click();

		await expect.element(dialog).not.toBeInTheDocument();
		expect(updateRedirect).toHaveBeenCalledWith(
			"redirect-2",
			expect.objectContaining({ source: "/source-2", destination: "/moved" }),
		);
	});

	it("deletes a redirect from its menu after confirming", async () => {
		vi.mocked(deleteRedirect).mockResolvedValue(undefined);
		const screen = await render(<Redirects />);

		await screen
			.getByRole("button", { name: "Actions for redirect /source-2", exact: true })
			.click();
		await screen.getByRole("menuitem", { name: "Delete redirect /source-2", exact: true }).click();

		const dialog = screen.getByRole("dialog", { name: "Delete Redirect?" });
		await expect.element(dialog).toBeVisible();
		expect(deleteRedirect).not.toHaveBeenCalled();
		dialog.getByRole("button", { name: "Delete", exact: true }).element().click();

		await expect.element(dialog).not.toBeInTheDocument();
		expect(deleteRedirect).toHaveBeenCalledExactlyOnceWith("redirect-2");
	});

	it("moves focus to the next redirect's menu once a redirect deleted from the keyboard leaves", async () => {
		let redirects = [makeRedirect(1), makeRedirect(2), makeRedirect(3)];
		vi.mocked(fetchRedirects).mockImplementation(async () => ({ items: redirects }));
		vi.mocked(deleteRedirect).mockImplementation(async (id) => {
			redirects = redirects.filter((redirect) => redirect.id !== id);
		});
		const screen = await render(<Redirects />);
		const actions = (source: string) =>
			screen.getByRole("button", { name: `Actions for redirect ${source}`, exact: true });
		await userEvent.hover(document.body);
		await expect.element(actions("/source-2")).toBeInTheDocument();
		actions("/source-2").element().focus();
		await userEvent.keyboard("{Enter}");
		await expect.element(screen.getByRole("menuitem").first()).toHaveFocus();
		await userEvent.keyboard("{End}{Enter}");
		const dialog = screen.getByRole("dialog", { name: "Delete Redirect?" });
		await expect.element(dialog).toBeVisible();
		dialog.getByRole("button", { name: "Delete", exact: true }).element().focus();

		await userEvent.keyboard("{Enter}");

		await expect.element(actions("/source-2")).not.toBeInTheDocument();
		await expect.element(actions("/source-3")).toHaveFocus();
	});

	it("keeps focus on a redirect's switch while the list reloads after a toggle", async () => {
		let enabled = true;
		vi.mocked(fetchRedirects).mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			return { items: [{ ...makeRedirect(1), enabled }, makeRedirect(2)] };
		});
		vi.mocked(updateRedirect).mockImplementation(async (_id, input) => {
			enabled = input.enabled ?? enabled;
			return { ...makeRedirect(1), enabled };
		});
		const screen = await render(<Redirects />);
		const toggle = screen.getByRole("switch", { name: "Disable redirect" }).first();
		await expect.element(toggle).toBeInTheDocument();
		toggle.element().focus();

		await userEvent.keyboard(" ");

		await expect.element(screen.getByRole("switch", { name: "Enable redirect" })).toHaveFocus();
		expect(fetchRedirects).toHaveBeenCalledTimes(2);
	});

	it("moves focus to the last redirect's menu when a toggled redirect leaves with its page", async () => {
		const screen = await render(<Redirects />);
		await expect.element(screen.getByText("/source-100")).toBeInTheDocument();
		await screen.getByRole("button", { name: "Load more" }).click();
		const toggle = screen.getByRole("switch", {
			name: "Disable redirect /source-101",
			exact: true,
		});
		await expect.element(toggle).toBeInTheDocument();
		toggle.element().focus();

		await userEvent.keyboard(" ");

		await expect.element(toggle).not.toBeInTheDocument();
		await expect
			.element(
				screen.getByRole("button", { name: "Actions for redirect /source-100", exact: true }),
			)
			.toHaveFocus();
	});

	it("shows a redirect's loop warning, automatic badge, and disabled state on its own row", async () => {
		vi.mocked(fetchRedirects).mockResolvedValue({
			items: [
				makeRedirect(1),
				{ ...makeRedirect(2), auto: true },
				{ ...makeRedirect(3), enabled: false },
			],
			loopRedirectIds: ["redirect-1"],
		});
		const screen = await render(<Redirects />);
		const row = (source: string) =>
			screen.getByRole("row").filter({
				has: page.getByRole("button", { name: `Edit redirect ${source}`, exact: true }),
			});

		await expect
			.element(row("/source-1").getByRole("img", { name: "Part of a redirect loop" }))
			.toBeVisible();
		await expect.element(row("/source-2").getByText("auto", { exact: true })).toBeVisible();
		await expect
			.element(row("/source-3").getByRole("switch", { name: "Enable redirect" }))
			.not.toBeChecked();
		await expect
			.element(row("/source-1").getByRole("switch", { name: "Disable redirect" }))
			.toBeChecked();
		expect(screen.getByRole("img", { name: "Part of a redirect loop" }).elements()).toHaveLength(1);
		expect(screen.getByText("auto", { exact: true }).elements()).toHaveLength(1);
	});

	it("opens a new redirect for a 404 path", async () => {
		const screen = await renderNotFoundTab();
		await screen
			.getByRole("button", { name: "Create redirect for /missing-page", exact: true })
			.click();

		const dialog = screen.getByRole("dialog", { name: "New Redirect" });
		await expect
			.element(dialog.getByRole("textbox", { name: "Source path" }))
			.toHaveValue("/missing-page");
	});

	it("opens a new redirect for a 404 path that looks like a pattern as a literal source", async () => {
		const screen = await renderNotFoundTab({ ...missingPage, path: "/posts/[...rest]" });
		await screen
			.getByRole("button", { name: "Create redirect for /posts/[...rest]", exact: true })
			.click();

		const dialog = screen.getByRole("dialog", { name: "New Redirect" });
		await expect
			.element(dialog.getByRole("textbox", { name: "Source path" }))
			.toHaveValue("/posts/%5B...rest%5D");
	});

	it("describes what marking a 404 path as gone does", async () => {
		const screen = await renderNotFoundTab();

		await expect
			.element(
				screen.getByRole("button", { name: "Mark /missing-page as Gone (410)", exact: true }),
			)
			.toHaveAccessibleDescription(
				"Mark as Gone (410) — tells search engines it was permanently deleted",
			);
	});

	it("marks a 404 path as gone with a 410 rule and no destination", async () => {
		vi.mocked(createRedirect).mockResolvedValue({
			...makeRedirect(1),
			source: missingPage.path,
			destination: "",
			type: 410,
		});
		const screen = await renderNotFoundTab();
		await screen
			.getByRole("button", { name: "Mark /missing-page as Gone (410)", exact: true })
			.click();

		await vi.waitFor(() =>
			expect(createRedirect).toHaveBeenCalledExactlyOnceWith({
				source: "/missing-page",
				destination: "",
				type: 410,
				enabled: true,
			}),
		);
	});

	it("marks a 404 path that looks like a pattern as gone for that path only", async () => {
		vi.mocked(createRedirect).mockResolvedValue({
			...makeRedirect(1),
			source: "/posts/%5Bslug%5D",
			destination: "",
			type: 410,
		});
		const screen = await renderNotFoundTab({ ...missingPage, path: "/posts/[slug]" });
		await screen
			.getByRole("button", { name: "Mark /posts/[slug] as Gone (410)", exact: true })
			.click();

		await vi.waitFor(() =>
			expect(createRedirect).toHaveBeenCalledExactlyOnceWith({
				source: "/posts/%5Bslug%5D",
				destination: "",
				type: 410,
				enabled: true,
			}),
		);
	});

	it("says 404 logging is off and still lists logged paths when the manifest reports it off", async () => {
		vi.mocked(fetchManifest).mockResolvedValue(makeManifest({ notFoundLog: false }));
		const screen = await renderNotFoundTab();

		await expect.element(screen.getByText("404 logging is turned off")).toBeInTheDocument();
		await expect
			.element(screen.getByText("notFoundLog: false", { exact: true }))
			.toBeInTheDocument();
		await expect.element(screen.getByText("/missing-page", { exact: true })).toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: "Create redirect for /missing-page" }))
			.toBeInTheDocument();
	});

	it("shows no logging notice when the 404 log is on", async () => {
		const screen = await renderNotFoundTab();

		await expect.element(screen.getByText("/missing-page", { exact: true })).toBeInTheDocument();
		expect(fetchManifest).toHaveBeenCalled();
		expect(screen.getByText("404 logging is turned off").query()).toBeNull();
	});

	it("uses accessible tabs to switch between redirects and 404 errors", async () => {
		const screen = await render(<Redirects />);

		const redirectsTab = screen.getByRole("tab", { name: /^Redirects/ });
		const notFoundTab = screen.getByRole("tab", { name: "404 Errors" });
		const search = screen.getByRole("searchbox", { name: "Search source or destination..." });
		const redirectsIcon = redirectsTab.element().querySelector("svg")!;
		const notFoundIcon = notFoundTab.element().querySelector("svg")!;
		const redirectsPath = redirectsIcon.querySelector("path")!.getAttribute("d");
		const notFoundPath = notFoundIcon.querySelector("path")!.getAttribute("d");

		await expect.element(redirectsTab).toHaveAttribute("aria-selected", "true");
		expect(redirectsIcon).toHaveAttribute("aria-hidden", "true");
		expect(notFoundIcon).toHaveAttribute("aria-hidden", "true");
		await expect.element(search).toBeInTheDocument();
		await notFoundTab.click();

		await expect.element(notFoundTab).toHaveAttribute("aria-selected", "true");
		expect(redirectsTab.element().querySelector("svg path")!.getAttribute("d")).not.toBe(
			redirectsPath,
		);
		expect(notFoundTab.element().querySelector("svg path")!.getAttribute("d")).not.toBe(
			notFoundPath,
		);
		await expect.element(screen.getByText("No 404 errors recorded yet.")).toBeInTheDocument();
		expect(search.query()).toBeNull();
	});

	it("points at each missing or invalid path when submitted, and sends nothing", async () => {
		vi.mocked(createRedirect).mockResolvedValue(makeRedirect(200));
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);
		const source = dialog.getByRole("textbox", { name: "Source path" });
		const destination = dialog.getByRole("textbox", { name: "Destination path" });
		const create = dialog.getByRole("button", { name: "Create" });
		expect(dialog.getByText("Enter a source path.").query()).toBeNull();

		await create.click();
		await expect.element(dialog.getByText("Enter a source path.")).toBeVisible();
		await expect.element(dialog.getByText("Enter a destination path.")).toBeVisible();
		await expect.element(source).toHaveAttribute("aria-invalid", "true");
		await expect.element(destination).toHaveAttribute("aria-invalid", "true");
		await expect.element(source).toHaveFocus();

		await source.fill("old-page");
		await destination.fill("/new-page");
		await expect.element(dialog.getByText("Enter a destination path.")).not.toBeInTheDocument();
		await create.click();
		await expect
			.element(dialog.getByText("Enter a path that starts with a single /."))
			.toBeVisible();
		await expect.element(source).toHaveFocus();

		await source.fill("/new-page");
		await create.click();
		await expect
			.element(dialog.getByText("Enter a destination different from the source."))
			.toBeVisible();
		await expect.element(source).not.toHaveAttribute("aria-invalid");
		await expect.element(destination).toHaveFocus();
		expect(createRedirect).not.toHaveBeenCalled();

		await source.fill("/old-page");
		await create.click();
		await vi.waitFor(() =>
			expect(createRedirect).toHaveBeenCalledWith(
				expect.objectContaining({ source: "/old-page", destination: "/new-page" }),
			),
		);
	});

	it("shows a source another redirect uses on the source field", async () => {
		vi.mocked(createRedirect).mockRejectedValue(
			new ApiResponseError(409, "CONFLICT", 'A redirect from "/source-1" already exists'),
		);
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);
		const source = dialog.getByRole("textbox", { name: "Source path" });

		await source.fill("/source-1");
		await dialog.getByRole("textbox", { name: "Destination path" }).fill("/elsewhere");
		await dialog.getByRole("button", { name: "Create" }).click();

		await expect.element(dialog.getByText(TAKEN_SOURCE)).toBeVisible();
		await expect.element(source).toHaveAttribute("aria-invalid", "true");
		await expect.element(source).toHaveFocus();
		expect(dialog.getByText('A redirect from "/source-1" already exists').query()).toBeNull();

		await source.fill("/source-1b");
		await expect.element(dialog.getByText(TAKEN_SOURCE)).not.toBeInTheDocument();
	});

	it("reports a refused source in the banner when the source changed during the save", async () => {
		const created = deferred<Redirect>();
		vi.mocked(createRedirect).mockReturnValue(created.promise);
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);
		const source = dialog.getByRole("textbox", { name: "Source path" });

		await source.fill("/source-1");
		await dialog.getByRole("textbox", { name: "Destination path" }).fill("/elsewhere");
		await dialog.getByRole("button", { name: "Create" }).click();
		await expect.element(dialog.getByRole("button", { name: "Creating..." })).toBeVisible();
		await source.fill("/source-2");
		created.reject(
			new ApiResponseError(409, "CONFLICT", 'A redirect from "/source-1" already exists'),
		);

		await expect
			.element(dialog.getByText('A redirect from "/source-1" already exists'))
			.toBeVisible();
		await expect.element(source).not.toHaveAttribute("aria-invalid");
	});

	it("saves once on a double click, and refuses to close while saving", async () => {
		const created = deferred<Redirect>();
		vi.mocked(createRedirect).mockReturnValue(created.promise);
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);
		await dialog.getByRole("textbox", { name: "Source path" }).fill("/old-page");
		await dialog.getByRole("textbox", { name: "Destination path" }).fill("/new-page");

		await dialog.getByRole("button", { name: "Create" }).dblClick();
		await expect.element(dialog.getByRole("button", { name: "Creating..." })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await new Promise((resolve) => setTimeout(resolve, 300));
		await expect.element(dialog).toBeVisible();
		expect(createRedirect).toHaveBeenCalledTimes(1);

		created.resolve(makeRedirect(200));
		await expect.element(dialog).not.toBeInTheDocument();
		expect(createRedirect).toHaveBeenCalledTimes(1);
	});

	it("keeps typed paths through a press outside, and still closes on Cancel", async () => {
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);
		await dialog.getByRole("textbox", { name: "Source path" }).fill("/old-page");

		await pressOutside();
		await expect.element(dialog).toBeVisible();
		await expect
			.element(dialog.getByRole("textbox", { name: "Source path" }))
			.toHaveValue("/old-page");

		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("closes on a press outside when nothing was typed", async () => {
		const screen = await render(<Redirects />);
		const dialog = await openNewRedirect(screen);

		await pressOutside();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("starts each opening of the form from the redirect it opens with", async () => {
		const screen = await render(<Redirects />);
		await expect.element(screen.getByText("/source-1", { exact: true })).toBeInTheDocument();

		await screen.getByRole("button", { name: "Edit redirect /source-1", exact: true }).click();
		const edit = screen.getByRole("dialog", { name: "Edit Redirect" });
		await expect
			.element(edit.getByRole("textbox", { name: "Source path" }))
			.toHaveValue("/source-1");
		await edit.getByRole("textbox", { name: "Destination path" }).fill("/moved");
		await edit.getByRole("button", { name: "Save" }).click();
		await vi.waitFor(() =>
			expect(updateRedirect).toHaveBeenCalledWith(
				"redirect-1",
				expect.objectContaining({ source: "/source-1", destination: "/moved" }),
			),
		);
		await expect.element(edit).not.toBeInTheDocument();

		const dialog = await openNewRedirect(screen);
		await expect.element(dialog.getByRole("textbox", { name: "Source path" })).toHaveValue("");
		await expect.element(dialog.getByRole("textbox", { name: "Destination path" })).toHaveValue("");
	});

	it("treats a redirect that is already gone as deleted", async () => {
		vi.mocked(deleteRedirect).mockRejectedValue(
			new ApiResponseError(404, "NOT_FOUND", 'Redirect "redirect-1" not found'),
		);
		const screen = await render(<Redirects />);
		await screen
			.getByRole("button", { name: "Actions for redirect /source-1", exact: true })
			.click();
		await screen.getByRole("menuitem", { name: "Delete redirect /source-1", exact: true }).click();
		const confirm = screen.getByRole("dialog", { name: "Delete Redirect?" });
		await confirm.getByRole("button", { name: "Delete" }).click();

		await expect.element(confirm).not.toBeInTheDocument();
		await expect.element(screen.getByText("This redirect was already deleted.")).toBeVisible();
		expect(screen.getByText('Redirect "redirect-1" not found').query()).toBeNull();
	});
});
