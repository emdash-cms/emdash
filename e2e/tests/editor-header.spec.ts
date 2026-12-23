/**
 * Editing what the page shows above the body, in the header itself: tags, bylines and the
 * publication date. Each test creates its own collection, taxonomy and bylines, and checks
 * what the server kept.
 */

import type { Page } from "@playwright/test";

import { test, expect } from "../fixtures";

interface ServerInfo {
	token: string;
	baseUrl: string;
}

interface Setup {
	collection: string;
	entryId: string;
	taxonomy: string;
	bylines: { first: string; second: string };
	send: (method: "get" | "post" | "put" | "delete", url: string, body?: unknown) => Promise<any>;
	cleanup: () => Promise<void>;
}

const BYLINE_NAMES = { first: "Noor Haddad", second: "Priya Raman" };

async function createHeaderCollection(page: Page, serverInfo: ServerInfo): Promise<Setup> {
	const id = crypto.randomUUID().slice(0, 8);
	const collection = `header_${id}`;
	const taxonomy = `topics_${id}`;
	const headers = {
		Authorization: `Bearer ${serverInfo.token}`,
		"X-EmDash-Request": "1",
		Origin: serverInfo.baseUrl,
	};
	const send: Setup["send"] = async (method, url, body) => {
		const response = await page.request[method](url, { headers, data: body });
		expect(response.ok(), `${method} ${url}: ${await response.text()}`).toBe(true);
		return (await response.json()).data;
	};

	const undo: (() => Promise<unknown>)[] = [];
	const cleanup = async () => {
		for (const step of undo.toReversed()) await step();
	};
	try {
		await send("post", "/_emdash/api/schema/collections", {
			slug: collection,
			label: "Stories",
			labelSingular: "Story",
			supports: ["drafts"],
			routable: false,
		});
		undo.push(() => send("delete", `/_emdash/api/schema/collections/${collection}?force=true`));
		for (const field of [
			{ slug: "title", label: "Title", type: "string" },
			{ slug: "excerpt", label: "Excerpt", type: "text" },
			{ slug: "content", label: "Content", type: "portableText" },
		]) {
			await send("post", `/_emdash/api/schema/collections/${collection}/fields`, field);
		}
		await send("post", "/_emdash/api/taxonomies", {
			name: taxonomy,
			label: "Topics",
			labelSingular: "Topic",
			hierarchical: false,
			collections: [collection],
		});
		undo.push(() => send("delete", `/_emdash/api/taxonomies/${taxonomy}`));
		for (const label of ["Climate", "Transport"]) {
			await send("post", `/_emdash/api/taxonomies/${taxonomy}/terms`, {
				slug: label.toLowerCase(),
				label,
			});
		}
		const bylines = { first: "", second: "" };
		for (const key of ["first", "second"] as const) {
			const byline = await send("post", "/_emdash/api/admin/bylines", {
				slug: `${key}-${id}`,
				displayName: `${BYLINE_NAMES[key]} ${id}`,
				isGuest: true,
			});
			bylines[key] = byline.id;
			undo.push(() => send("delete", `/_emdash/api/admin/bylines/${byline.id}`));
		}
		await send("put", `/_emdash/api/schema/collections/${collection}`, {
			titleField: "title",
			editorLayout: { header: ["terms", "title", "excerpt", "bylines", "publishedAt"] },
		});
		const entry = await send("post", `/_emdash/api/content/${collection}`, {
			slug: "a-story",
			data: { title: "A story", excerpt: "What happened." },
		});
		return { collection, taxonomy, bylines, send, cleanup, entryId: entry.item.id };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

function header(page: Page) {
	return page.locator("[data-emdash-editor-header]");
}

/** The remove button of a topic or byline in the header, which is there as long as it's chosen. */
function chosen(page: Page, name: string) {
	return header(page).getByRole("button", { name: new RegExp(`^Remove ${name}`) });
}

async function savedTerms(setup: Setup, entryId = setup.entryId): Promise<string[]> {
	const data = await setup.send(
		"get",
		`/_emdash/api/content/${setup.collection}/${entryId}/terms/${setup.taxonomy}`,
	);
	return data.terms.map((term: { label: string }) => term.label).toSorted();
}

test.describe("Editing in the header", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
		await admin.dismissOnboardingModal();
	});

	test("adds, creates and removes topics, and keeps them after a reload", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createHeaderCollection(page, serverInfo);
		try {
			await admin.goToEditContent(setup.collection, setup.entryId);
			await header(page).getByRole("combobox", { name: "Add topic" }).click();

			const search = page.locator('input[role="combobox"]');
			await expect(search).toBeFocused();
			await page.getByRole("option", { name: "Climate" }).click();
			// The list keeps its rows, so the next one doesn't slide under the pointer.
			await expect(page.getByRole("option", { name: "Climate" })).toHaveAttribute(
				"aria-selected",
				"true",
			);
			await search.fill("Night trains");
			await page.getByRole("option", { name: /Create .Night trains./ }).click();
			await expect(chosen(page, "Night trains")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(header(page).getByRole("combobox", { name: "Add topic" })).toBeFocused();
			await expect.poll(() => savedTerms(setup)).toEqual(["Climate", "Night trains"]);

			await chosen(page, "Climate").click();
			await expect.poll(() => savedTerms(setup)).toEqual(["Night trains"]);

			await page.reload();
			await expect(chosen(page, "Night trains")).toBeVisible();
			await expect(chosen(page, "Climate")).toHaveCount(0);
		} finally {
			await setup.cleanup();
		}
	});

	test("shows the same topics as the settings panel", async ({ admin, page, serverInfo }) => {
		const setup = await createHeaderCollection(page, serverInfo);
		try {
			await admin.goToEditContent(setup.collection, setup.entryId);
			const panel = page.locator('aside[aria-label="Settings"]');
			await header(page).getByRole("combobox", { name: "Add topic" }).click();
			await page.getByRole("option", { name: "Transport" }).click();
			await page.keyboard.press("Escape");

			await expect(panel.getByText("Transport")).toBeVisible();
			await panel.getByRole("button", { name: "Remove Transport" }).click();
			await expect(chosen(page, "Transport")).toHaveCount(0);
			await expect.poll(() => savedTerms(setup)).toEqual([]);
		} finally {
			await setup.cleanup();
		}
	});

	test("writes and saves a new entry from the keyboard, with a topic", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createHeaderCollection(page, serverInfo);
		try {
			await admin.goto(`/content/${setup.collection}/new`);
			await expect(page.getByRole("textbox", { name: "Title" })).toBeFocused();
			await page.keyboard.type("Written today");
			await page.keyboard.press("ArrowDown");
			await page.keyboard.type("What happened today.");
			await page.keyboard.press("ArrowDown");
			await page.keyboard.type("It rained.");

			await header(page).getByRole("combobox", { name: "Add topic" }).press("Enter");
			await page.keyboard.type("clim");
			await expect(page.getByRole("option", { name: "Climate" })).toBeVisible();
			await page.keyboard.press("Enter");
			await page.keyboard.press("Escape");
			await expect(chosen(page, "Climate")).toBeVisible();

			await page.keyboard.press("ControlOrMeta+s");
			await expect(page).toHaveURL(new RegExp(`/content/${setup.collection}/[0-9A-Z]{26}`));
			const entryId = new URL(page.url()).pathname.split("/").at(-1)!;
			await expect(chosen(page, "Climate")).toBeVisible();
			expect(await savedTerms(setup, entryId)).toEqual(["Climate"]);
			const { item } = await setup.send(
				"get",
				`/_emdash/api/content/${setup.collection}/${entryId}`,
			);
			expect(item.data.title).toBe("Written today");
			expect(item.data.excerpt).toBe("What happened today.");
			expect(JSON.stringify(item.data.content)).toContain("It rained.");
		} finally {
			await setup.cleanup();
		}
	});

	test("adds two bylines, reorders them from the keyboard and saves the order", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createHeaderCollection(page, serverInfo);
		const savedOrder = async () => {
			const { item } = await setup.send(
				"get",
				`/_emdash/api/content/${setup.collection}/${setup.entryId}`,
			);
			return item.bylines.map((credit: { byline: { id: string } }) => credit.byline.id);
		};
		try {
			await admin.goToEditContent(setup.collection, setup.entryId);
			await header(page).getByRole("combobox", { name: "Add byline" }).click();
			const search = page.locator('input[role="combobox"]');
			for (const name of [BYLINE_NAMES.first, BYLINE_NAMES.second]) {
				await search.fill(name);
				await page.getByRole("option", { name: new RegExp(name) }).click();
			}
			await page.keyboard.press("Escape");
			await expect(chosen(page, BYLINE_NAMES.second)).toBeVisible();
			await page.keyboard.press("ControlOrMeta+s");
			await expect.poll(savedOrder).toEqual([setup.bylines.first, setup.bylines.second]);

			await header(page)
				.getByRole("button", { name: new RegExp(`^Reorder ${BYLINE_NAMES.first}`) })
				.press("Space");
			// The chip takes the arrow keys a moment after it's picked up.
			await expect(async () => {
				await page.keyboard.press("ArrowRight");
				await expect(page.getByText(/is over position 2 of 2$/)).toBeAttached({ timeout: 500 });
			}).toPass();
			await page.keyboard.press("Space");
			await page.keyboard.press("ControlOrMeta+s");
			await expect.poll(savedOrder).toEqual([setup.bylines.second, setup.bylines.first]);
		} finally {
			await setup.cleanup();
		}
	});

	test("opens the date's dialog from the header and gives the focus back", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createHeaderCollection(page, serverInfo);
		try {
			await setup.send(
				"post",
				`/_emdash/api/content/${setup.collection}/${setup.entryId}/publish`,
				{},
			);
			await admin.goToEditContent(setup.collection, setup.entryId);
			const date = header(page).getByRole("button", { name: /publication date/i });
			await date.click();
			const dialog = page.getByRole("dialog", { name: /publication date/i });
			await expect(dialog).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(date).toBeFocused();
		} finally {
			await setup.cleanup();
		}
	});
});
