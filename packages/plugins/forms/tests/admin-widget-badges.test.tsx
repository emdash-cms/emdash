// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pages, widgets } from "../src/admin.js";

const RecentSubmissionsWidget = widgets!["recent-submissions"]!;
const SubmissionsPage = pages!["/submissions"]!;

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn((url: string) => {
			const route = url.split("/emdash-forms/")[1];
			if (route === "forms/list") {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							success: true,
							data: {
								items: [{ id: "form-1", name: "Contact", submissionCount: 3 }],
							},
						}),
						{ status: 200 },
					),
				);
			}
			if (route === "submissions/list") {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							success: true,
							data: {
								items: ["new", "read", "archived"].map((status, index) => ({
									id: `submission-${index}`,
									formId: "form-1",
									data: { name: `Submission ${index}` },
									status,
									starred: false,
									createdAt: "2026-01-01T00:00:00.000Z",
									meta: {
										ip: null,
										userAgent: null,
										referer: null,
										country: null,
									},
								})),
							},
						}),
						{ status: 200 },
					),
				);
			}
			return Promise.reject(new Error(`Unexpected forms widget request: ${url}`));
		}),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("submission status badges", () => {
	it("renders every widget submission status without Kumo unknown-variant warnings", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		render(<RecentSubmissionsWidget />);

		await waitFor(() => {
			expect(screen.getByText("new")).toBeTruthy();
			expect(screen.getByText("read")).toBeTruthy();
			expect(screen.getByText("archived")).toBeTruthy();
		});

		expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Unknown variant"));
	});

	it("renders archived badges on the submissions table and detail without Kumo unknown-variant warnings", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		render(<SubmissionsPage />);

		await waitFor(() => {
			expect(screen.getByText("new")).toBeTruthy();
			expect(screen.getByText("read")).toBeTruthy();
			expect(screen.getByText("archived")).toBeTruthy();
		});
		expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Unknown variant"));

		warn.mockClear();
		fireEvent.click(screen.getByText("archived").closest("tr")!);

		expect(screen.getByText("Submission Detail")).toBeTruthy();
		expect(screen.getAllByText("archived")).toHaveLength(2);
		expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Unknown variant"));
	});
});
