import { Toast } from "@cloudflare/kumo";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { CalendarEntry } from "../../../src/lib/api/calendar";
import type { AdminManifest } from "../../../src/lib/api/client";
import {
	fetchContent,
	publishContent,
	unscheduleContent,
	type ContentItem,
} from "../../../src/lib/api/content";
import type { CurrentUser } from "../../../src/lib/api/current-user";
import { createCalendarDisplay, toCalendarItems } from "../../../src/lib/calendar";
import { permissionsFor } from "../../utils/permissions.js";

import "../../../dist/styles.css";
import { render } from "../../utils/render.tsx";
import { swipeDown } from "../../utils/touch.ts";

vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual("@tanstack/react-router")),
	Link: ({ children, params: _params, search: _search, to: _to, ...props }: any) => (
		<a href="#editor" {...props}>
			{children}
		</a>
	),
}));

vi.mock("../../../src/lib/api/content", async () => ({
	...(await vi.importActual("../../../src/lib/api/content")),
	fetchContent: vi.fn(),
	fetchTranslations: vi.fn().mockResolvedValue({ translationGroup: "group", translations: [] }),
	publishContent: vi.fn(),
	scheduleContent: vi.fn(),
	unscheduleContent: vi.fn(),
	getPreviewUrl: vi.fn().mockResolvedValue(null),
}));

const { CalendarEntryPanel } = await import("../../../src/components/calendar/CalendarEntryPanel");

const now = Date.parse("2026-10-15T12:00:00.000Z");
const display = createCalendarDisplay({
	locale: "en",
	timeZone: "UTC",
	viewerTimeZone: "UTC",
	collections: [{ slug: "posts", label: "Posts" }],
	showLocale: false,
});

function scheduledItem(at: string) {
	const entry: CalendarEntry = {
		collection: "posts",
		id: "launch",
		locale: "en",
		title: "Launch",
		status: "scheduled",
		kind: "scheduled",
		at,
	};
	return toCalendarItems([entry], {
		timeZone: "UTC",
		loadedAt: now,
		collectionOrder: ["posts"],
	})[0]!;
}

function details(authorId: string): ContentItem {
	return {
		id: "launch",
		type: "posts",
		slug: "launch",
		status: "scheduled",
		locale: "en",
		translationGroup: null,
		data: { title: "Launch" },
		authorId,
		primaryBylineId: null,
		bylines: [
			{
				byline: { displayName: "Maya Chen" } as NonNullable<ContentItem["byline"]>,
				sortOrder: 0,
				roleLabel: null,
			},
		],
		createdAt: "2026-10-01T09:00:00.000Z",
		updatedAt: "2026-10-15T09:00:00.000Z",
		publishedAt: null,
		scheduledAt: "2026-10-20T09:00:00.000Z",
		liveRevisionId: null,
		draftRevisionId: null,
		_rev: "rev-1",
	};
}

function manifestCollections(supports: string[]): AdminManifest["collections"] {
	return { posts: { label: "Posts", labelSingular: "Post", supports, hasSeo: false } };
}

function renderPanel(
	item: ReturnType<typeof scheduledItem>,
	user: CurrentUser,
	{ compact = false, supports = [] }: { compact?: boolean; supports?: string[] } = {},
) {
	const onClose = vi.fn();
	const screen = render(
		<CalendarEntryPanel
			item={item}
			display={display}
			now={now}
			compact={compact}
			i18n={undefined}
			urlPatterns={{}}
			user={user}
			collections={manifestCollections(supports)}
			onClose={onClose}
			onRescheduled={() => {}}
		/>,
		{ wrapper: Toast.Provider },
	);
	return { screen, onClose };
}

const editor: CurrentUser = {
	id: "editor",
	email: "editor@example.com",
	role: 40,
	permissions: permissionsFor(40),
};

describe("CalendarEntryPanel", () => {
	afterEach(async () => {
		await page.viewport(1280, 800);
	});

	beforeEach(() => {
		vi.mocked(fetchContent).mockResolvedValue(details("someone-else"));
		vi.mocked(publishContent).mockResolvedValue(details("someone-else"));
		vi.mocked(unscheduleContent).mockResolvedValue(details("someone-else"));
	});

	it("shows a schedule's details and lets an editor remove it", async () => {
		const { screen, onClose } = renderPanel(scheduledItem("2026-10-20T09:00:00.000Z"), editor);
		const panel = (await screen).getByRole("dialog", { name: "Launch" });

		await expect.element(panel.getByText("Tue, Oct 20, 9:00 AM UTC").first()).toBeVisible();
		await expect.element(panel.getByText("Maya Chen")).toBeVisible();
		await expect.element(panel.getByText("Goes live in 5 days")).toBeVisible();

		await panel.getByRole("button", { name: "Remove schedule" }).click();

		await expect.poll(() => onClose.mock.calls.length).toBe(1);
		expect(unscheduleContent).toHaveBeenCalledWith("posts", "launch", { locale: "en" });
	});

	it("publishes an overdue schedule now with the revision it loaded", async () => {
		const author: CurrentUser = {
			id: "author",
			email: "author@example.com",
			role: 30,
			permissions: permissionsFor(30),
		};
		vi.mocked(fetchContent).mockResolvedValue(details("author"));
		const { screen } = renderPanel(scheduledItem("2026-10-15T11:00:00.000Z"), author);
		const panel = (await screen).getByRole("dialog", { name: "Launch" });

		await expect.element(panel.getByText(/was due 1 hour ago/)).toBeVisible();
		await panel.getByRole("button", { name: "Publish now" }).click();

		await expect
			.poll(() => vi.mocked(publishContent).mock.calls[0])
			.toEqual(["posts", "launch", { locale: "en", _rev: "rev-1" }]);
	});

	it("closes the phone sheet when it is swiped down", async () => {
		await page.viewport(390, 700);
		vi.mocked(fetchContent).mockResolvedValue(details("editor"));
		const { screen, onClose } = renderPanel(scheduledItem("2026-10-20T09:00:00.000Z"), editor, {
			compact: true,
		});
		const sheet = (await screen).getByRole("dialog", { name: "Launch" });
		await expect.element(sheet).toBeVisible();
		await expect.poll(() => sheet.element().getAnimations().length).toBe(0);

		await swipeDown(sheet.getByRole("heading", { name: "Launch" }).element());

		await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	});

	it("keeps publishing actions from roles that can't publish the entry", async () => {
		const contributor: CurrentUser = {
			id: "contributor",
			email: "c@example.com",
			role: 20,
			permissions: permissionsFor(20),
		};
		const { screen } = renderPanel(scheduledItem("2026-10-15T11:00:00.000Z"), contributor);
		const panel = (await screen).getByRole("dialog", { name: "Launch" });

		await expect.element(panel.getByText("Maya Chen")).toBeVisible();
		await expect.element(panel.getByRole("link", { name: "Open in editor" })).toBeVisible();
		expect(panel.getByRole("button", { name: "Publish now" }).query()).toBeNull();
		expect(panel.getByRole("button", { name: "Reschedule" }).query()).toBeNull();
		expect(panel.getByRole("button", { name: "Remove schedule" }).query()).toBeNull();
	});

	it("keeps removing and publishing an existing schedule available without rescheduling", async () => {
		const { screen, onClose } = renderPanel(scheduledItem("2026-10-15T11:00:00.000Z"), editor, {
			supports: ["no-scheduling"],
		});
		const panel = (await screen).getByRole("dialog", { name: "Launch" });

		expect(panel.getByRole("button", { name: "Reschedule" }).query()).toBeNull();
		await expect.element(panel.getByRole("button", { name: "Publish now" })).toBeVisible();
		await expect.element(panel.getByRole("button", { name: "Remove schedule" })).toBeVisible();

		await panel.getByRole("button", { name: "Publish now" }).click();
		await expect
			.poll(() => vi.mocked(publishContent).mock.calls[0])
			.toEqual(["posts", "launch", { locale: "en", _rev: "rev-1" }]);

		await panel.getByRole("button", { name: "Remove schedule" }).click();

		await expect.poll(() => onClose.mock.calls.length).toBe(2);
		expect(unscheduleContent).toHaveBeenCalledWith("posts", "launch", { locale: "en" });
	});

	it.each([false, true])(
		"keeps Reschedule hidden while an opted-out panel closes (compact=%s)",
		async (compact) => {
			if (compact) await page.viewport(390, 700);
			function ClosingPanel() {
				const [selectedItem, setSelectedItem] = useState<ReturnType<typeof scheduledItem>>();
				const collections = manifestCollections(["no-scheduling"]);
				return (
					<>
						<button
							type="button"
							onClick={() => setSelectedItem(scheduledItem("2026-10-20T09:00:00.000Z"))}
						>
							Open entry
						</button>
						<CalendarEntryPanel
							item={selectedItem}
							display={display}
							now={now}
							compact={compact}
							i18n={undefined}
							urlPatterns={{}}
							user={editor}
							collections={collections}
							onClose={() => setSelectedItem(undefined)}
							onRescheduled={() => {}}
						/>
					</>
				);
			}
			const screen = await render(<ClosingPanel />, { wrapper: Toast.Provider });
			await screen.getByRole("button", { name: "Open entry" }).click();
			const panel = screen.getByRole("dialog", { name: "Launch" });
			await expect.element(panel).toBeVisible();
			await expect.poll(() => panel.element().getAnimations().length).toBe(0);
			await expect.element(panel.getByRole("button", { name: "Remove schedule" })).toBeVisible();
			expect(panel.getByRole("button", { name: "Reschedule" }).query()).toBeNull();
			const popup = panel.element();
			// Keep the exiting content mounted while inspecting its controls.
			popup.style.transitionDuration = "10s";
			await panel.getByRole("button", { name: "Close", exact: true }).click();
			await expect.poll(() => popup.hasAttribute("data-ending-style")).toBe(true);
			expect(popup.isConnected).toBe(true);
			expect(popup.textContent).toContain("Launch");
			expect(popup.textContent).toContain("Remove schedule");
			expect(
				[...popup.querySelectorAll("button")].some(
					(button) => button.textContent?.trim() === "Reschedule",
				),
			).toBe(false);
		},
	);
});
