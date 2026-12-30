import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../dist/styles.css";
import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.js";

const ROLE_EDITOR = 40;
const ROLE_ADMIN = 50;

const currentUser = vi.hoisted(() => ({ role: 50 }));
const coreUpdate = vi.hoisted(() => ({ current: "1.7.0", latest: "1.7.1" }));
const fetchCoreUpdateStatus = vi.hoisted(() =>
	vi.fn(async () => ({
		current: coreUpdate.current,
		latest: coreUpdate.latest,
		updateAvailable: true,
		checkedAt: "2026-12-01T00:00:00.000Z",
	})),
);

vi.mock("../../src/lib/api/current-user.js", () => ({
	useCurrentUser: () => ({
		data: {
			id: "user-1",
			email: "user@example.com",
			role: currentUser.role,
			permissions: permissionsFor(currentUser.role),
		},
		isLoading: false,
	}),
}));

vi.mock("../../src/lib/api/core-update.js", () => ({ fetchCoreUpdateStatus }));

const { CoreUpdateBanner } = await import("../../src/components/CoreUpdateBanner.js");

const TITLE = "A new version of EmDash is ready";

/** Waits until the latest status request has resolved and React has rendered it. */
async function settleStatusRequest() {
	await vi.waitFor(() => expect(fetchCoreUpdateStatus).toHaveBeenCalled());
	await fetchCoreUpdateStatus.mock.results.at(-1)?.value;
	await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("CoreUpdateBanner", () => {
	beforeEach(() => {
		localStorage.clear();
		currentUser.role = ROLE_ADMIN;
		coreUpdate.current = "1.7.0";
		coreUpdate.latest = "1.7.1";
		fetchCoreUpdateStatus.mockClear();
	});

	afterEach(() => {
		localStorage.clear();
		vi.restoreAllMocks();
	});

	it("shows an admin the new version with a link to its release notes", async () => {
		const screen = await render(<CoreUpdateBanner />);

		const banner = screen.getByRole("region", { name: TITLE });
		await expect.element(banner).toBeVisible();
		await expect.element(banner.getByText("1.7.1")).toBeVisible();
		await expect
			.element(banner.getByRole("link", { name: /Release notes/ }))
			.toHaveAttribute("href", "https://github.com/emdash-cms/emdash/releases/tag/emdash%401.7.1");
	});

	it("copies the update command without the shell prompt", async () => {
		const clipboardWrite = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
		const screen = await render(<CoreUpdateBanner />);

		const copyButton = screen.getByRole("button", { name: "Copy update command" });
		await expect.element(copyButton).toBeVisible();
		await copyButton.click();

		await vi.waitFor(() =>
			expect(clipboardWrite).toHaveBeenCalledWith("npx upgrade-emdash@latest"),
		);
	});

	it("stays dismissed for that version and returns for a newer one", async () => {
		const first = await render(<CoreUpdateBanner />);
		await expect.element(first.getByRole("region", { name: TITLE })).toBeVisible();
		await first.getByRole("button", { name: "Dismiss" }).click();
		await expect.element(first.getByRole("region", { name: TITLE })).not.toBeInTheDocument();
		await first.unmount();

		fetchCoreUpdateStatus.mockClear();
		const remounted = await render(<CoreUpdateBanner />);
		await settleStatusRequest();
		await expect.element(remounted.getByRole("region", { name: TITLE })).not.toBeInTheDocument();
		await remounted.unmount();

		coreUpdate.latest = "1.8.0";
		const newer = await render(<CoreUpdateBanner />);
		const banner = newer.getByRole("region", { name: TITLE });
		await expect.element(banner).toBeVisible();
		await expect.element(banner.getByText("1.8.0")).toBeVisible();
	});

	it("shows nothing to a non-admin", async () => {
		currentUser.role = ROLE_EDITOR;
		const screen = await render(<CoreUpdateBanner />);
		await new Promise((resolve) => setTimeout(resolve, 20));

		await expect.element(screen.getByRole("region", { name: TITLE })).not.toBeInTheDocument();
		expect(screen.container.textContent).toBe("");
		expect(fetchCoreUpdateStatus).not.toHaveBeenCalled();
	});
});
