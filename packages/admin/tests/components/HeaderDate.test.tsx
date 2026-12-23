import { Toasty } from "@cloudflare/kumo";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { HeaderDate, type HeaderDateProps } from "../../src/components/editor-layout/HeaderDate.js";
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
			.toHaveAccessibleName(/^Change schedule: .*Scheduled for Jan 5, 2027/);
	});
});
