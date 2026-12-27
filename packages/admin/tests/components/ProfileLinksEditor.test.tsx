import * as React from "react";
import { describe, expect, it } from "vitest";

import "../../dist/styles.css";
import { ProfileLinksEditor } from "../../src/components/settings/ProfileLinksEditor.js";
import { render } from "../utils/render.tsx";

describe("ProfileLinksEditor validation", () => {
	it("shows custom-label validation on the label field", async () => {
		const screen = await render(<ProfileLinksEditor links={[]} onChange={() => {}} />);

		await screen.getByRole("button", { name: "Add Profile Link" }).click();
		await screen.getByRole("combobox", { name: "Platform" }).click();
		await screen.getByRole("option", { name: "Custom URL" }).click();
		const label = screen.getByRole("textbox", { name: "Link Label" });
		const value = screen.getByRole("textbox", { name: "URL, Handle, or ID" });
		await value.fill("https://example.com");
		await screen.getByRole("button", { name: "Add", exact: true }).click();

		await expect.element(label).toHaveAttribute("aria-invalid", "true");
		await expect.element(value).not.toHaveAttribute("aria-invalid", "true");
		await expect.element(screen.getByText("Label is required for custom links")).toBeVisible();
	});

	it("shows the profile-value validation message on the value field", async () => {
		const screen = await render(<ProfileLinksEditor links={[]} onChange={() => {}} />);

		await screen.getByRole("button", { name: "Add Profile Link" }).click();
		await screen.getByRole("combobox", { name: "Platform" }).click();
		await screen.getByRole("option", { name: "Custom URL" }).click();
		await screen.getByRole("textbox", { name: "Link Label" }).fill("Personal site");
		const value = screen.getByRole("textbox", { name: "URL, Handle, or ID" });
		await value.fill("javascript:alert(1)");
		await screen.getByRole("button", { name: "Add", exact: true }).click();

		await expect.element(value).toHaveAttribute("aria-invalid", "true");
		await expect.element(screen.getByText("URL must use http or https scheme")).toBeVisible();
	});
});
