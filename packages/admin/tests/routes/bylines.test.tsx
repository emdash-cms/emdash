import { Toast } from "@cloudflare/kumo";
import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../../dist/styles.css";
import {
	ApiResponseError,
	createByline,
	deleteByline,
	fetchBylines,
	fetchUsers,
} from "../../src/lib/api";
import type { BylineSummary } from "../../src/lib/api/bylines";
import { BylinesPage } from "../../src/routes/bylines";
import { render } from "../utils/render.tsx";
import { QueryWrapper } from "../utils/test-helpers.tsx";

// The bylines page reads the active locale from the URL and navigates on
// locale switches; neither matters for the search-debounce behaviour, so we
// stub the router hooks to a single-locale, no-op shape.
vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		useNavigate: () => vi.fn(),
		useSearch: () => ({}),
	};
});

// fetchManifest is imported from the client module directly.
vi.mock("../../src/lib/api/client.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/client.js");
	return {
		...actual,
		fetchManifest: vi.fn().mockResolvedValue({}),
	};
});

vi.mock("../../src/lib/api", async () => {
	const actual = await vi.importActual("../../src/lib/api");
	return {
		...actual,
		fetchBylines: vi.fn(),
		createByline: vi.fn(),
		deleteByline: vi.fn(),
		fetchUsers: vi.fn().mockResolvedValue({ items: [] }),
		fetchByline: vi.fn().mockResolvedValue(null),
		fetchBylineTranslations: vi.fn().mockResolvedValue({ items: [] }),
	};
});

vi.mock("../../src/lib/api/byline-fields.js", async () => {
	const actual = await vi.importActual("../../src/lib/api/byline-fields.js");
	return { ...actual, listBylineFields: vi.fn().mockResolvedValue({ items: [] }) };
});

const fetchBylinesMock = vi.mocked(fetchBylines);
const createBylineMock = vi.mocked(createByline);
const deleteBylineMock = vi.mocked(deleteByline);

const TAKEN_SLUG = "Another byline already uses this slug. Enter a different one.";

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	let reject: (reason: unknown) => void = () => {};
	const promise = new Promise<T>((settle, fail) => {
		resolve = settle;
		reject = fail;
	});
	return { promise, resolve, reject };
}

async function renderPage() {
	return render(
		<QueryWrapper>
			<Toast.Provider>
				<BylinesPage />
			</Toast.Provider>
		</QueryWrapper>,
	);
}

afterEach(async () => {
	await page.viewport(1280, 800);
});

function searchArgs(): (string | undefined)[] {
	return fetchBylinesMock.mock.calls.map((call) => call[0]?.search);
}

describe("BylinesPage search", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		fetchBylinesMock.mockResolvedValue({ items: [], nextCursor: undefined });
	});

	it("debounces rapid typing into a single refetch and keeps the input mounted", async () => {
		vi.useFakeTimers();
		try {
			const screen = await render(
				<QueryWrapper>
					<Toast.Provider>
						<BylinesPage />
					</Toast.Provider>
				</QueryWrapper>,
			);

			// Let the initial bylines query resolve so the full-page loader
			// gate (isLoading && !data) clears and the list view renders.
			await vi.advanceTimersByTimeAsync(0);
			expect(searchArgs()).toEqual([undefined]);

			const input = screen.getByPlaceholder("Search bylines");
			await expect.element(input).toBeInTheDocument();

			// Three keystrokes in quick succession (under the 300ms window).
			await input.fill("a");
			await input.fill("al");
			await input.fill("ali");

			// No new fetch yet: the debounce has not elapsed, and the input
			// must stay mounted/focused rather than being unmounted by a
			// full-page loader takeover on every keystroke.
			expect(searchArgs()).toEqual([undefined]);
			await expect.element(input).toHaveValue("ali");

			// After the debounce window, exactly one additional refetch fires
			// for the final value — not one per intermediate keystroke.
			await vi.advanceTimersByTimeAsync(300);
			await vi.waitFor(() => {
				expect(searchArgs()).toEqual([undefined, "ali"]);
			});

			// The list view (and its search input) is still mounted.
			await expect.element(screen.getByPlaceholder("Search bylines")).toBeInTheDocument();
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the previous results mounted while a search refetch is in flight", async () => {
		vi.useFakeTimers();
		try {
			// Initial load returns one byline; the search refetch is held
			// in-flight so we can observe what the page renders *during* the
			// new query — the moment the original full-page loader takeover
			// (#1220) blanks the screen and drops input focus.
			let resolveSearch: (value: { items: unknown[]; nextCursor: undefined }) => void = () => {};
			const pendingSearch = new Promise<{ items: unknown[]; nextCursor: undefined }>((resolve) => {
				resolveSearch = resolve;
			});
			fetchBylinesMock
				.mockResolvedValueOnce({
					items: [
						{ id: "1", slug: "alice", displayName: "Alice Example", isGuest: false, userId: null },
					],
					nextCursor: undefined,
				} as never)
				.mockReturnValueOnce(pendingSearch as never);

			const screen = await render(
				<QueryWrapper>
					<Toast.Provider>
						<BylinesPage />
					</Toast.Provider>
				</QueryWrapper>,
			);

			await vi.advanceTimersByTimeAsync(0);
			await expect.element(screen.getByText("Alice Example")).toBeInTheDocument();

			const input = screen.getByPlaceholder("Search bylines");
			await input.fill("ali");

			// Elapse the debounce so the (still-pending) search refetch fires.
			await vi.advanceTimersByTimeAsync(300);
			await vi.waitFor(() => {
				expect(searchArgs()).toEqual([undefined, "ali"]);
			});

			// While the refetch is in flight the page must NOT collapse into
			// the centered full-page loader: the search input keeps focus and
			// the previous results stay visible.
			await expect.element(screen.getByPlaceholder("Search bylines")).toBeInTheDocument();
			await expect.element(screen.getByText("Alice Example")).toBeInTheDocument();

			resolveSearch({ items: [], nextCursor: undefined });
		} finally {
			vi.useRealTimers();
		}
	});
});

const guestByline: BylineSummary = {
	id: "guest",
	slug: "guest-contributor",
	displayName: "Guest Contributor",
	bio: "A visiting writer",
	avatarMediaId: null,
	websiteUrl: null,
	userId: null,
	isGuest: true,
	locale: "en",
	translationGroup: null,
	createdAt: "2026-01-01",
	updatedAt: "2026-01-01",
};

describe("BylinesPage directory", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		fetchBylinesMock.mockResolvedValue({ items: [guestByline], nextCursor: undefined });
	});

	it("fits a byline with a long bio and slug in a phone-width table", async () => {
		fetchBylinesMock.mockResolvedValue({
			items: [
				{
					...guestByline,
					slug: "regionalnewsroompartnership",
					bio: "A visiting writer who covers city hall, transit, housing, and the regional economy for partner newsrooms.",
				},
			],
			nextCursor: undefined,
		});
		const screen = await render(
			<div style={{ width: 272 }}>
				<QueryWrapper>
					<Toast.Provider>
						<BylinesPage />
					</Toast.Provider>
				</QueryWrapper>
			</div>,
		);

		const actions = screen.getByRole("button", { name: "Actions for Guest Contributor" });
		await expect.element(actions).toBeVisible();
		const tray = screen.getByRole("table").element().parentElement!;
		const trayBounds = tray.getBoundingClientRect();
		const actionsBounds = actions.element().getBoundingClientRect();
		const bylineCell = screen
			.getByRole("button", { name: "Edit Guest Contributor" })
			.element()
			.closest("td")!;

		expect(tray.scrollWidth).toBeLessThanOrEqual(tray.clientWidth);
		expect(actionsBounds.left).toBeGreaterThanOrEqual(trayBounds.left);
		expect(actionsBounds.right).toBeLessThanOrEqual(trayBounds.right);
		await expect
			.element(page.elementLocator(bylineCell).getByText("Guest", { exact: true }))
			.toBeVisible();
	});

	it("cuts a long website and bio at their end on a right-to-left page", async () => {
		const websiteUrl = "https://example.com/contributors/guest-contributor/profile";
		const bio =
			"A visiting writer who covers city hall, transit, housing, and the regional economy for partner newsrooms.";
		fetchBylinesMock.mockResolvedValue({
			items: [
				{
					id: "guest",
					slug: "guest-contributor",
					displayName: "Guest Contributor",
					bio,
					avatarMediaId: null,
					websiteUrl,
					userId: null,
					isGuest: true,
					locale: "en",
					translationGroup: null,
					createdAt: "2026-01-01",
					updatedAt: "2026-01-01",
				} satisfies BylineSummary,
			],
			nextCursor: undefined,
		});
		const screen = await render(
			<div dir="rtl" style={{ width: 900 }}>
				<QueryWrapper>
					<Toast.Provider>
						<BylinesPage />
					</Toast.Provider>
				</QueryWrapper>
			</div>,
		);

		for (const text of [websiteUrl, bio]) {
			await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
			const element = screen.getByText(text, { exact: true }).element();
			let clip = element as HTMLElement;
			while (getComputedStyle(clip).overflowX === "visible") clip = clip.parentElement!;
			const firstCharacter = document.createRange();
			firstCharacter.setStart(element.firstChild!, 0);
			firstCharacter.setEnd(element.firstChild!, 1);
			const shown = clip.getBoundingClientRect();
			const first = firstCharacter.getBoundingClientRect();

			expect(clip.scrollWidth).toBeGreaterThan(clip.clientWidth);
			expect(first.left).toBeGreaterThanOrEqual(shown.left);
			expect(first.right).toBeLessThanOrEqual(shown.right);
		}
	});

	it("keeps the create dialog and its actions within a narrow viewport", async () => {
		await page.viewport(320, 640);
		const container = document.createElement("div");
		container.id = "admin-root";
		document.body.append(container);
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
			{ container },
		);

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		await expect.element(dialog).toBeVisible();
		const bounds = dialog.element().getBoundingClientRect();
		expect(bounds.left).toBeGreaterThanOrEqual(0);
		expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);

		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("scrolls the edit dialog down to its last control with the mouse wheel", async () => {
		await page.viewport(1280, 400);
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit byline" });
		const displayName = dialog.getByRole("textbox", { name: "Display name" });
		const lastControl = dialog.getByRole("switch", { name: "Guest byline" });
		await expect.element(displayName).toBeEnabled();
		await expect.element(lastControl).not.toBeInViewport();

		await userEvent.wheel(displayName, { delta: { y: 5000 } });

		await expect.element(lastControl).toBeInViewport({ ratio: 1 });
	});

	it("includes the visible delete label in the action's accessible name", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "Actions for Guest Contributor" }).click();
		await expect
			.element(screen.getByRole("menuitem", { name: "Delete byline Guest Contributor" }))
			.toBeVisible();
	});

	it("opens the edit dialog from the row's menu", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "Actions for Guest Contributor" }).click();
		await screen.getByRole("menuitem", { name: "Edit", exact: true }).click();
		await expect.element(screen.getByRole("dialog", { name: "Edit byline" })).toBeVisible();
	});

	it("shows byline identities and discards edits when the profile dialog is cancelled", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await expect.element(screen.getByText("Guest Contributor")).toBeInTheDocument();
		await expect.element(screen.getByText("A visiting writer")).toBeInTheDocument();
		await expect
			.element(screen.getByRole("cell", { name: "Guest", exact: true }))
			.toBeInTheDocument();
		await expect
			.element(screen.getByRole("textbox", { name: "Display name" }))
			.not.toBeInTheDocument();

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit byline" });
		await expect.element(dialog).toBeInTheDocument();
		await expect
			.element(dialog.getByRole("textbox", { name: "Display name" }))
			.toHaveValue("Guest Contributor");
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Unsaved name");
		dialog.getByRole("button", { name: "Cancel" }).element().focus();
		await userEvent.keyboard("{Enter}");
		await expect.element(dialog).not.toBeInTheDocument();

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		await expect
			.element(
				screen
					.getByRole("dialog", { name: "Edit byline" })
					.getByRole("textbox", { name: "Display name" }),
			)
			.toHaveValue("Guest Contributor");
	});

	it("creates a byline from just a display name", async () => {
		createBylineMock.mockResolvedValue({ id: "new" } as BylineSummary);
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Laurel Wamsley");
		await expect
			.element(dialog.getByRole("textbox", { name: "Slug" }))
			.toHaveValue("laurel-wamsley");
		await dialog.getByRole("button", { name: "Create" }).click();

		await vi.waitFor(() =>
			expect(createBylineMock).toHaveBeenCalledWith(
				expect.objectContaining({ displayName: "Laurel Wamsley", slug: "laurel-wamsley" }),
			),
		);
	});

	it("starts the form on the name, and gives the focus back to the button on Escape", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		const button = screen.getByRole("button", { name: "New byline" }).first();
		await button.click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		await expect.element(dialog.getByRole("textbox", { name: "Display name" })).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(button).toHaveFocus();
	});

	it("stops filling the slug once it is edited and never rewrites an existing slug", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const createDialog = screen.getByRole("dialog", { name: "New byline" });
		const createName = createDialog.getByRole("textbox", { name: "Display name" });
		const createSlug = createDialog.getByRole("textbox", { name: "Slug" });
		await createName.fill("Laurel Wamsley");
		await createSlug.fill("laurel");
		await createName.fill("Laurel A. Wamsley");
		await expect.element(createSlug).toHaveValue("laurel");
		await createSlug.fill("");
		await createName.fill("Laurel Wamsley");
		await expect.element(createSlug).toHaveValue("laurel-wamsley");
		await createDialog.getByRole("button", { name: "Cancel" }).click();

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		const editDialog = screen.getByRole("dialog", { name: "Edit byline" });
		await editDialog.getByRole("textbox", { name: "Display name" }).fill("Guest Writer");
		await expect
			.element(editDialog.getByRole("textbox", { name: "Slug" }))
			.toHaveValue("guest-contributor");
	});

	it("explains missing and invalid fields instead of disabling Create", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		const displayName = dialog.getByRole("textbox", { name: "Display name" });
		const slug = dialog.getByRole("textbox", { name: "Slug" });
		const create = dialog.getByRole("button", { name: "Create" });
		let announcedOnFocus: { invalid: string | null; description: string } | undefined;
		displayName.element().addEventListener(
			"focus",
			(event) => {
				const input = event.currentTarget as HTMLInputElement;
				announcedOnFocus = {
					invalid: input.getAttribute("aria-invalid"),
					description: (input.getAttribute("aria-describedby") ?? "")
						.split(" ")
						.map((id) => document.getElementById(id)?.textContent ?? "")
						.join(" "),
				};
			},
			{ once: true },
		);

		await create.click();
		await expect.element(dialog.getByText("Enter a display name.")).toBeVisible();
		await expect.element(displayName).toHaveFocus();
		expect(announcedOnFocus?.invalid).toBe("true");
		expect(announcedOnFocus?.description).toContain("Enter a display name.");

		await displayName.fill("Laurel");
		await expect.element(dialog.getByText("Enter a display name.")).not.toBeInTheDocument();
		await slug.fill("Laurel Wamsley");
		await dialog.getByRole("textbox", { name: "Website URL" }).fill("laurel.example");
		await create.click();
		await expect
			.element(
				dialog.getByText("Use lowercase letters, numbers, and hyphens, starting with a letter."),
			)
			.toBeVisible();
		await expect
			.element(dialog.getByText("Enter a full URL that starts with https:// or http://."))
			.toBeVisible();
		await expect.element(slug).toHaveFocus();
		expect(createBylineMock).not.toHaveBeenCalled();
	});

	it("keeps the optional linked user select named", async () => {
		const screen = await render(
			<QueryWrapper>
				<Toast.Provider>
					<BylinesPage />
				</Toast.Provider>
			</QueryWrapper>,
		);

		await screen.getByRole("button", { name: "New byline" }).first().click();
		await expect
			.element(
				screen
					.getByRole("dialog", { name: "New byline" })
					.getByRole("combobox", { name: "Linked user" }),
			)
			.toBeInTheDocument();
	});

	it("shows a slug another byline uses on the slug field", async () => {
		createBylineMock.mockRejectedValue(
			new ApiResponseError(409, "CONFLICT", 'Byline "laurel-wamsley" already exists'),
		);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		const slug = dialog.getByRole("textbox", { name: "Slug" });
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Laurel Wamsley");
		await dialog.getByRole("button", { name: "Create" }).click();

		await expect.element(dialog.getByText(TAKEN_SLUG)).toBeVisible();
		await expect.element(slug).toHaveAttribute("aria-invalid", "true");
		await expect.element(slug).toHaveFocus();
		expect(dialog.getByText('Byline "laurel-wamsley" already exists').query()).toBeNull();

		await slug.fill("laurel");
		await expect.element(dialog.getByText(TAKEN_SLUG)).not.toBeInTheDocument();
	});

	it("reports a refused slug in the banner when the slug changed during the save", async () => {
		const created = deferred<BylineSummary>();
		createBylineMock.mockReturnValue(created.promise);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		const slug = dialog.getByRole("textbox", { name: "Slug" });
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Laurel Wamsley");
		await dialog.getByRole("button", { name: "Create" }).click();
		await expect.element(dialog.getByRole("button", { name: "Saving..." })).toBeVisible();
		await slug.fill("laurel");
		created.reject(new ApiResponseError(409, "CONFLICT", 'Byline "laurel-wamsley" already exists'));

		await expect.element(dialog.getByText('Byline "laurel-wamsley" already exists')).toBeVisible();
		await expect.element(slug).not.toHaveAttribute("aria-invalid");
	});

	it("leaves a conflict in the banner when the linked user could be its cause", async () => {
		vi.mocked(fetchUsers).mockResolvedValue({
			items: [{ id: "user-1", name: "Ann", email: "ann@example.com" }],
		} as Awaited<ReturnType<typeof fetchUsers>>);
		createBylineMock.mockRejectedValue(
			new ApiResponseError(409, "CONFLICT", 'This user is already linked to byline "ann"'),
		);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Ann Writer");
		await dialog.getByRole("combobox", { name: "Linked user" }).click();
		await page.getByRole("option", { name: "Ann (ann@example.com)" }).click();
		await dialog.getByRole("button", { name: "Create" }).click();

		await expect
			.element(dialog.getByText('This user is already linked to byline "ann"'))
			.toBeVisible();
		expect(dialog.getByText(TAKEN_SLUG).query()).toBeNull();
		await expect
			.element(dialog.getByRole("textbox", { name: "Slug" }))
			.not.toHaveAttribute("aria-invalid");
	});

	it("creates once on a double click, and closes when the byline is saved", async () => {
		const created = deferred<BylineSummary>();
		createBylineMock.mockReturnValue(created.promise);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "New byline" }).first().click();
		const dialog = screen.getByRole("dialog", { name: "New byline" });
		await dialog.getByRole("textbox", { name: "Display name" }).fill("Laurel Wamsley");
		await dialog.getByRole("button", { name: "Create" }).dblClick();
		await expect.element(dialog.getByRole("button", { name: "Saving..." })).toBeVisible();
		expect(createBylineMock).toHaveBeenCalledTimes(1);

		created.resolve({ id: "new", slug: "laurel-wamsley" } as BylineSummary);
		await expect.element(dialog).not.toBeInTheDocument();
		expect(createBylineMock).toHaveBeenCalledTimes(1);
	});

	it("deletes once on a double click", async () => {
		const deleted = deferred<void>();
		deleteBylineMock.mockReturnValue(deleted.promise);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "Actions for Guest Contributor" }).click();
		await screen.getByRole("menuitem", { name: "Delete byline Guest Contributor" }).click();
		const confirm = screen.getByRole("alertdialog", { name: "Delete Guest Contributor?" });
		await confirm.getByRole("button", { name: "Delete byline" }).dblClick();
		await expect.element(confirm.getByRole("button", { name: "Deleting..." })).toBeVisible();
		expect(deleteBylineMock).toHaveBeenCalledTimes(1);

		deleted.resolve();
		await expect.element(confirm).not.toBeInTheDocument();
		expect(deleteBylineMock).toHaveBeenCalledTimes(1);
	});

	it("keeps the edit form when Escape is pressed while its delete runs", async () => {
		const deleted = deferred<void>();
		deleteBylineMock.mockReturnValue(deleted.promise);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit byline" });
		const displayName = dialog.getByRole("textbox", { name: "Display name" });
		await expect.element(displayName).toHaveValue("Guest Contributor");
		await displayName.fill("Guest Writer");
		await dialog.getByRole("button", { name: "Delete byline" }).click();
		const confirm = screen.getByRole("alertdialog", { name: "Delete Guest Contributor?" });
		await confirm.getByRole("button", { name: "Delete byline" }).click();
		await expect.element(confirm.getByRole("button", { name: "Deleting..." })).toBeVisible();

		await userEvent.keyboard("{Escape}");
		await new Promise((resolve) => setTimeout(resolve, 300));
		deleted.reject(new ApiResponseError(500, "BYLINE_DELETE_ERROR", "Byline could not be deleted"));
		await expect.element(confirm.getByText("Byline could not be deleted")).toBeVisible();
		await confirm.getByRole("button", { name: "Cancel" }).click();

		await expect.element(confirm).not.toBeInTheDocument();
		await expect.element(displayName).toHaveValue("Guest Writer");
	});

	it("keeps the edit dialog behind the delete confirmation, and closes both once deleted", async () => {
		deleteBylineMock.mockResolvedValue(undefined);
		const screen = await renderPage();

		await screen.getByRole("button", { name: "Edit Guest Contributor" }).click();
		const dialog = screen.getByRole("dialog", { name: "Edit byline" });
		await dialog.getByRole("button", { name: "Delete byline" }).click();
		const confirm = screen.getByRole("alertdialog", { name: "Delete Guest Contributor?" });
		await expect.element(confirm).toBeVisible();

		await userEvent.keyboard("{Escape}");
		await expect.element(confirm).not.toBeInTheDocument();
		await expect.element(dialog).toBeVisible();

		await dialog.getByRole("button", { name: "Delete byline" }).click();
		await confirm.getByRole("button", { name: "Delete byline" }).click();
		await expect.element(confirm).not.toBeInTheDocument();
		await expect
			.element(screen.getByRole("textbox", { name: "Display name" }))
			.not.toBeInTheDocument();
		expect(deleteBylineMock).toHaveBeenCalledWith("guest");
	});
});
