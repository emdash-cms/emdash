import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { HeaderDate, type HeaderDateProps } from "../../src/components/editor-layout/HeaderDate.js";
import { RoomOperationsContext } from "../../src/lib/co-editing/operations.js";
import { whenOutsideValuesUnfocused } from "../../src/lib/co-editing/outside-values.js";
import { render } from "../utils/render.tsx";

const show = (props: Partial<HeaderDateProps>) =>
	render(
		<Toasty>
			<HeaderDate entryKey="post_1" publishedAt={null} scheduledAt={null} {...props} />
			<input aria-label="Title" />
		</Toasty>,
	);

describe("HeaderDate", () => {
	it("holds back another person's date while its dialog is open", async () => {
		const screen = await show({
			publishedAt: "2026-12-01T12:00:00Z",
			onPublishedAtChange: () => {},
		});
		await screen.getByRole("button", { name: "Change publication date" }).click();
		await expect
			.element(screen.getByRole("dialog", { name: "Change publication date" }))
			.toBeVisible();
		const adopted = vi.fn();
		void whenOutsideValuesUnfocused(["publishedAt"]).then(adopted);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(adopted).not.toHaveBeenCalled();

		await userEvent.keyboard("{Escape}");
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
		await userEvent.tab();
		await expect.element(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
		await vi.waitFor(() => expect(adopted).toHaveBeenCalled());
	});

	it("says what pressing the date does before the entry is published", async () => {
		const screen = await show({ onOpenSchedule: () => {} });
		await expect
			.element(screen.getByRole("button"))
			.toHaveAccessibleName(/^Schedule publication: .*Not published yet/);
		await screen.unmount();
		const scheduled = await show({
			scheduledAt: "2027-01-05T12:00:00Z",
			onOpenSchedule: () => {},
		});
		await expect
			.element(scheduled.getByRole("button"))
			.toHaveAccessibleName(/^Change schedule: .*Scheduled for .*Jan 5, 2027/);
	});

	it("keeps the focus while the room can't be reached, and opens nothing until it can", async () => {
		const onOpenSchedule = vi.fn();
		const inRoom = (blocked: boolean) => (
			<Toasty>
				<RoomOperationsContext.Provider
					value={{ prepare: () => Promise.resolve(), blocked, inRoom: true }}
				>
					<HeaderDate
						entryKey="post_1"
						publishedAt={null}
						scheduledAt={null}
						onOpenSchedule={onOpenSchedule}
					/>
				</RoomOperationsContext.Provider>
			</Toasty>
		);
		const screen = await render(inRoom(false));
		const date = screen.getByRole("button");
		await userEvent.tab();
		await expect.element(date).toHaveFocus();

		await screen.rerender(inRoom(true));
		await expect.element(screen.getByRole("button", { disabled: true })).toBeVisible();
		await userEvent.keyboard("{Enter}");
		expect(onOpenSchedule).not.toHaveBeenCalled();

		await screen.rerender(inRoom(false));
		await expect.element(date).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		expect(onOpenSchedule).toHaveBeenCalledOnce();
	});

	it("shows a schedule's time, and only the day an entry was published", async () => {
		const scheduledAt = new Date(2027, 0, 5, 3, 0).toISOString();
		const screen = await show({ scheduledAt });
		await expect.element(screen.getByText(/Scheduled for/)).toHaveTextContent(/2027, 3:00\sAM/);
		await screen.unmount();
		const published = await show({ publishedAt: scheduledAt });
		await expect.element(published.getByText("Jan 5, 2027", { exact: true })).toBeVisible();
	});

	it("reads a stored date without a time zone as UTC, as the settings panel does", async () => {
		const screen = await show({ publishedAt: "2025-01-15 02:00:00" });
		await expect.element(screen.getByText("Jan 14, 2025", { exact: true })).toBeVisible();
	});

	it("says a date that can't be read is unknown, and lets it be replaced", async () => {
		const onPublishedAtChange = vi.fn();
		const screen = await show({ publishedAt: "last week", onPublishedAtChange });
		await screen.getByRole("button", { name: /^Change publication date: .*Unknown date/ }).click();
		const dialog = screen.getByRole("dialog", { name: "Change publication date" });
		await dialog.getByRole("button", { name: / 15th/ }).click();
		await dialog.getByRole("textbox", { name: "Hour" }).fill("09");
		await dialog.getByRole("textbox", { name: "Minute" }).fill("30");
		await userEvent.keyboard("{Enter}");
		const now = new Date();
		await vi.waitFor(() => expect(onPublishedAtChange).toHaveBeenCalledOnce());
		expect(onPublishedAtChange).toHaveBeenCalledWith(
			new Date(now.getFullYear(), now.getMonth(), 15, 9, 30).toISOString(),
		);
	});

	it("still opens a schedule whose date can't be read", async () => {
		const onOpenSchedule = vi.fn();
		const screen = await show({ scheduledAt: "next week", onOpenSchedule });
		await screen
			.getByRole("button", { name: /^Change schedule: .*Scheduled for an unknown date/ })
			.click();
		expect(onOpenSchedule).toHaveBeenCalledOnce();
	});

	it("keeps an Arabic schedule's parts in order in a header that reads left to right", async () => {
		i18n.loadAndActivate({ locale: "ar", messages: {} });
		onTestFinished(() => i18n.loadAndActivate({ locale: "en", messages: {} }));
		const screen = await show({ scheduledAt: new Date(2027, 0, 5, 3, 0).toISOString() });
		const element = screen.getByText(/Scheduled for/).element();
		const text = element.firstChild as Text;
		const left = (part: string) => {
			const range = document.createRange();
			const start = text.data.indexOf(part);
			range.setStart(text, start);
			range.setEnd(text, start + part.length);
			return range.getBoundingClientRect().left;
		};
		// The date reads right to left as one piece: its day comes first, at the right.
		expect(left("3:00")).toBeLessThan(left("2027"));
		expect(left("2027")).toBeLessThan(left("5"));
	});
});
