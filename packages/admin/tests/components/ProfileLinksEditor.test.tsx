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

describe("ProfileLinksEditor WeChat links", () => {
	it("preserves sameAs and relMe intent when changing a link to WeChat", async () => {
		const initialLinks = [
			{
				id: "github-profile",
				platform: "github",
				value: "alice",
				sameAs: true,
				relMe: true,
			},
		];

		function Harness() {
			const [links, setLinks] = React.useState(initialLinks);
			return <ProfileLinksEditor links={links} onChange={setLinks} />;
		}

		const screen = await render(<Harness />);
		await screen.getByRole("button", { name: "Edit" }).click();
		await screen.getByRole("combobox", { name: "Platform" }).click();
		await screen.getByRole("option", { name: "WeChat" }).click();

		const sameAs = screen.getByRole("switch", { name: "Include in Schema.org (sameAs)" });
		const relMe = screen.getByRole("switch", { name: 'Verify identity with rel="me"' });
		await expect.element(sameAs).toBeChecked();
		await expect.element(relMe).toBeChecked();
		await expect
			.element(
				screen
					.getByText(
						"WeChat IDs are handles, not URLs, so this setting has no effect until you use an HTTPS profile URL.",
					)
					.first(),
			)
			.toBeVisible();

		await screen.getByRole("textbox", { name: "WeChat ID" }).fill("alice_wechat");
		await screen.getByRole("button", { name: "Save", exact: true }).click();

		await expect.element(screen.getByText("WeChat", { exact: true })).toBeInTheDocument();
		await screen.getByRole("button", { name: "Edit" }).click();
		await expect.element(sameAs).toBeChecked();
		await expect.element(relMe).toBeChecked();
	});
});
