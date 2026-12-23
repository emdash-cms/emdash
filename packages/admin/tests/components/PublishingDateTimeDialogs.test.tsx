import * as React from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "../../dist/styles.css";
import {
	PublicationDateDialog,
	PublishingScheduleDialog,
} from "../../src/components/PublishingDateTimeEditor.js";
import { pressOutside } from "../utils/mouse.ts";
import { render } from "../utils/render.tsx";

// Both dialogs open from a button in the top corner of the page, so the tests press
// outside them in the bottom corner. A release over the button would open the dialog
// again once it had closed.
function ScheduleHarness({
	onSchedule,
	...props
}: {
	onSchedule: (scheduledAt: string) => Promise<void>;
	scheduledAt?: string;
	onUnschedule?: () => Promise<void>;
}) {
	const [open, setOpen] = React.useState(false);
	return (
		<>
			<button type="button" onClick={() => setOpen(true)}>
				Open
			</button>
			<PublishingScheduleDialog
				open={open}
				entryKey="post-1:en"
				isLive={false}
				onOpenChange={setOpen}
				onSchedule={onSchedule}
				{...props}
			/>
		</>
	);
}

/** A request that fails once the browser has taken the focus from the button it disabled. */
const failing = (message: string) =>
	vi.fn(async () => {
		await new Promise((resolve) => setTimeout(resolve, 100));
		throw new Error(message);
	});

async function openSchedule(onSchedule: (scheduledAt: string) => Promise<void> = vi.fn()) {
	const screen = await render(<ScheduleHarness onSchedule={onSchedule} />);
	await screen.getByRole("button", { name: "Open" }).click();
	const dialog = screen.getByRole("dialog", { name: "Schedule publication" });
	await expect.element(dialog).toBeVisible();
	await expect.element(dialog).toHaveAccessibleDescription("Choose when this entry is published.");
	return { screen, dialog };
}

async function openPublicationDate(
	onPublishedAtChange: (publishedAt: string) => Promise<void> = vi.fn(),
) {
	const screen = await render(
		<PublicationDateDialog
			entryKey="post-1:en"
			publishedAt="2035-06-15T13:30:00.000Z"
			label="Published"
			formattedValue="Jun 15, 2035"
			onPublishedAtChange={onPublishedAtChange}
		/>,
	);
	await screen.getByRole("button", { name: /Change publication date/ }).click();
	const dialog = screen.getByRole("dialog", { name: "Change publication date" });
	await expect.element(dialog).toBeVisible();
	await expect
		.element(dialog)
		.toHaveAccessibleDescription("Choose the date this entry shows as published.");
	return { screen, dialog };
}

describe("PublishingScheduleDialog", () => {
	const scheduledAt = new Date(2035, 5, 15, 9, 0).toISOString();

	it("opens on the scheduled day, and gives the focus back to what opened it", async () => {
		const screen = await render(<ScheduleHarness onSchedule={vi.fn()} scheduledAt={scheduledAt} />);
		const opener = screen.getByRole("button", { name: "Open" });
		await opener.click();
		const dialog = screen.getByRole("dialog", { name: "Change schedule" });
		await expect.element(dialog.getByRole("button", { name: /June 15th, 2035/ })).toHaveFocus();

		await userEvent.keyboard("{Escape}");
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(opener).toHaveFocus();
	});

	it("opens on today when the scheduled day has passed", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.setSystemTime(new Date(2035, 5, 20, 12, 0));
		const screen = await render(<ScheduleHarness onSchedule={vi.fn()} scheduledAt={scheduledAt} />);
		await screen.getByRole("button", { name: "Open" }).click();
		await expect.element(screen.getByRole("button", { name: /June 20th, 2035/ })).toHaveFocus();
	});

	it("scrolls to the scheduled day in a window too short for the calendar", async () => {
		await page.viewport(1000, 380);
		onTestFinished(() => page.viewport(1280, 800));
		const screen = await render(
			<ScheduleHarness
				onSchedule={vi.fn()}
				scheduledAt={new Date(2035, 5, 30, 9, 0).toISOString()}
			/>,
		);
		await screen.getByRole("button", { name: "Open" }).click();
		const day = screen.getByRole("button", { name: /June 30th, 2035/ });
		await expect.element(day).toHaveFocus();
		await expect.element(day).toBeInViewport({ ratio: 1 });
	});

	it("puts the focus back on the button that saved when the save fails", async () => {
		const { dialog } = await openSchedule(failing("Entry is locked"));
		const save = dialog.getByRole("button", { name: "Schedule", exact: true });
		await save.click();
		await expect.element(dialog.getByText("Entry is locked")).toBeVisible();
		await expect.element(save).toHaveFocus();
	});

	it("removes the schedule, and closes", async () => {
		const onUnschedule = vi.fn(async () => undefined);
		const onSchedule = vi.fn();
		const screen = await render(<ScheduleHarness {...{ onSchedule, scheduledAt, onUnschedule }} />);
		await screen.getByRole("button", { name: "Open" }).click();
		const dialog = screen.getByRole("dialog", { name: "Change schedule" });
		await dialog.getByRole("button", { name: "Remove schedule" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(onUnschedule).toHaveBeenCalledOnce();
		expect(onSchedule).not.toHaveBeenCalled();
	});

	it("says why the schedule can't be removed, with the focus back on its button", async () => {
		const screen = await render(
			<ScheduleHarness
				onSchedule={vi.fn()}
				scheduledAt={scheduledAt}
				onUnschedule={failing("Fix invalid fields")}
			/>,
		);
		await screen.getByRole("button", { name: "Open" }).click();
		const remove = screen.getByRole("button", { name: "Remove schedule" });
		await remove.click();
		await expect.element(screen.getByText("Fix invalid fields")).toBeVisible();
		await expect.element(remove).toHaveFocus();
	});

	it("offers to remove only a schedule there is, to someone who may", async () => {
		const screen = await render(<ScheduleHarness onSchedule={vi.fn()} onUnschedule={vi.fn()} />);
		await screen.getByRole("button", { name: "Open" }).click();
		await expect
			.element(screen.getByRole("dialog", { name: "Schedule publication" }))
			.toBeVisible();
		expect(screen.getByRole("button", { name: "Remove schedule" }).query()).toBeNull();
		await screen.unmount();

		const mayNot = await render(<ScheduleHarness onSchedule={vi.fn()} scheduledAt={scheduledAt} />);
		await mayNot.getByRole("button", { name: "Open" }).click();
		await expect.element(mayNot.getByRole("dialog", { name: "Change schedule" })).toBeVisible();
		expect(mayNot.getByRole("button", { name: "Remove schedule" }).query()).toBeNull();
	});

	it("shows a refused request in the dialog's error banner, not on the time", async () => {
		const { dialog } = await openSchedule(vi.fn().mockRejectedValue(new Error("Entry is locked")));
		await dialog.getByRole("button", { name: "Schedule", exact: true }).click();

		await expect
			.element(dialog.getByRole("alert").filter({ hasText: "Entry is locked" }))
			.toBeVisible();
		const time = dialog.getByRole("group", { name: "Time" });
		expect(time.getByText("Entry is locked").query()).toBeNull();
		await expect
			.element(time.getByRole("textbox", { name: "Hour" }))
			.not.toHaveAttribute("aria-invalid");
	});

	it("refuses to close while the schedule is being saved", async () => {
		let finish: () => void = () => {};
		const onSchedule = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const { dialog } = await openSchedule(onSchedule);
		await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
		await vi.waitFor(() => expect(onSchedule).toHaveBeenCalled());

		await userEvent.keyboard("{Escape}");
		await pressOutside("bottom");
		await expect.element(dialog).toHaveAttribute("data-open");

		finish();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("keeps a changed time through a press outside, and closes when unchanged", async () => {
		const { screen, dialog } = await openSchedule();

		await pressOutside("bottom");
		await expect.element(dialog).not.toBeInTheDocument();

		await screen.getByRole("button", { name: "Open" }).click();
		await expect.element(dialog).toBeVisible();
		await dialog.getByRole("textbox", { name: "Minute" }).fill("45");
		await pressOutside("bottom");
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog.getByRole("textbox", { name: "Minute" })).toHaveValue("45");

		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
	});
});

describe("PublicationDateDialog", () => {
	it("opens on the publication date", async () => {
		const { dialog } = await openPublicationDate();
		await expect.element(dialog.getByRole("button", { name: /June 15th, 2035/ })).toHaveFocus();
	});

	it("shows a refused save in the dialog's error banner, not on the time", async () => {
		const { dialog } = await openPublicationDate(failing("Entry is locked"));
		await dialog.getByRole("textbox", { name: "Minute" }).fill("45");
		await dialog.getByRole("button", { name: "Save date" }).click();

		await expect
			.element(dialog.getByRole("alert").filter({ hasText: "Entry is locked" }))
			.toBeVisible();
		const time = dialog.getByRole("group", { name: "Time" });
		expect(time.getByText("Entry is locked").query()).toBeNull();
		await expect
			.element(time.getByRole("textbox", { name: "Minute" }))
			.not.toHaveAttribute("aria-invalid");
		// Every control was disabled while the save ran, so focus has to be brought back.
		await expect.element(dialog.getByRole("button", { name: "Save date" })).toHaveFocus();
	});

	it("refuses to close while the date is being saved", async () => {
		let finish: () => void = () => {};
		const onPublishedAtChange = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const { dialog } = await openPublicationDate(onPublishedAtChange);
		await dialog.getByRole("textbox", { name: "Minute" }).fill("45");
		await dialog.getByRole("button", { name: "Save date" }).click();
		await vi.waitFor(() => expect(onPublishedAtChange).toHaveBeenCalled());

		await userEvent.keyboard("{Escape}");
		await pressOutside("bottom");
		await expect.element(dialog).toHaveAttribute("data-open");

		finish();
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("keeps a changed date through a press outside, and closes when unchanged", async () => {
		const { screen, dialog } = await openPublicationDate();

		await pressOutside("bottom");
		await expect.element(dialog).not.toBeInTheDocument();

		await screen.getByRole("button", { name: /Change publication date/ }).click();
		await expect.element(dialog).toBeVisible();
		await dialog.getByRole("textbox", { name: "Minute" }).fill("45");
		await pressOutside("bottom");
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog.getByRole("textbox", { name: "Minute" })).toHaveValue("45");
	});
});
