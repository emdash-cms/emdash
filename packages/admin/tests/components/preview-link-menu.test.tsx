import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { EditorActions, type EditorActionsProps } from "../../src/components/ContentSettingsPanel";
import { Toasty } from "@cloudflare/kumo";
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

const originalClipboard = navigator.clipboard;
function stubClipboard(overwrite: (url: string) => Promise<void>) {
	Object.defineProperty(navigator, "clipboard", {
		value: {
			write: vi.fn((items: ClipboardItem[]) =>
				Promise.all(
					items.map((item) =>
						item.getType("text/plain").then((blob) => blob.text()),
					),
				).then(([url]) => overwrite(url)),
			),
			writeText: vi.fn((url: string) => overwrite(url)),
		},
		configurable: true,
	});
}

afterEach(() => {
	Object.defineProperty(navigator, "clipboard", { value: originalClipboard, configurable: true });
});

describe("EditorActions preview link menu", () => {
	it("keeps the plain Preview button without a link handler", async () => {
		const screen = await render(<EditorActions {...makeProps()} />);

		await expect
			.element(screen.getByRole("button", { name: "Preview", exact: true }))
			.toBeInTheDocument();
		expect(caretButton()).toBeNull();
	});

	it("splits into a Preview button and a duration menu with a handler", async () => {
		const props = makeProps({
			onCopyPreviewLink: vi.fn().mockResolvedValue("https://x.test/l"),
		});
		const screen = await render(<EditorActions {...props} />, { wrapper: Toasty });

		await expect
			.element(screen.getByRole("button", { name: "Preview", exact: true }))
			.toBeInTheDocument();
		expect(caretButton()).not.toBeNull();
	});

	it("copies the minted 7-day link, closes the menu, and toasts", async () => {
		let clipboard = "";
		stubClipboard((url) => {
			clipboard = url;
			return Promise.resolve();
		});
		const props = makeProps({ onCopyPreviewLink: vi.fn().mockResolvedValue("https://x.test/l7") });
		const screen = await render(<EditorActions {...props} />, { wrapper: Toasty });

		await page.getByRole("button", { name: "Copy a longer draft link", exact: true }).click();
		await page.getByText("Copy 7-day link").click();

		await expect.element(page.getByText("Copied a 7-day draft link")).toBeVisible();
		await vi.waitFor(() => expect(clipboard).toBe("https://x.test/l7"));
		expect(props.onCopyPreviewLink).toHaveBeenCalledWith("7d");
		expect(props.onPreview).not.toHaveBeenCalled();
		// Selecting an item closes the menu.
		await expect.element(page.getByText("Copy 7-day link")).not.toBeInTheDocument();
	});

	it("toasts failure when the clipboard rejects, without a copied toast", async () => {
		stubClipboard(() => Promise.reject(new Error("denied")));
		const props = makeProps({ onCopyPreviewLink: vi.fn().mockResolvedValue("https://x.test/l7") });
		await render(<EditorActions {...props} />, { wrapper: Toasty });

		await page.getByRole("button", { name: "Copy a longer draft link", exact: true }).click();
		await page.getByText("Copy 7-day link").click();

		await expect.element(page.getByText("Couldn't copy a draft link")).toBeVisible();
		await expect.element(page.getByText("Copied a 7-day draft link")).not.toBeInTheDocument();
	});
});
