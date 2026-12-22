import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { I18nProvider } from "@lingui/react";
import { RouterContextProvider } from "@tanstack/react-router";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ContentEditor, type FieldDescriptor } from "../src/components/ContentEditor";

import "../dist/styles.css";
import type { AdminManifest, ContentItem } from "../src/lib/api";
import { loadMessages } from "../src/locales/loadMessages";
import { LocaleDirectionProvider } from "../src/locales/LocaleDirectionProvider.js";
import { createAdminRouter } from "../src/router";
import { render } from "./utils/render.tsx";
import { createTestQueryClient } from "./utils/test-helpers.tsx";

const fields: Record<string, FieldDescriptor> = {
	title: { kind: "string", label: "Title" },
};

function item(published: boolean): ContentItem {
	return {
		id: "post-mobile",
		type: "posts",
		slug: "mobile-post",
		status: published ? "published" : "draft",
		locale: "en",
		translationGroup: null,
		data: { title: "Mobile toolbar" },
		authorId: "user-1",
		primaryBylineId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		publishedAt: published ? "2026-01-01T00:00:00Z" : null,
		scheduledAt: null,
		liveRevisionId: published ? "live" : null,
		draftRevisionId: published ? "live" : null,
	};
}

async function renderDirectEditor(
	entry: ContentItem,
	locale = "en",
	options: {
		saveError?: { message: string; token: number };
		supportsPreview?: boolean;
		autosave?: boolean;
		isAutosaving?: boolean;
		isNew?: boolean;
		supportsRevisions?: boolean;
		manifest?: AdminManifest;
		canComment?: boolean;
	} = {},
) {
	const router = createAdminRouter(createTestQueryClient());
	const messages = locale === "en" ? {} : await loadMessages(locale);
	i18n.loadAndActivate({ locale, messages });
	const screen = await render(
		<I18nProvider i18n={i18n}>
			<LocaleDirectionProvider>
				<Toasty>
					<RouterContextProvider router={router}>
						<ContentEditor
							collection="posts"
							collectionLabel="Post"
							fields={fields}
							item={options.isNew ? undefined : entry}
							isNew={options.isNew}
							manifest={options.manifest}
							currentUser={options.canComment ? { id: "user-1", role: 40 } : undefined}
							supportsDrafts
							supportsRevisions={options.supportsRevisions}
							supportsPreview={options.supportsPreview}
							saveError={options.saveError}
							onAutosave={options.autosave ? () => undefined : undefined}
							isAutosaving={options.isAutosaving}
							onSave={() => undefined}
							onPublish={() => undefined}
							onUnpublish={() => undefined}
						/>
					</RouterContextProvider>
				</Toasty>
			</LocaleDirectionProvider>
		</I18nProvider>,
	);
	return { screen, toolbar: document.querySelector<HTMLElement>("[data-emdash-editor-bar]")! };
}

function rects(toolbar: HTMLElement) {
	return [...toolbar.querySelectorAll<HTMLElement>(":scope button, :scope a")]
		.filter((element) => element.getClientRects().length > 0)
		.map((element) => ({
			name: element.getAttribute("aria-label") ?? element.textContent?.trim(),
			rect: element.getBoundingClientRect(),
		}));
}

function expectSingleRow(toolbar: HTMLElement) {
	const buttons = rects(toolbar);
	const tops = new Set(buttons.map(({ rect }) => Math.round(rect.top + rect.height / 2)));
	expect(tops.size).toBe(1);
	expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
}

function actionGrid(toolbar: HTMLElement) {
	return toolbar.querySelector<HTMLElement>("[data-emdash-editor-actions]")!;
}

function actionRects(toolbar: HTMLElement) {
	return rects(actionGrid(toolbar));
}

function expectOneActionRow(toolbar: HTMLElement) {
	const grid = actionGrid(toolbar);
	const buttons = actionRects(toolbar);
	expect(new Set(buttons.map(({ rect }) => Math.round(rect.top))).size).toBe(1);
	const edges = grid.getBoundingClientRect();
	for (const { rect } of buttons) {
		expect(rect.left).toBeGreaterThanOrEqual(edges.left - 0.5);
		expect(rect.right).toBeLessThanOrEqual(edges.right + 0.5);
	}
	expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
	return grid;
}

afterEach(async () => {
	vi.unstubAllGlobals();
	await page.viewport(1280, 800);
	i18n.loadAndActivate({ locale: "en", messages: {} });
});

describe("ContentEditor mobile action bar", () => {
	it("does not announce a new entry as saved", async () => {
		const { screen } = await renderDirectEditor(item(false), "en", { isNew: true });
		await expect
			.element(screen.getByRole("status").filter({ hasText: "Not saved yet" }))
			.toHaveTextContent("Not saved yet");
		expect(
			screen
				.getByRole("status")
				.filter({ hasText: /^Saved$/ })
				.query(),
		).toBeNull();
	});

	it("gives Publish twice the width of the other actions on a clean draft", async () => {
		await page.viewport(390, 800);
		const { toolbar } = await renderDirectEditor(item(false));
		const grid = expectOneActionRow(toolbar);
		const buttons = actionRects(toolbar);
		const publish = buttons.find(({ name }) => name === "Publish now" || name === "Publish");
		const settings = buttons.find(({ name }) => name === "Show settings");
		expect(publish).toBeDefined();
		expect(settings).toBeDefined();
		expect(toolbar.textContent).not.toContain("Saved");
		const gap = Number.parseFloat(getComputedStyle(grid).columnGap);
		expect(publish!.rect.width).toBeCloseTo(settings!.rect.width * 2 + gap, 0);
		expect(grid.clientWidth).toBeGreaterThanOrEqual(toolbar.clientWidth - 24);
	});

	it("keeps autosaving actions in place while editing a draft", async () => {
		await page.viewport(390, 800);
		const { toolbar, screen } = await renderDirectEditor(item(false), "en", {
			autosave: true,
			isAutosaving: true,
			supportsRevisions: true,
		});
		const before = actionRects(toolbar).map(({ rect }) => [
			rect.x,
			rect.y,
			rect.width,
			rect.height,
		]);
		await screen.getByRole("textbox", { name: "Title" }).fill("Unsaved draft");
		expect(
			actionRects(toolbar).map(({ rect }) => [rect.x, rect.y, rect.width, rect.height]),
		).toEqual(before);
		expect(actionRects(toolbar)).toHaveLength(2);
	});

	it.each(["published-with-changes", "scheduled"])(
		"fits %s actions on one row at 320px",
		async (state) => {
			await page.viewport(320, 800);
			const entry =
				state === "published-with-changes"
					? { ...item(true), draftRevisionId: "changed" }
					: { ...item(false), scheduledAt: "2026-12-01T10:00:00Z" };
			const { toolbar } = await renderDirectEditor(entry);
			expectOneActionRow(toolbar);
			const actions = actionRects(toolbar);
			const publish = actions.find(({ name }) => name?.startsWith("Publish"))!;
			const settings = actions.find(({ name }) => name === "Show settings")!;
			expect(publish.rect.width).toBeGreaterThan(settings.rect.width);
		},
	);

	it("uses equal action cells for a published post", async () => {
		await page.viewport(390, 800);
		const { toolbar } = await renderDirectEditor(item(true));
		const grid = expectOneActionRow(toolbar);
		const buttons = actionRects(toolbar);
		for (const name of ["Unpublish Post", "Live View", "Show settings"]) {
			expect(buttons.find(({ name: found }) => found === name)).toBeDefined();
		}
		const actionButtons = buttons.filter(
			({ name }) => name !== "Save" && name !== "Saved" && !name?.startsWith("Back to"),
		);
		expect(actionButtons).toHaveLength(3);
		for (const { rect } of actionButtons) {
			expect(rect.width).toBeCloseTo(actionButtons[0]!.rect.width, 0);
		}
		const byPosition = actionButtons.toSorted((a, b) => a.rect.left - b.rect.left);
		expect(byPosition.map(({ name }) => name)).toEqual([
			"Unpublish Post",
			"Live View",
			"Show settings",
		]);
		expect(byPosition[0]!.rect.left).toBeCloseTo(grid.getBoundingClientRect().left, 0);
		expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
		expect(grid.clientWidth).toBeGreaterThanOrEqual(toolbar.clientWidth - 24);
	});

	it("keeps every action on one row at 320px, with Publish readable", async () => {
		await page.viewport(320, 800);
		const { toolbar, screen } = await renderDirectEditor(
			{ ...item(true), draftRevisionId: "changed" },
			"en",
			{ supportsPreview: true, canComment: true },
		);
		await screen.getByRole("textbox", { name: "Title" }).fill("Unsaved title");
		await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeVisible();
		expectOneActionRow(toolbar);
		expect(actionRects(toolbar).map(({ name }) => name)).toHaveLength(6);
		for (const { rect } of actionRects(toolbar)) expect(rect.width).toBeGreaterThanOrEqual(24);
		const label = screen
			.getByRole("button", { name: "Publish changes" })
			.getByText("Publish", { exact: true })
			.element();
		expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
		const settings = screen.getByRole("button", { name: "Show settings", exact: true }).first();
		await settings.click();
		await expect.element(screen.getByRole("button", { name: "Close settings" })).toBeVisible();
		await screen.getByRole("button", { name: "Close settings" }).click();
		await expect
			.element(screen.getByRole("navigation", { name: "Settings" }))
			.not.toBeInTheDocument();
	});

	it("keeps a narrow tablet toolbar horizontal with square secondary actions", async () => {
		await page.viewport(768, 800);
		const { toolbar, screen } = await renderDirectEditor(item(false));
		screen.container.style.width = "600px";
		await expect.poll(() => toolbar.clientWidth).toBe(600);
		expectSingleRow(toolbar);
		const settings = screen
			.getByRole("button", { name: "Show settings", exact: true })
			.first()
			.element()
			.getBoundingClientRect();
		expect(settings.width).toBeCloseTo(settings.height, 0);
	});

	it("does not wrap the desktop action row", async () => {
		await page.viewport(1280, 800);
		const { toolbar } = await renderDirectEditor(item(false));
		expectSingleRow(toolbar);
	});

	it("fits the translated publish action at 320px", async () => {
		await page.viewport(320, 800);
		const { toolbar, screen } = await renderDirectEditor(item(false), "de");
		expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
		const publish = actionRects(toolbar).find(
			({ name }) => name === "Jetzt veröffentlichen" || name === "Veröffentlichen",
		);
		expect(publish).toBeDefined();
		const publishButton = [
			...actionGrid(toolbar).querySelectorAll<HTMLElement>("button[aria-label]"),
		].find(
			(button) =>
				button.getClientRects().length > 0 && button.getAttribute("aria-label") === publish!.name,
		)!;
		const publishRect = publishButton.getBoundingClientRect();
		const visibleLabel = [...publishButton.querySelectorAll<HTMLElement>("span")].find(
			(span) =>
				span.childElementCount === 0 &&
				span.getClientRects().length > 0 &&
				Boolean(span.textContent),
		)!;
		expect(
			visibleLabel.getBoundingClientRect().left + visibleLabel.getBoundingClientRect().width / 2,
		).toBeCloseTo(publishRect.left + publishRect.width / 2, 0);
		const caret = [...publishButton.querySelectorAll<SVGElement>("svg")].at(-1)!;
		expect(caret.getBoundingClientRect().right).toBeLessThanOrEqual(publishRect.right);
		expect(publishRect.right - caret.getBoundingClientRect().right).toBeCloseTo(8, 0);
		expect(visibleLabel.getBoundingClientRect().right).toBeLessThan(
			caret.getBoundingClientRect().left,
		);
		const extendedLabel = "Veröffentlichen mit einer sehr langen Beschriftung";
		i18n.load("de", { [msg`Publish`.id!]: extendedLabel });
		await expect
			.element(
				screen
					.getByRole("button", { name: "Jetzt veröffentlichen", exact: true })
					.getByText(extendedLabel, { exact: true }),
			)
			.toBeVisible();
		const label = screen
			.getByRole("button", { name: "Jetzt veröffentlichen", exact: true })
			.getByText(extendedLabel, { exact: true })
			.element();
		expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
		expect(label.getBoundingClientRect().right).toBeLessThan(caret.getBoundingClientRect().left);
		expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
	});

	it("keeps the Arabic action row within the RTL viewport", async () => {
		await page.viewport(390, 800);
		const { toolbar } = await renderDirectEditor(item(false), "ar");
		expect(document.documentElement.dir).toBe("rtl");
		expectOneActionRow(toolbar);
		expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
	});

	it("shows a dismissible full-width save error below the bar on mobile and desktop", async () => {
		function SaveErrorHarness() {
			const [error, setError] = React.useState<{ message: string; token: number } | undefined>({
				message: "The server rejected this save.",
				token: 1,
			});
			return (
				<>
					<button
						type="button"
						onClick={() => setError({ message: "The server rejected this save.", token: 2 })}
					>
						Retry error
					</button>
					<button type="button" onClick={() => setError(undefined)}>
						Clear error
					</button>
					<ContentEditor
						collection="posts"
						collectionLabel="Post"
						fields={fields}
						item={item(false)}
						supportsDrafts
						saveError={error}
						onSave={() => undefined}
						onPublish={() => undefined}
						onUnpublish={() => undefined}
					/>
				</>
			);
		}

		const router = createAdminRouter(createTestQueryClient());
		const renderHarness = async () =>
			render(
				<LocaleDirectionProvider>
					<Toasty>
						<RouterContextProvider router={router}>
							<SaveErrorHarness />
						</RouterContextProvider>
					</Toasty>
				</LocaleDirectionProvider>,
			);
		await page.viewport(390, 800);
		const screen = await renderHarness();
		for (const width of [390, 1280]) {
			await page.viewport(width, 800);
			await expect
				.poll(() => {
					const toolbar = document.querySelector<HTMLElement>("[data-emdash-editor-bar]")!;
					const bannerRect = screen.getByRole("alert").element().getBoundingClientRect();
					const barRect = toolbar.getBoundingClientRect();
					return (
						barRect.width === width &&
						bannerRect.top >= barRect.bottom - 1 &&
						Math.abs(bannerRect.width - barRect.width) < 1
					);
				})
				.toBe(true);
		}
		await screen.getByRole("button", { name: "Dismiss save error" }).click();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		await screen.getByRole("button", { name: "Retry error" }).click();
		await expect.element(screen.getByRole("alert")).toBeVisible();
		await screen.getByRole("button", { name: "Clear error" }).click();
		expect(document.querySelector('[role="alert"]')).toBeNull();
	});

	it("keeps the mobile settings sheet open and retains focus inside it when a plugin panel saves", async () => {
		await page.viewport(390, 800);
		const manifest: AdminManifest = {
			version: "1.0.0",
			hash: "test",
			authMode: "passkey",
			collections: {
				posts: {
					label: "Posts",
					labelSingular: "Post",
					supports: ["drafts"],
					hasSeo: false,
					fields: { title: { kind: "string", label: "Title" } },
				},
			},
			taxonomies: [],
			plugins: {
				commerce: {
					enabled: true,
					adminMode: "blocks",
					editorPanels: [{ id: "pricing", title: "Pricing", route: "pricing" }],
				},
			},
		};
		let panelCalls = 0;
		const fetchMock = vi.fn<typeof fetch>(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.includes("/plugin-extensions/commerce/panel/pricing")) {
				panelCalls++;
				if (panelCalls === 1) {
					return Response.json({
						data: {
							blocks: [
								{ type: "header", text: "Variant pricing" },
								{
									type: "form",
									block_id: "pricing-v1",
									fields: [
										{
											type: "text_input",
											action_id: "price",
											label: "Price",
											initial_value: "1800",
										},
									],
									submit: { action_id: "save", label: "Save pricing" },
								},
							],
						},
					});
				}
				return Response.json({
					data: {
						blocks: [
							{
								type: "form",
								fields: [
									{
										type: "text_input",
										action_id: "price",
										label: "Price",
										initial_value: "2400",
									},
								],
								submit: { action_id: "save", label: "Save pricing" },
							},
							{ type: "section", text: "Saved: $24.00" },
						],
						toast: { type: "success", message: "Pricing saved" },
					},
				});
			}
			return Response.json({ data: { taxonomies: [], items: [], nextCursor: null } });
		});
		vi.stubGlobal("fetch", fetchMock);

		const { screen } = await renderDirectEditor(item(false), "en", { manifest });
		await userEvent.click(
			screen.getByRole("button", { name: "Show settings", exact: true }).first(),
		);
		const sheet = screen.getByRole("navigation", { name: "Settings" });
		await expect.element(sheet).toBeVisible();

		await userEvent.click(sheet.getByRole("button", { name: "Pricing" }));
		const price = sheet.getByRole("textbox", { name: "Price" });
		await expect.element(price).toBeVisible();
		await price.fill("2400");
		await userEvent.keyboard("{Enter}");

		await expect.element(sheet.getByText("Saved: $24.00")).toBeVisible();
		expect(sheet.element()).not.toHaveAttribute("inert");
		expect(sheet.element().contains(document.activeElement)).toBe(true);

		await userEvent.tab();
		const updatedPrice = sheet.getByRole("textbox", { name: "Price" });
		expect(document.activeElement).toBe(updatedPrice.element());

		const backdrop = document.querySelector<HTMLElement>("[data-sidebar-backdrop]");
		expect(backdrop).not.toBeNull();
		await userEvent.click(backdrop!, { position: { x: 20, y: 200 } });
		await expect
			.element(screen.getByRole("navigation", { name: "Settings", includeHidden: true }))
			.toHaveAttribute("inert");
	});
});
