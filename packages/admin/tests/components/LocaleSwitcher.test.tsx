import * as React from "react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { LocaleSwitcher } from "../../src/components/LocaleSwitcher.js";
import { render } from "../utils/render.tsx";

import "../../dist/styles.css";

function Switcher({ showAll = false }: { showAll?: boolean }) {
	const [locale, setLocale] = React.useState("zh-Hant");
	return (
		<LocaleSwitcher
			locales={["en", "zh", "zh-Hant", "ja"]}
			defaultLocale="en"
			value={locale}
			onChange={setLocale}
			showAll={showAll}
		/>
	);
}

describe("LocaleSwitcher", () => {
	it("keeps regional locale labels and excludes all locales unless enabled", async () => {
		const screen = await render(<Switcher />);
		const trigger = screen.getByRole("combobox", { name: "Locale", exact: true });
		await expect.element(trigger).toHaveTextContent("ZH-HANT");
		await trigger.click();
		await expect
			.element(page.getByRole("option", { name: "EN (default)", exact: true }))
			.toBeVisible();
		await expect
			.element(page.getByRole("option", { name: "All locales", exact: true }))
			.not.toBeInTheDocument();
		await page.getByRole("option", { name: "JA", exact: true }).click();
		await expect.element(trigger).toHaveTextContent("JA");
	});

	it("can select all locales and return to a specific locale", async () => {
		const screen = await render(<Switcher showAll />);
		const trigger = screen.getByRole("combobox", { name: "Locale", exact: true });
		await trigger.click();
		await page.getByRole("option", { name: "All locales", exact: true }).click();
		await expect.element(trigger).toHaveTextContent("All locales");
		await trigger.click();
		await page.getByRole("option", { name: "ZH-HANT", exact: true }).click();
		await expect.element(trigger).toHaveTextContent("ZH-HANT");
	});
});
