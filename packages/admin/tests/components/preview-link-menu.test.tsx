import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { EditorActions, type EditorActionsProps } from "../../src/components/ContentSettingsPanel";
import { render } from "../utils/render";

function makeProps(overrides: Partial<EditorActionsProps> = {}): EditorActionsProps {
	return {
		collectionLabel: "Post",
		isNew: false,
		isDirty: false,
		isSaving: false,
		isLive: false,
		hasPendingChanges: false,
		liveViewUrl: null,
		supportsPreview: true,
		isLoadingPreview: false,
		onPreview: vi.fn(),
		onPublish: vi.fn(),
		onUnpublish: vi.fn(),
		...overrides,
	};
}

const caretButton = () =>
	document.querySelector("button[aria-label='Copy a longer draft link']");

describe("EditorActions preview link menu", () => {
	it("keeps the plain Preview button without a link handler", async () => {
		const screen = await render(<EditorActions {...makeProps()} />);

		await expect
			.element(screen.getByRole("button", { name: "Preview", exact: true }))
			.toBeInTheDocument();
		expect(caretButton()).toBeNull();
	});

	it("splits into a Preview button and a duration menu with a handler", async () => {
		const props = makeProps({ onCopyPreviewLink: vi.fn().mockResolvedValue(undefined) });
		const screen = await render(<EditorActions {...props} />);

		await expect
			.element(screen.getByRole("button", { name: "Preview", exact: true }))
			.toBeInTheDocument();
		expect(caretButton()).not.toBeNull();
	});

	it("copies a 7-day link and shows the copied state, leaving Preview untouched", async () => {
		const props = makeProps({ onCopyPreviewLink: vi.fn().mockResolvedValue(undefined) });
		await render(<EditorActions {...props} />);

		await page
			.getByRole("button", { name: "Copy a longer draft link", exact: true })
			.click();
		const item = page.getByText("Copy 7-day link");
		await expect.element(item).toBeVisible();
		await item.click();

		expect(props.onCopyPreviewLink).toHaveBeenCalledWith("7d");
		expect(props.onPreview).not.toHaveBeenCalled();
		await expect.element(page.getByText("Copied 7-day link")).toBeVisible();
	});

	it("shows Copied only after minting resolves", async () => {
		let resolveMint: () => void = () => {};
		const props = makeProps({
			onCopyPreviewLink: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveMint = resolve;
					}),
			),
		});
		await render(<EditorActions {...props} />);

		await page
			.getByRole("button", { name: "Copy a longer draft link", exact: true })
			.click();
		const item = page.getByText("Copy 24-hour link");
		await expect.element(item).toBeVisible();
		await item.click();

		// The label only flips once the handler resolves, never on the click.
		await expect.element(page.getByText("Copy 24-hour link")).toBeVisible();
		resolveMint();
		await expect.element(page.getByText("Copied 24-hour link")).toBeVisible();
	});
});
