import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { ApiResponseError } from "../../../src/lib/api/client.js";
import type { CacheInvalidateRequest, CacheInvalidateResult } from "../../../src/lib/api/index.js";
import { render } from "../../utils/render.js";

const mockInvalidateCache =
	vi.fn<(input: CacheInvalidateRequest) => Promise<CacheInvalidateResult>>();

vi.mock("../../../src/lib/api/index.js", async () => {
	const actual = await vi.importActual("../../../src/lib/api/index.js");
	return {
		...actual,
		invalidateCache: (input: CacheInvalidateRequest) => mockInvalidateCache(input),
	};
});

const { CacheSettings } = await import("../../../src/components/settings/CacheSettings.js");

function Wrapper({ children }: { children: React.ReactNode }) {
	return <Toasty>{children}</Toasty>;
}

async function renderCacheSettings() {
	return render(<CacheSettings />, { wrapper: Wrapper });
}

beforeEach(() => {
	vi.clearAllMocks();
	mockInvalidateCache.mockResolvedValue({
		routeCache: "invalidated",
		objectCache: "invalidated",
		tags: ["posts", "emdash:settings"],
		paths: [],
	});
});

describe("CacheSettings", () => {
	it("confirms and sends an all-content invalidation without the all tag by default", async () => {
		const screen = await renderCacheSettings();

		await expect
			.element(screen.getByRole("heading", { name: "Cache", level: 1 }))
			.toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();

		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect.poll(() => mockInvalidateCache.mock.calls).toEqual([[{ all: true }]]);
		await expect.element(screen.getByText("EmDash caches refreshed")).toBeInTheDocument();
	});

	it("also invalidates tag 'all' when the checkbox in the confirmation dialog is checked", async () => {
		const screen = await renderCacheSettings();

		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();

		const checkbox = dialog.getByRole("checkbox");
		checkbox.element().focus();
		await userEvent.keyboard(" ");
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => mockInvalidateCache.mock.calls)
			.toEqual([[{ all: true }], [{ tags: ["all"] }]]);
		await expect.element(screen.getByText("EmDash caches refreshed")).toBeInTheDocument();
	});

	it("reports partial completion and retries only the 'all' tag when the second call fails", async () => {
		mockInvalidateCache
			.mockResolvedValueOnce({
				routeCache: "invalidated",
				objectCache: "invalidated",
				tags: ["posts", "emdash:settings"],
				paths: [],
			})
			.mockRejectedValueOnce(new ApiResponseError(500, "CACHE_INVALIDATE_FAILED", "Provider error"))
			.mockResolvedValueOnce({
				routeCache: "invalidated",
				objectCache: "not_requested",
				tags: ["all"],
				paths: [],
			});

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();

		const checkbox = dialog.getByRole("checkbox");
		checkbox.element().focus();
		await userEvent.keyboard(" ");

		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(
				dialog.getByText(
					'EmDash content and chrome caches were refreshed, but refreshing pages tagged "all" failed. Try again to retry only the "all" tag.',
				),
			)
			.toBeVisible();

		const retry = dialog.getByRole("button", { name: 'Retry "all" tag' });
		retry.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => mockInvalidateCache.mock.calls)
			.toEqual([[{ all: true }], [{ tags: ["all"] }], [{ tags: ["all"] }]]);
		await expect.element(screen.getByText('Refreshed pages tagged "all"')).toBeInTheDocument();
	});

	it("shows not-configured toast on Refresh all pages when neither cache is configured", async () => {
		mockInvalidateCache.mockResolvedValue({
			routeCache: "not_configured",
			objectCache: "not_configured",
			tags: ["posts", "emdash:settings"],
			paths: [],
		});

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();

		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(screen.getByText("Caching is not configured on this site"))
			.toBeInTheDocument();
		await expect.element(screen.getByText("EmDash caches refreshed")).not.toBeInTheDocument();
	});

	it("validates path input before calling the API and refreshes a valid path", async () => {
		const screen = await renderCacheSettings();

		const input = screen.getByLabelText("Page path");
		const submit = screen.getByRole("button", { name: "Refresh path" });

		await userEvent.click(submit);
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Enter a path starting with /.");
		expect(mockInvalidateCache).not.toHaveBeenCalled();

		await userEvent.fill(input, "blog");
		await userEvent.click(submit);
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Path must start with a single / (for example /blog).");
		expect(mockInvalidateCache).not.toHaveBeenCalled();

		await userEvent.fill(input, "//evil.example/path");
		await userEvent.click(submit);
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Path must start with a single / (for example /blog).");
		expect(mockInvalidateCache).not.toHaveBeenCalled();

		await userEvent.fill(input, "/blog?page=2");
		await userEvent.click(submit);
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Path cannot include a query string or fragment.");
		expect(mockInvalidateCache).not.toHaveBeenCalled();

		await userEvent.fill(input, "/blog");
		await userEvent.click(submit);

		await expect.poll(() => mockInvalidateCache.mock.calls).toEqual([[{ paths: ["/blog"] }]]);
		await expect.element(screen.getByText("Refreshed \u2068/blog\u2069")).toBeInTheDocument();
		await expect.element(input).toHaveValue("");
	});

	it("shows a route-cache not configured toast on path refresh even when objectCache is not_requested", async () => {
		mockInvalidateCache.mockResolvedValue({
			routeCache: "not_configured",
			objectCache: "not_requested",
			tags: [],
			paths: ["/blog", "/blog/"],
		});

		const screen = await renderCacheSettings();
		await userEvent.fill(screen.getByLabelText("Page path"), "/blog");
		await userEvent.click(screen.getByRole("button", { name: "Refresh path" }));

		await expect
			.element(screen.getByText("Route caching is not configured on this site"))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Refreshed \u2068/blog\u2069")).not.toBeInTheDocument();
	});

	it("preserves path input and shows a localized error toast when path refresh fails", async () => {
		mockInvalidateCache.mockRejectedValue(
			new ApiResponseError(500, "CACHE_INVALIDATE_FAILED", "Raw provider failure"),
		);

		const screen = await renderCacheSettings();
		const input = screen.getByLabelText("Page path");
		await userEvent.fill(input, "/blog");
		await userEvent.click(screen.getByRole("button", { name: "Refresh path" }));

		await expect.element(screen.getByText("Failed to refresh path")).toBeInTheDocument();
		await expect
			.element(screen.getByText("The cache invalidation request failed."))
			.toBeInTheDocument();
		await expect.element(input).toHaveValue("/blog");
	});

	it("reports partial completion details in the dialog when a later purge batch fails", async () => {
		mockInvalidateCache.mockRejectedValueOnce(
			new ApiResponseError(500, "CACHE_INVALIDATE_FAILED", "Partial failure", {
				partial: true,
				completedPurges: 2,
			}),
		);

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(
				dialog.getByText(
					"Cache invalidation failed after 2 purge requests already completed. Earlier purges remain cleared; avoid repeating broad refreshes unless needed.",
				),
			)
			.toBeVisible();
	});

	it("shows a completed toast with audit notice when path refresh succeeds but audit logging fails", async () => {
		mockInvalidateCache.mockRejectedValue(
			new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure", {
				invalidated: true,
				routeCache: "invalidated",
				objectCache: "not_requested",
			}),
		);

		const screen = await renderCacheSettings();
		await userEvent.fill(screen.getByLabelText("Page path"), "/blog");
		await userEvent.click(screen.getByRole("button", { name: "Refresh path" }));

		await expect.element(screen.getByText("Refreshed \u2068/blog\u2069")).toBeInTheDocument();
		await expect
			.element(screen.getByText("Caches were refreshed, but recording the audit log entry failed."))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Failed to refresh path")).not.toBeInTheDocument();
	});

	it("shows not-configured with audit notice on path refresh when route cache is disabled and audit fails", async () => {
		mockInvalidateCache.mockRejectedValue(
			new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure", {
				invalidated: false,
				routeCache: "not_configured",
				objectCache: "not_requested",
			}),
		);

		const screen = await renderCacheSettings();
		await userEvent.fill(screen.getByLabelText("Page path"), "/blog");
		await userEvent.click(screen.getByRole("button", { name: "Refresh path" }));

		await expect
			.element(screen.getByText("Route caching is not configured on this site"))
			.toBeInTheDocument();
		await expect
			.element(screen.getByText("No cache was cleared, and recording the audit log entry failed."))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Refreshed \u2068/blog\u2069")).not.toBeInTheDocument();
	});

	it("preserves the step-1 audit notice when step 1 fails audit and step 2 fails provider", async () => {
		mockInvalidateCache
			.mockRejectedValueOnce(
				new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure", {
					invalidated: true,
					routeCache: "invalidated",
					objectCache: "invalidated",
				}),
			)
			.mockRejectedValueOnce(
				new ApiResponseError(500, "CACHE_INVALIDATE_FAILED", "Provider error"),
			);

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		const checkbox = dialog.getByRole("checkbox");
		checkbox.element().focus();
		await userEvent.keyboard(" ");
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(
				dialog.getByText(
					'EmDash content and chrome caches were refreshed (recording the audit log entry failed), and refreshing pages tagged "all" failed. Try again to retry only the "all" tag.',
				),
			)
			.toBeVisible();
		await expect.element(dialog.getByRole("button", { name: 'Retry "all" tag' })).toBeVisible();
	});

	it("does not claim caches were refreshed when step 1 had no configured cache and audit failed before step 2 failed", async () => {
		mockInvalidateCache
			.mockRejectedValueOnce(
				new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure", {
					invalidated: false,
					routeCache: "not_configured",
					objectCache: "not_configured",
				}),
			)
			.mockRejectedValueOnce(
				new ApiResponseError(500, "CACHE_INVALIDATE_FAILED", "Provider error"),
			);

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		const checkbox = dialog.getByRole("checkbox");
		checkbox.element().focus();
		await userEvent.keyboard(" ");
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.element(
				dialog.getByText(
					'No cache was configured to clear (recording the audit log entry failed), and refreshing pages tagged "all" failed. Try again to retry only the "all" tag.',
				),
			)
			.toBeVisible();
		await expect
			.element(dialog.getByText(/EmDash content and chrome caches were refreshed/))
			.not.toBeInTheDocument();
		await expect.element(dialog.getByRole("button", { name: 'Retry "all" tag' })).toBeVisible();
	});

	it("closes the refresh-all dialog without offering a retry when audit logging fails", async () => {
		mockInvalidateCache.mockRejectedValueOnce(
			new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure"),
		);

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect.poll(() => mockInvalidateCache.mock.calls).toEqual([[{ all: true }]]);
		await expect.element(screen.getByText("EmDash caches refreshed")).toBeInTheDocument();
		await expect
			.element(screen.getByText("Caches were refreshed, but recording the audit log entry failed."))
			.toBeInTheDocument();
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes the refresh-all dialog without switching to all-tag retry when the second step audit write fails", async () => {
		mockInvalidateCache
			.mockResolvedValueOnce({
				routeCache: "invalidated",
				objectCache: "invalidated",
				tags: ["posts"],
				paths: [],
			})
			.mockRejectedValueOnce(
				new ApiResponseError(500, "CACHE_INVALIDATE_AUDIT_FAILED", "Audit failure"),
			);

		const screen = await renderCacheSettings();
		await userEvent.click(screen.getByRole("button", { name: "Refresh all pages" }));
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		const checkbox = dialog.getByRole("checkbox");
		checkbox.element().focus();
		await userEvent.keyboard(" ");
		const confirm = dialog.getByRole("button", { name: "Refresh all pages" });
		confirm.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => mockInvalidateCache.mock.calls)
			.toEqual([[{ all: true }], [{ tags: ["all"] }]]);
		await expect.element(screen.getByText("EmDash caches refreshed")).toBeInTheDocument();
		await expect
			.element(screen.getByText("Caches were refreshed, but recording the audit log entry failed."))
			.toBeInTheDocument();
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
		await expect
			.element(screen.getByRole("button", { name: 'Retry "all" tag' }))
			.not.toBeInTheDocument();
	});
});
