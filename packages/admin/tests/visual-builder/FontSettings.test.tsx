import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FontSettings } from "../../src/components/settings/FontSettings";
import { render } from "../utils/render";
import { createMockFetch } from "../utils/test-helpers";

const FONTS_URL = "/_emdash/api/visual-builder/fonts";

describe("FontSettings", () => {
	let mockFetch: ReturnType<typeof createMockFetch>;
	let spy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		mockFetch = createMockFetch().on("GET", FONTS_URL, {
			data: {
				fonts: ["inter", "sans-serif", "serif"],
				defaults: ["inter", "sans-serif", "serif"],
				custom: false,
			},
		});
		spy = vi.fn(globalThis.fetch);
		globalThis.fetch = spy as typeof fetch;
	});

	afterEach(() => {
		mockFetch.restore();
	});

	function puts() {
		return spy.mock.calls
			.filter(([, init]) => init?.method === "PUT")
			.map(([input, init]) => ({ url: String(input), body: JSON.parse(String(init?.body)) }));
	}

	it("lists the site's fonts and saves an added font as an identifier", async () => {
		mockFetch.on("PUT", FONTS_URL, {
			data: {
				fonts: ["inter", "sans-serif", "serif", "lora"],
				defaults: ["inter", "sans-serif", "serif"],
				custom: true,
			},
		});
		const screen = await render(<FontSettings />);
		for (const id of ["inter", "sans-serif", "serif"]) {
			await expect.element(screen.getByText(id, { exact: true })).toBeInTheDocument();
		}

		await screen.getByRole("textbox", { name: "Add a font" }).fill("lora");
		await screen.getByRole("button", { name: "Add font" }).click();
		await screen.getByRole("button", { name: "Save", exact: true }).click();

		await vi.waitFor(() => expect(puts()).toHaveLength(1));
		expect(puts()[0]).toEqual({
			url: FONTS_URL,
			body: { fonts: ["inter", "sans-serif", "serif", "lora"] },
		});
	});

	it("refuses a typed font name and adds nothing", async () => {
		const screen = await render(<FontSettings />);
		await expect.element(screen.getByText("inter", { exact: true })).toBeInTheDocument();

		await screen.getByRole("textbox", { name: "Add a font" }).fill("Comic Sans MS");
		await screen.getByRole("button", { name: "Add font" }).click();

		await expect.element(screen.getByText(/lowercase identifier/)).toBeInTheDocument();
		expect(screen.getByText("Comic Sans MS").elements()).toHaveLength(0);
		expect(puts()).toHaveLength(0);
	});
});
