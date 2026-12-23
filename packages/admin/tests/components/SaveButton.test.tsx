import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { SaveButton } from "../../src/components/SaveButton";
import { render } from "../utils/render.tsx";

function shownPart(): string | undefined {
	return document.querySelector<HTMLElement>("[data-shown]")?.dataset.part;
}

/** Collects each part the button shows, in order. */
function recordShownParts(): () => Array<string | undefined> {
	const parts = [shownPart()];
	const observer = new MutationObserver(() => {
		if (shownPart() !== parts.at(-1)) parts.push(shownPart());
	});
	observer.observe(document.body, { subtree: true, childList: true, attributes: true });
	return () => {
		observer.disconnect();
		return parts;
	};
}

describe("SaveButton", () => {
	it("shows 'Save' when dirty and not saving", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
	});

	it("transitions to Saving while save progress is active", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={true} />);
		const button = screen.getByRole("button", { name: "Saving..." });
		await expect.element(button).toBeDisabled();
		await expect.element(button).toHaveAttribute("aria-busy", "true");
		expect(screen.getByRole("status").element().textContent).toBe("Saving...");
	});

	it("transitions to Saved when clean", async () => {
		const screen = await render(<SaveButton isDirty={false} isSaving={false} />);
		const button = screen.getByRole("button", { name: "Saved" });
		await expect.element(button).toBeDisabled();
		expect(screen.getByRole("status").element().textContent).toBe("Saved");
	});

	it("has aria-busy when saving", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={true} />);
		await expect.element(screen.getByRole("button")).toHaveAttribute("aria-busy", "true");
	});

	it("does not have aria-busy when not saving", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		await expect.element(screen.getByRole("button")).toHaveAttribute("aria-busy", "false");
	});

	it("can render without a second live region", async () => {
		const screen = await render(<SaveButton isDirty={false} isSaving={false} announce={false} />);
		await expect.element(screen.getByRole("button", { name: "Saved" })).toBeInTheDocument();
		expect(screen.container.querySelector('span[role="status"][aria-live="polite"]')).toBeNull();
	});

	it("keeps one width from Save through the spinner and the check to Saved", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		const button = screen.getByRole("button").element();
		const width = () => button.getBoundingClientRect().width;
		const dirtyWidth = width();
		expect(dirtyWidth).toBeGreaterThan(0);

		await screen.rerender(<SaveButton isDirty={true} isSaving={true} />);
		await vi.waitFor(() => expect(shownPart()).toBe("spinner"));
		expect(width()).toBe(dirtyWidth);

		await screen.rerender(<SaveButton isDirty={false} isSaving={false} />);
		await vi.waitFor(() => expect(shownPart()).toBe("check"));
		expect(width()).toBe(dirtyWidth);

		await vi.waitFor(() => expect(shownPart()).toBe("saved"), { timeout: 3000 });
		expect(width()).toBe(dirtyWidth);
		await expect.element(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
	});

	it("goes straight to the check when the save is quick", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		const parts = recordShownParts();
		await screen.rerender(<SaveButton isDirty={true} isSaving={true} />);
		await screen.rerender(<SaveButton isDirty={false} isSaving={false} />);
		await vi.waitFor(() => expect(shownPart()).toBe("saved"), { timeout: 3000 });
		expect(parts()).toEqual(["save", "check", "saved"]);
	});

	it("goes back to Save without a check when the save fails", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		const parts = recordShownParts();
		await screen.rerender(<SaveButton isDirty={true} isSaving={true} />);
		await vi.waitFor(() => expect(shownPart()).toBe("spinner"));
		await screen.rerender(<SaveButton isDirty={true} isSaving={false} />);
		await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
		expect(parts()).toEqual(["save", "spinner", "save"]);
	});

	it("drops the check as soon as there's something new to save", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} />);
		await screen.rerender(<SaveButton isDirty={true} isSaving={true} />);
		await screen.rerender(<SaveButton isDirty={false} isSaving={false} />);
		await vi.waitFor(() => expect(shownPart()).toBe("check"));
		await screen.rerender(<SaveButton isDirty={true} isSaving={false} />);
		expect(shownPart()).toBe("save");
		await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
	});

	it("submits once and keeps focus while it saves", async () => {
		const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
		const form = (isSaving: boolean) => (
			<form onSubmit={onSubmit}>
				<input aria-label="Title" />
				<SaveButton type="submit" isDirty={true} isSaving={isSaving} />
			</form>
		);
		const screen = await render(form(false));
		const button = screen.getByRole("button").element() as HTMLButtonElement;
		button.focus();
		button.click();
		expect(onSubmit).toHaveBeenCalledOnce();

		await screen.rerender(form(true));
		button.click();
		expect(document.activeElement).toBe(button);
		await screen.getByRole("textbox", { name: "Title" }).click();
		await userEvent.keyboard("{Enter}");
		expect(onSubmit).toHaveBeenCalledOnce();
	});

	it("leaves after it confirms the save when it's only there to save", async () => {
		const onLeave = vi.fn();
		const props = { transient: true, onLeave };
		const screen = await render(<SaveButton {...props} isDirty={false} isSaving={false} />);
		expect(screen.getByRole("button").query()).toBeNull();

		await screen.rerender(<SaveButton {...props} isDirty={true} isSaving={false} />);
		await screen.rerender(<SaveButton {...props} isDirty={true} isSaving={true} />);
		await screen.rerender(<SaveButton {...props} isDirty={false} isSaving={false} />);
		await vi.waitFor(() => expect(shownPart()).toBe("check"));
		expect(onLeave).not.toHaveBeenCalled();

		await vi.waitFor(() => expect(screen.getByRole("button").query()).toBeNull(), {
			timeout: 3000,
		});
		expect(onLeave).toHaveBeenCalledOnce();
	});

	it("respects external disabled prop", async () => {
		const screen = await render(<SaveButton isDirty={true} isSaving={false} disabled={true} />);
		await expect.element(screen.getByRole("button")).toBeDisabled();
	});
});
