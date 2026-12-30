import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { permissionsFor } from "../utils/permissions.js";
import { render } from "../utils/render.tsx";

const mockApiFetch = vi.fn();

vi.mock("../../src/lib/api/client", async () => {
	const actual = await vi.importActual("../../src/lib/api/client");
	return {
		...actual,
		apiFetch: (path: unknown, ...rest: unknown[]) => mockApiFetch(String(path), ...rest),
	};
});

const { DeviceAuthorizePage } = await import("../../src/components/DeviceAuthorizePage");

const editor = {
	id: "user-1",
	email: "editor@example.com",
	name: "Editor",
	role: 40,
	permissions: permissionsFor(40),
};

function respondWith(lookup: Response) {
	mockApiFetch.mockImplementation((input: string) => {
		if (input.endsWith("/auth/me")) return Promise.resolve(Response.json({ data: editor }));
		if (input.includes("/oauth/device/authorize?")) return Promise.resolve(lookup);
		if (input.endsWith("/oauth/device/authorize")) {
			return Promise.resolve(Response.json({ data: { authorized: true } }));
		}
		return Promise.reject(new Error(`Unexpected request: ${input}`));
	});
}

function approvalsSent() {
	return mockApiFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === "POST");
}

describe("DeviceAuthorizePage", () => {
	const originalUrl = window.location.href;
	// Authorize only responds while the page is in front of the user, and
	// whether the test page has focus depends on how the runner shows it.
	let hasFocus: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		mockApiFetch.mockReset();
		window.history.replaceState(null, "", "/_emdash/admin/device?code=ABCD-EFGH");
		hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
	});

	afterEach(() => {
		hasFocus.mockRestore();
		window.history.replaceState(null, "", originalUrl);
	});

	it("lists the scopes that will be granted and those withheld before approval", async () => {
		respondWith(
			Response.json({
				data: {
					requestedScopes: ["content:read", "admin"],
					grantedScopes: ["content:read"],
				},
			}),
		);

		const screen = await render(<DeviceAuthorizePage />);

		const granted = screen.getByRole("region", {
			name: "This device is requesting permission to use:",
		});
		await expect.element(granted.getByText("Content Read")).toBeInTheDocument();
		expect(granted.getByText("Admin", { exact: true }).query()).toBeNull();

		const withheld = screen.getByRole("region", {
			name: "Also requested, but not available to your role:",
		});
		await expect.element(withheld.getByText("Admin", { exact: true })).toBeInTheDocument();

		await expect.element(screen.getByRole("button", { name: "Authorize" })).toBeEnabled();
	});

	it("normalizes a code supplied in the URL before looking it up", async () => {
		window.history.replaceState(null, "", "/_emdash/admin/device?code=%20abcd-efgh%20");
		respondWith(
			Response.json({
				data: { requestedScopes: ["content:read"], grantedScopes: ["content:read"] },
			}),
		);

		const screen = await render(<DeviceAuthorizePage />);

		await expect.element(screen.getByRole("button", { name: "Authorize" })).toBeEnabled();
		expect(mockApiFetch).toHaveBeenCalledWith(
			"/_emdash/api/oauth/device/authorize?user_code=ABCDEFGH",
		);
	});

	it("disables approval and explains an unknown code", async () => {
		respondWith(
			Response.json(
				{ error: { code: "INVALID_CODE", message: "Invalid or expired code" } },
				{ status: 400 },
			),
		);

		const screen = await render(<DeviceAuthorizePage />);

		await expect
			.element(screen.getByText("This code is invalid or has already been used."))
			.toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Authorize" })).toBeDisabled();
	});

	it("disables approval when the viewer's role permits none of the requested scopes", async () => {
		respondWith(Response.json({ data: { requestedScopes: ["admin"], grantedScopes: [] } }));

		const screen = await render(<DeviceAuthorizePage />);

		await expect
			.element(
				screen.getByText("Your role does not permit any of the permissions this device requested."),
			)
			.toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Authorize" })).toBeDisabled();
	});

	describe("approve guard", () => {
		const grantable = () =>
			Response.json({
				data: { requestedScopes: ["content:read"], grantedScopes: ["content:read"] },
			});
		const press = (key = false) =>
			document.body.dispatchEvent(
				key
					? new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
					: new PointerEvent("pointerdown", { bubbles: true }),
			);
		const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

		it("ignores Authorize until the request has been in front of the user for a second", async () => {
			respondWith(grantable());

			const screen = await render(<DeviceAuthorizePage />);
			const authorize = screen.getByRole("button", { name: "Authorize" });
			await expect.element(authorize).toHaveAttribute("aria-disabled", "true");

			// A press that lands the moment the request appears, as the second
			// press of a double-click does when the first one uncovered the page.
			press();
			(authorize.element() as HTMLButtonElement).click();
			expect(approvalsSent()).toHaveLength(0);

			await expect.element(authorize, { timeout: 5000 }).not.toHaveAttribute("aria-disabled");
			(authorize.element() as HTMLButtonElement).click();
			await expect.element(screen.getByText("Device authorized")).toBeInTheDocument();
			expect(approvalsSent()).toHaveLength(1);
		});

		it("does not count time spent behind another window", async () => {
			hasFocus.mockReturnValue(false);
			respondWith(grantable());

			const screen = await render(<DeviceAuthorizePage />);
			const authorize = screen.getByRole("button", { name: "Authorize" });
			await expect.element(authorize).toHaveAttribute("aria-disabled", "true");

			await wait(1500);
			await expect.element(authorize).toHaveAttribute("aria-disabled", "true");
			(authorize.element() as HTMLButtonElement).click();
			expect(approvalsSent()).toHaveLength(0);

			hasFocus.mockReturnValue(true);
			window.dispatchEvent(new Event("focus"));
			await expect.element(authorize, { timeout: 5000 }).not.toHaveAttribute("aria-disabled");
		});

		it("starts the wait again on every pointer or key press, so repeating one never approves", async () => {
			respondWith(grantable());

			const screen = await render(<DeviceAuthorizePage />);
			const authorize = screen.getByRole("button", { name: "Authorize" });
			await expect.element(authorize).toHaveAttribute("aria-disabled", "true");

			for (let presses = 0; presses < 5; presses++) {
				await wait(400);
				press(presses % 2 === 1);
				(authorize.element() as HTMLButtonElement).click();
			}
			expect(approvalsSent()).toHaveLength(0);

			await expect.element(authorize, { timeout: 5000 }).not.toHaveAttribute("aria-disabled");
		});
	});
});
