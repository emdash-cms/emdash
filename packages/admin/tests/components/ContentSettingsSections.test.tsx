import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
	ContentSettingsSection,
	ContentSettingsSections,
	useSettingsTab,
	useSettingsTabShown,
	type SettingsReveal,
} from "../../src/components/ContentSettingsSections";
import {
	EMPTY_LIST_LAYOUT,
	type EditorSectionId,
	type EditorTabId,
	type ListLayout,
} from "../../src/lib/admin-layout";
import { render } from "../utils/render.tsx";

type Screen = Awaited<ReturnType<typeof render>>;

function Panel({
	entry = "posts:1",
	layout = EMPTY_LIST_LAYOUT,
	shown,
	reveal = null,
	onTabShown,
	headerEnd,
	children,
}: {
	entry?: string;
	layout?: ListLayout;
	shown?: ReadonlySet<string>;
	reveal?: SettingsReveal | null;
	onTabShown?: (tab: EditorTabId) => void;
	headerEnd?: React.ReactNode;
	children: React.ReactNode;
}) {
	const [tab, setTab] = useSettingsTab(entry, reveal);
	return (
		<ContentSettingsSections
			layout={layout}
			shown={shown}
			tab={tab}
			onTabSelect={setTab}
			onTabShown={onTabShown}
			headerEnd={headerEnd}
			footer={<p>footer</p>}
		>
			{children}
		</ContentSettingsSections>
	);
}

function sections(...ids: EditorSectionId[]) {
	return ids.map((id) => (
		<ContentSettingsSection key={id} id={id}>
			{id}
		</ContentSettingsSection>
	));
}

const EVERY_TAB = sections("revisions", "seo", "outline", "publish");

function tabNames(screen: Screen): string[] {
	return screen
		.getByRole("tab")
		.elements()
		.map((tab) => tab.textContent ?? "");
}

function sectionTexts(container: Element): string[] {
	return Array.from(
		container.querySelectorAll<HTMLElement>("section[data-settings-section]"),
		(section) => section.textContent ?? "",
	);
}

describe("ContentSettingsSections", () => {
	it("renders the Details sections in the layout's order", async () => {
		const screen = await render(
			<Panel layout={{ order: ["bylines", "publish", "url-language"], hidden: [] }}>
				{sections("publish", "url-language", "bylines")}
			</Panel>,
		);

		expect(sectionTexts(screen.container)).toEqual(["bylines", "publish", "url-language"]);
	});

	it("takes the default order from the section catalog, and keeps plugin panels in Details", async () => {
		const screen = await render(
			<Panel>
				{sections("revisions", "plugin:forms:summary", "seo", "bylines", "outline", "publish")}
			</Panel>,
		);

		expect(tabNames(screen)).toEqual(["Details", "Outline", "SEO", "Revisions"]);
		expect(sectionTexts(screen.getByRole("tabpanel", { name: "Details" }).element())).toEqual([
			"publish",
			"bylines",
			"plugin:forms:summary",
		]);
	});

	it("orders the tabs as the user ordered their sections, and opens the first", async () => {
		const screen = await render(
			<Panel layout={{ order: ["revisions", "publish", "seo"], hidden: ["outline"] }}>
				{EVERY_TAB}
			</Panel>,
		);

		expect(tabNames(screen)).toEqual(["Revisions", "Details", "SEO"]);
		await expect.element(screen.getByRole("tabpanel", { name: "Revisions" })).toBeVisible();
	});

	it("leaves hidden sections out but always renders Publish", async () => {
		const screen = await render(
			<Panel layout={{ order: [], hidden: ["publish", "bylines"] }}>
				{sections("publish", "bylines", "outline")}
			</Panel>,
		);

		expect(sectionTexts(screen.container)).toEqual(["publish"]);
	});

	it("shows one tab's sections without a tab list", async () => {
		const screen = await render(
			<Panel headerEnd={<button type="button">Close settings</button>}>
				{sections("publish", "bylines")}
			</Panel>,
		);

		expect(screen.getByRole("tablist").query()).toBeNull();
		expect(screen.getByRole("tabpanel").query()).toBeNull();
		await expect.element(screen.getByText("publish")).toBeVisible();
		await expect.element(screen.getByRole("button", { name: "Close settings" })).toBeVisible();
	});

	it("keeps Details, and its footer, when no section is in it", async () => {
		const screen = await render(<Panel>{sections("outline")}</Panel>);

		expect(tabNames(screen)).toEqual(["Details", "Outline"]);
		await expect.element(screen.getByText("footer")).toBeVisible();
	});

	it("moves between tabs with the arrow keys and reports the open one", async () => {
		const onTabShown = vi.fn();
		const screen = await render(<Panel onTabShown={onTabShown}>{EVERY_TAB}</Panel>);
		await screen.getByRole("tab", { name: "Details" }).click();

		await userEvent.keyboard("{ArrowRight}{Enter}");
		await expect.element(screen.getByRole("tab", { name: "Outline" })).toHaveFocus();
		await expect.element(screen.getByRole("tabpanel", { name: "Outline" })).toBeVisible();
		await expect.element(screen.getByText("footer")).not.toBeVisible();
		expect(onTabShown).toHaveBeenLastCalledWith("outline");
	});

	it("mounts the outline and the revisions when they first open", async () => {
		const mounted = vi.fn();
		function Mounts({ name }: { name: string }) {
			React.useEffect(() => mounted(name), [name]);
			return <p>{name}</p>;
		}
		const screen = await render(
			<Panel>
				{(["publish", "outline", "seo", "revisions"] as const).map((id) => (
					<ContentSettingsSection key={id} id={id}>
						<Mounts name={id} />
					</ContentSettingsSection>
				))}
			</Panel>,
		);
		expect(mounted.mock.calls.flat()).toEqual(["publish", "seo"]);

		await screen.getByRole("tab", { name: "Revisions" }).click();
		await expect.element(screen.getByText("revisions", { exact: true })).toBeVisible();
		await screen.getByRole("tab", { name: "Details" }).click();
		await screen.getByRole("tab", { name: "Revisions" }).click();
		expect(mounted.mock.calls.flat()).toEqual(["publish", "seo", "revisions"]);
	});

	it("keeps what was typed in a tab, and tells it whether it is open", async () => {
		function Seo() {
			return <input aria-label="SEO Title" data-shown={useSettingsTabShown()} />;
		}
		const screen = await render(
			<Panel>
				{sections("publish")}
				<ContentSettingsSection id="seo">
					<Seo />
				</ContentSettingsSection>
			</Panel>,
		);

		await screen.getByRole("tab", { name: "SEO" }).click();
		const title = screen.getByLabelText("SEO Title");
		await title.fill("Typed");
		await screen.getByRole("tab", { name: "Details" }).click();
		await expect.element(title).not.toBeVisible();
		await expect.element(title).toHaveAttribute("data-shown", "false");

		await screen.getByRole("tab", { name: "SEO" }).click();
		await expect.element(title).toHaveValue("Typed");
		await expect.element(title).toHaveAttribute("data-shown", "true");
	});

	it("keeps the open tab, and its focus, while a Details section comes and goes", async () => {
		const panel = (loaded: boolean) => (
			<Panel layout={{ order: ["taxonomies", "seo", "publish"], hidden: [] }}>
				{loaded && sections("taxonomies")}
				{sections("publish", "seo")}
				<ContentSettingsSection id="url-language">
					<input aria-label="Slug" />
				</ContentSettingsSection>
			</Panel>
		);
		const screen = await render(panel(false));
		expect(tabNames(screen)).toEqual(["Details", "SEO"]);
		await screen.getByLabelText("Slug").click();

		await screen.rerender(panel(true));
		await expect.element(screen.getByText("taxonomies")).toBeVisible();
		await expect.element(screen.getByLabelText("Slug")).toHaveFocus();

		await screen.rerender(panel(false));
		await expect.element(screen.getByLabelText("Slug")).toHaveFocus();
		expect(tabNames(screen)).toEqual(["Details", "SEO"]);
	});

	it("opens each entry on its first tab, unless a reveal asks for another", async () => {
		const panel = (entry: string, reveal: SettingsReveal | null = null) => (
			<Panel entry={entry} reveal={reveal}>
				{EVERY_TAB}
			</Panel>
		);
		const screen = await render(panel("posts:1"));
		await screen.getByRole("tab", { name: "Revisions" }).click();
		await expect.element(screen.getByRole("tabpanel", { name: "Revisions" })).toBeVisible();

		await screen.rerender(panel("posts:2"));
		await expect.element(screen.getByRole("tabpanel", { name: "Details" })).toBeVisible();

		await screen.rerender(panel("posts:1"));
		await expect.element(screen.getByRole("tabpanel", { name: "Details" })).toBeVisible();

		await screen.rerender(panel("posts:3", { section: "seo", token: 1 }));
		await expect.element(screen.getByRole("tabpanel", { name: "SEO" })).toBeVisible();
	});

	it("opens a revealed section's tab once per request, even a tab the user hid", async () => {
		const panel = (reveal: SettingsReveal | null) => (
			<Panel
				layout={{ order: [], hidden: ["seo"] }}
				shown={new Set(reveal ? [reveal.section] : [])}
				reveal={reveal}
			>
				{EVERY_TAB}
			</Panel>
		);
		const screen = await render(panel(null));
		expect(tabNames(screen)).toEqual(["Details", "Outline", "Revisions"]);

		const request = { section: "seo", token: 1 };
		await screen.rerender(panel(request));
		await expect.element(screen.getByRole("tabpanel", { name: "SEO" })).toBeVisible();

		await screen.getByRole("tab", { name: "Outline" }).click();
		await screen.rerender(panel(request));
		await expect.element(screen.getByRole("tabpanel", { name: "Outline" })).toBeVisible();

		await screen.rerender(panel({ section: "bylines", token: 2 }));
		await expect.element(screen.getByRole("tabpanel", { name: "Details" })).toBeVisible();
	});

	it("tells a field that it lost focus when a reveal hides its tab", async () => {
		const onBlur = vi.fn();
		const panel = (reveal: SettingsReveal | null) => (
			<Panel reveal={reveal}>
				<ContentSettingsSection id="publish">
					<input aria-label="Slug" onBlur={onBlur} />
				</ContentSettingsSection>
				{sections("seo")}
			</Panel>
		);
		const screen = await render(panel(null));
		await screen.getByLabelText("Slug").click();

		await screen.rerender(panel({ section: "seo", token: 1 }));
		await expect.element(screen.getByRole("tabpanel", { name: "SEO" })).toBeVisible();
		expect(onBlur).toHaveBeenCalledOnce();
	});

	it("opens the tab of the first value the browser won't submit", async () => {
		const screen = await render(
			<form>
				<Panel>
					<ContentSettingsSection id="publish">
						<div data-editorial-field="price">
							<input aria-label="Price" required />
						</div>
						<input aria-label="Weight" required />
					</ContentSettingsSection>
					{sections("seo")}
				</Panel>
				<button type="submit">Save</button>
			</form>,
		);
		await screen.getByRole("tab", { name: "SEO" }).click();

		await screen.getByRole("button", { name: "Save" }).click();

		await expect.element(screen.getByRole("tabpanel", { name: "Details" })).toBeVisible();
		await expect.element(screen.getByLabelText("Price")).toHaveFocus();
	});
});
