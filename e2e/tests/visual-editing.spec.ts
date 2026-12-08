/**
 * Visual Editing / Inline Editor E2E Tests
 *
 * Tests the inline TipTap editor for portable text fields:
 * - Image rendering in static mode (Image.astro)
 * - Inline editor loading with image nodes
 * - Slash commands and the image picker
 * - The image toolbar, captions, and saving on image insert
 * - Click-to-edit of plain text fields
 */

import { test, expect } from "../fixtures";

const MEDIA_FILE_PATTERN = /\/_emdash\/api\/media\/file\/.+\.\w+/;
const IMAGE_BUTTON_PATTERN = /Image/;

// The seeded post with an image block has slug "post-with-image"
const POST_WITH_IMAGE_PATH = "/posts/post-with-image";

/**
 * Navigate to a page, retrying if Astro's dev server shows a compilation error.
 * This handles the transient "No cached compile metadata" race condition.
 */
async function gotoWithRetry(
	page: import("@playwright/test").Page,
	url: string,
	maxRetries = 3,
): Promise<void> {
	for (let i = 0; i < maxRetries; i++) {
		await page.goto(url);
		await page.waitForLoadState("domcontentloaded");

		// Check if the page has an Astro error overlay
		const hasError = await page.locator("text=An error occurred").count();
		if (hasError === 0) return;

		// Wait and retry — Astro needs time to compile virtual modules
		await page.waitForTimeout(2000);
	}
}

/**
 * Enable visual editing mode by setting the edit-mode cookie
 * and authenticating via dev bypass.
 */
async function enableEditMode(page: import("@playwright/test").Page): Promise<void> {
	// Authenticate first (sets session cookie)
	await page.goto("/_emdash/api/setup/dev-bypass?redirect=/");
	await page.waitForLoadState("networkidle");

	// Set the edit mode cookie
	await page.context().addCookies([
		{
			name: "emdash-edit-mode",
			value: "true",
			domain: "localhost",
			path: "/",
		},
	]);
}

/** Answers the editor's saves without storing them, so the seeded post stays as it was. */
async function stubSaves(page: import("@playwright/test").Page): Promise<void> {
	await page.route("**/_emdash/api/content/**", (route) =>
		route.request().method() === "PUT"
			? route.fulfill({ status: 200, contentType: "application/json", body: '{"data":{}}' })
			: route.continue(),
	);
}

type InlineEditorDom = HTMLElement & {
	editor: {
		state: {
			doc: {
				descendants: (
					visit: (
						node: { type: { name: string }; textContent: string; nodeSize: number },
						pos: number,
					) => boolean,
				) => void;
			};
			selection: { from: number };
		};
		commands: {
			focus: () => boolean;
			setTextSelection: (position: number | { from: number; to: number }) => boolean;
			splitBlock: () => boolean;
			insertContent: (value: string) => boolean;
			setLink: (attributes: { href: string }) => boolean;
		};
	};
};

/**
 * Selects the first word of the first paragraph, or with `newLine` puts the
 * caret on a new empty line after that paragraph, through the editor's API.
 */
async function placeSelection(
	page: import("@playwright/test").Page,
	mode: "firstWord" | "newLine",
): Promise<void> {
	await page.evaluate((selection) => {
		const { editor } = document.querySelector(".emdash-inline-editor") as InlineEditorDom;
		let paragraph: { pos: number; size: number; word: number } | undefined;
		editor.state.doc.descendants((node, pos) => {
			if (!paragraph && node.type.name === "paragraph" && node.textContent) {
				paragraph = { pos, size: node.nodeSize, word: node.textContent.indexOf(" ") };
			}
			return !paragraph;
		});
		if (!paragraph) throw new Error("No paragraph to select in");
		editor.commands.focus();
		if (selection === "firstWord") {
			editor.commands.setTextSelection({
				from: paragraph.pos + 1,
				to: paragraph.pos + 1 + paragraph.word,
			});
		} else {
			editor.commands.setTextSelection(paragraph.pos + paragraph.size - 1);
			editor.commands.splitBlock();
		}
	}, mode);
	// TipTap focuses the editor a frame later, and keys pressed before then go elsewhere.
	await expect(page.locator(".emdash-inline-editor")).toBeFocused();
}

/** Types `/image` on a new line after the first paragraph, and returns the picker it opens. */
async function openImagePicker(page: import("@playwright/test").Page) {
	await placeSelection(page, "newLine");
	await page.keyboard.type("/image");
	await expect(page.locator(".emdash-slash-menu")).toBeVisible();
	await page.keyboard.press("Enter");
	const picker = page.getByRole("dialog", { name: "Insert image" });
	await expect(picker).toBeVisible();
	return picker;
}

type SavedBody = {
	data: { body: Array<{ _type: string; caption?: string; asset?: { _ref?: string } }> };
};
type MediaList = { data: { items: Array<Record<string, unknown>> } };

/**
 * Answers the image picker's library requests with `count` copies of the
 * library's first image, named `e2e-0.png` onwards, nine to a page.
 */
async function stubLibrary(page: import("@playwright/test").Page, count: number) {
	await page.route(
		(url) => url.pathname === "/_emdash/api/media",
		async (route) => {
			const url = new URL(route.request().url());
			const pageNumber = Number(url.searchParams.get("page"));
			url.searchParams.set("page", "1");
			const response = await route.fetch({ url: url.href });
			const json = (await response.json()) as MediaList;
			const images = Array.from({ length: count }, (_, index) => ({
				...json.data.items[0],
				id: `e2e-${index}`,
				filename: `e2e-${index}.png`,
			}));
			await route.fulfill({
				response,
				json: {
					...json,
					data: { items: images.slice((pageNumber - 1) * 9, pageNumber * 9), totalCount: count },
				},
			});
		},
	);
}

/** Adds room below the post, which is shorter than the window, for the page to scroll. */
async function makeRoomToScroll(page: import("@playwright/test").Page) {
	await page.evaluate(() => {
		const spacer = document.createElement("div");
		spacer.style.height = "2000px";
		document.body.append(spacer);
	});
}

/** Wheels the page a little from its margin, beside the post. */
async function wheelPage(page: import("@playwright/test").Page) {
	const viewport = page.viewportSize()!;
	await page.mouse.move(viewport.width - 4, viewport.height / 2);
	await page.mouse.wheel(0, 120);
}

/** The editor's next save, which `stubSaves` answers without storing. */
function nextSave(page: import("@playwright/test").Page) {
	return page.waitForRequest(
		(request) =>
			request.url().includes("/_emdash/api/content/posts/") && request.method() === "PUT",
	);
}

/** Waits for an element's own animations, such as its entrance, to finish. */
async function animationsFinished(locator: import("@playwright/test").Locator): Promise<void> {
	await locator.evaluate((element) =>
		Promise.allSettled(element.getAnimations().map((animation) => animation.finished)),
	);
}

/**
 * How far the point the first element matching `selector` grows from moves
 * while it appears. Scaled around its transform origin, that point stays
 * put; scaled around anywhere else, the element slides as it grows.
 */
async function measureEntranceDrift(
	page: import("@playwright/test").Page,
	selector: string,
	appear: () => Promise<void>,
): Promise<number> {
	type Sampling = { frames: Array<{ x: number; y: number }>; done: boolean };
	await page.evaluate((target) => {
		const sampling: Sampling = { frames: [], done: false };
		(window as unknown as { __entrance: Sampling }).__entrance = sampling;
		const sample = () => {
			if (sampling.done) return;
			const element = document.querySelector(target);
			const style = element && getComputedStyle(element);
			if (element && style?.visibility === "visible") {
				// Starts the entrance over, so the first sample is its first frame however late this one is.
				if (sampling.frames.length === 0) {
					for (const animation of element.getAnimations()) animation.currentTime = 0;
				}
				const rect = element.getBoundingClientRect();
				const scale = rect.width / Number.parseFloat(style.width);
				const [originX = 0, originY = 0] = style.transformOrigin
					.split(" ")
					.map((value) => Number.parseFloat(value));
				sampling.frames.push({ x: rect.left + scale * originX, y: rect.top + scale * originY });
			}
			requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	}, selector);
	await appear();
	const element = page.locator(selector).first();
	await expect(element).toBeVisible();
	await animationsFinished(element);
	// The sampler's next frame runs first, so the last sample is the settled element.
	const frames = await page.evaluate(
		() =>
			new Promise<Sampling["frames"]>((resolve) => {
				requestAnimationFrame(() => {
					const sampling = (window as unknown as { __entrance: Sampling }).__entrance;
					sampling.done = true;
					resolve(sampling.frames);
				});
			}),
	);
	expect(frames.length).toBeGreaterThan(0);
	const last = frames.at(-1)!;
	return Math.max(...frames.map((frame) => Math.hypot(frame.x - last.x, frame.y - last.y)));
}

test.describe("Image Rendering (Static)", () => {
	test("renders image block with correct src URL", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		// The Image.astro component renders a <figure class="emdash-image"> with an <img>
		const figure = page.locator("figure.emdash-image");
		await expect(figure).toBeVisible({ timeout: 10000 });

		const img = figure.locator("img");
		await expect(img).toBeVisible();

		// The src should resolve to the media file endpoint (not a bare ULID).
		// With responsive optimization the src may be Astro's image-service URL
		// (`/_image?href=…` on Node, `/cdn-cgi/image/…` on Cloudflare) that
		// encodes the media file URL, so decode before matching.
		const src = await img.getAttribute("src");
		expect(src).toBeTruthy();
		expect(decodeURIComponent(src!)).toMatch(MEDIA_FILE_PATTERN);

		// Alt text should be set
		const alt = await img.getAttribute("alt");
		expect(alt).toBe("Test image");
	});

	test("renders text blocks around the image", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const body = page.locator("#body");
		await expect(body).toBeVisible({ timeout: 10000 });

		// Should contain the text paragraphs
		await expect(body.locator("text=Text before image.")).toBeVisible();
		await expect(body.locator("text=Text after image.")).toBeVisible();
	});
});

test.describe("First click in an image-first body", () => {
	let postId: string | undefined;

	test.beforeEach(async ({ page, serverInfo }) => {
		await enableEditMode(page);
		await stubSaves(page);

		const slug = `first-click-${crypto.randomUUID()}`;
		const headers = {
			Authorization: `Bearer ${serverInfo.token}`,
			"X-EmDash-Request": "1",
		};
		const imageId = serverInfo.mediaIds.testImage;
		const media = await page.request.get(`/_emdash/api/media/${imageId}`, { headers });
		expect(media.ok(), await media.text()).toBe(true);
		const mediaData = (await media.json()) as { data: { item: { storageKey: string } } };
		const created = await page.request.post("/_emdash/api/content/posts", {
			headers,
			data: {
				slug,
				data: {
					title: "First click caret",
					body: [
						{
							_type: "image",
							_key: "image-first",
							asset: {
								_ref: imageId,
								url: `/_emdash/api/media/file/${mediaData.data.item.storageKey}`,
							},
							alt: "Test image",
							width: 160,
							height: 90,
						},
						{
							_type: "block",
							_key: "first-paragraph",
							style: "normal",
							children: [{ _type: "span", _key: "first-text", text: "Text under the image." }],
							markDefs: [],
						},
						{
							_type: "block",
							_key: "second-paragraph",
							style: "normal",
							children: [
								{
									_type: "span",
									_key: "second-text",
									text: "Click in the middle of this line.",
								},
							],
							markDefs: [],
						},
					],
				},
			},
		});
		expect(created.ok(), await created.text()).toBe(true);
		const createdData = (await created.json()) as {
			data: { item?: { id: string }; id?: string };
		};
		postId = createdData.data.item?.id ?? createdData.data.id;
		expect(postId).toBeTruthy();

		const published = await page.request.post(`/_emdash/api/content/posts/${postId}/publish`, {
			headers,
			data: {},
		});
		expect(published.ok(), await published.text()).toBe(true);

		await gotoWithRetry(page, `/posts/${slug}`);
		await page.waitForLoadState("networkidle");
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		await expect
			.poll(() =>
				page
					.locator(".emdash-inline-editor img")
					.evaluate((image: HTMLImageElement) => image.naturalWidth),
			)
			.toBeGreaterThan(0);
	});

	test.afterEach(async ({ page, serverInfo }) => {
		if (!postId) return;
		const headers = {
			Authorization: `Bearer ${serverInfo.token}`,
			"X-EmDash-Request": "1",
		};
		await page.request.delete(`/_emdash/api/content/posts/${postId}?locale=en`, { headers });
		await page.request.delete(`/_emdash/api/content/posts/${postId}/permanent`, { headers });
		postId = undefined;
	});

	test("places the first typed character at the clicked position", async ({ page }) => {
		const editor = page.locator(".emdash-inline-editor");
		const paragraphs = editor.locator("p");
		const first = paragraphs.nth(0);
		const second = paragraphs.nth(1);

		await second.click({
			position: await positionBeforeCharacter(
				second,
				"Click in the middle of this line.".indexOf("middle") + 3,
			),
		});
		await expect(editor).toBeFocused();
		// Let the browser deliver selectionchange before sending a keyboard event.
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
		);
		await page.keyboard.type("X");
		await expect(first).toHaveText("Text under the image.");
		await expect(second).toHaveText("Click in the midXdle of this line.");

		await second.click({ position: await positionBeforeCharacter(second, -1) });
		await page.keyboard.type("Y");
		await expect(second).toHaveText("Click in the midXdle of this lineY.");
	});

	test("keeps caption focus until Escape selects the image", async ({ page }) => {
		const editor = page.locator(".emdash-inline-editor");
		const caption = editor.getByRole("textbox", { name: "Caption" });
		await caption.click();
		await expect(caption).toBeFocused();
		await page.keyboard.type("A caption");
		await expect(caption).toHaveValue("A caption");
		await page.keyboard.press("Escape");
		await expect(editor).toBeFocused();
		await page.keyboard.press("Delete");
		await expect(editor.locator("img")).toHaveCount(0);
		await expect(editor.locator("p")).toHaveText([
			"Text under the image.",
			"Click in the middle of this line.",
		]);
	});

	test("focuses the editor when the image is clicked", async ({ page }) => {
		const editor = page.locator(".emdash-inline-editor");
		await editor.getByRole("img", { name: "Test image" }).click();
		await expect(page.getByRole("toolbar", { name: "Image controls" })).toBeVisible();
		await expect(editor).toBeFocused();

		await page.keyboard.press("Delete");
		await expect(editor.getByRole("img", { name: "Test image" })).toBeHidden();
		await expect(editor).toContainText("Text under the image.");
		await expect(editor).toContainText("Click in the middle of this line.");
	});
});

test.describe("Inline Editor", () => {
	test.beforeEach(async ({ page }) => {
		await enableEditMode(page);
	});

	test("PT editor shows up in visual editing mode", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		await expect(
			page.getByRole("textbox", { name: "Rich text editor", exact: true }),
		).toBeEditable();

		// The island failed to hydrate with zero height when highlight.js/lib/core
		// was served raw as CommonJS, so also assert some static content rendered
		// inside the editor rather than disappearing.
		const box = await editor.boundingBox();
		expect(box).not.toBeNull();
		expect(box!.height).toBeGreaterThan(0);
		await expect(editor.locator("text=Text before image.")).toBeVisible();
		await expect(editor.locator("text=Text after image.")).toBeVisible();
	});

	test("loads without crashing on posts with image blocks", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		// The inline editor renders as a .emdash-inline-editor div (TipTap's editorProps class)
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		// Should contain the text content (not crash with RangeError)
		await expect(editor.locator("text=Text before image.")).toBeVisible();
		await expect(editor.locator("text=Text after image.")).toBeVisible();

		// Should render the image node (TipTap Image extension)
		const img = editor.locator("img");
		await expect(img).toBeVisible();
	});

	test("shows slash menu on / keystroke", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		// Click into the editor to focus, then type /
		await editor.locator("p").first().click();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await page.keyboard.type("/");

		// Slash menu should appear
		const slashMenu = page.locator(".emdash-slash-menu");
		await expect(slashMenu).toBeVisible({ timeout: 5000 });

		// Should have the Image command — use role to avoid matching the description text
		await expect(slashMenu.getByRole("button", { name: IMAGE_BUTTON_PATTERN })).toBeVisible();
	});

	test("lines the selection toolbar's menus up with the toolbar's edges", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		// Holds the toolbar at the start of its entrance, so Turn into opens while it rises.
		await page.evaluate(() => {
			const animate = Element.prototype.animate;
			Element.prototype.animate = function (
				this: Element,
				...args: Parameters<Element["animate"]>
			) {
				const animation = animate.apply(this, args);
				if (this.matches('[role="toolbar"][aria-label="Format selection"]')) {
					Element.prototype.animate = animate;
					animation.pause();
					(window as unknown as { __toolbarHeld: boolean }).__toolbarHeld = true;
				}
				return animation;
			};
		});
		await placeSelection(page, "firstWord");
		await expect
			.poll(() =>
				page.evaluate(() => (window as unknown as { __toolbarHeld?: boolean }).__toolbarHeld),
			)
			.toBe(true);
		const toolbar = page.getByRole("toolbar", { name: "Format selection" });
		const menu = page.getByRole("menu");

		await toolbar.getByRole("button", { name: "Turn into" }).click();
		await expect(menu).toBeVisible();
		await animationsFinished(menu);
		const opened = (await menu.boundingBox())!;
		await toolbar.evaluate((element) => {
			for (const animation of element.getAnimations()) animation.finish();
		});
		const bar = (await toolbar.boundingBox())!;
		const turnInto = (await menu.boundingBox())!;
		expect(Math.abs(turnInto.x - opened.x)).toBeLessThan(1);
		expect(Math.abs(turnInto.x - bar.x)).toBeLessThan(1);

		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await toolbar.getByRole("button", { name: "More formatting" }).click();
		await expect(menu).toBeVisible();
		await animationsFinished(menu);
		const more = (await menu.boundingBox())!;
		expect(Math.abs(more.x + more.width - (bar.x + bar.width))).toBeLessThan(1);
	});

	test("lines the toolbars up with the selection's right edge on a right-to-left page", async ({
		page,
	}) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		await page.evaluate(() => {
			document.documentElement.dir = "rtl";
		});
		await placeSelection(page, "newLine");
		// A line long enough that the toolbar fits inside it whichever edge it lines up with.
		await page.evaluate(() => {
			const { editor } = document.querySelector(".emdash-inline-editor") as InlineEditorDom;
			editor.commands.insertContent(
				"Some words that make a line long enough to hold the whole toolbar",
			);
			const end = editor.state.selection.from;
			editor.commands.setTextSelection({ from: end - "toolbar".length, to: end });
		});
		const toolbar = page.getByRole("toolbar", { name: "Format selection" });
		await expect(toolbar).toBeVisible();
		await animationsFinished(toolbar);
		const selectionRight = await page.evaluate(
			() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().right,
		);
		const bar = (await toolbar.boundingBox())!;
		expect(Math.abs(bar.x + bar.width - selectionRight)).toBeLessThan(1);

		// Links the selected word, then moves the caret into it from outside, so the
		// link bar first shows in the same update that gives it the link's address.
		const linkStart = await page.evaluate(() => {
			const { editor } = document.querySelector(".emdash-inline-editor") as InlineEditorDom;
			const { from } = editor.state.selection;
			editor.commands.setLink({ href: "https://example.com/rtl" });
			editor.commands.setTextSelection(from - 5);
			return from;
		});
		await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
		await page.evaluate((start) => {
			const { editor } = document.querySelector(".emdash-inline-editor") as InlineEditorDom;
			editor.commands.setTextSelection(start + 2);
		}, linkStart);
		const linkBar = page.getByRole("toolbar", { name: "Link options" });
		await expect(linkBar).toBeVisible();
		await animationsFinished(linkBar);
		const link = page.locator('.emdash-inline-editor a[href="https://example.com/rtl"]');
		// The bar is placed again at its rendered width in a later task.
		await expect
			.poll(async () => {
				const [linkBarBox, linkBox] = await Promise.all([
					linkBar.boundingBox(),
					link.boundingBox(),
				]);
				return Math.abs(linkBarBox!.x + linkBarBox!.width - (linkBox!.x + linkBox!.width));
			})
			.toBeLessThan(1);
	});

	test("keeps the link bar under the start of its link", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		await placeSelection(page, "firstWord");
		const toolbar = page.getByRole("toolbar", { name: "Format selection" });
		await toolbar.getByRole("button", { name: "Add link" }).click();
		await toolbar.getByRole("textbox", { name: "Link URL" }).fill("https://example.com");
		await page.keyboard.press("Enter");
		const link = page.locator('.emdash-inline-editor a[href="https://example.com"]');
		await expect(link).toBeVisible();
		await expect(page.locator(".emdash-inline-editor")).toBeFocused();

		const linkBar = page.getByRole("toolbar", { name: "Link options" });
		const offsets: number[] = [];
		for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft"]) {
			await page.keyboard.press(key);
			await expect(linkBar).toBeVisible();
			await animationsFinished(linkBar);
			const [bar, linked] = await Promise.all([linkBar.boundingBox(), link.boundingBox()]);
			offsets.push(bar!.x - linked!.x);
		}
		for (const offset of offsets) expect(Math.abs(offset)).toBeLessThan(1);
	});

	test("shows a tooltip or menu reopened while it fades out", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		await placeSelection(page, "firstWord");
		const toolbar = page.getByRole("toolbar", { name: "Format selection" });
		await expect(toolbar).toBeVisible();

		const italic = toolbar.getByRole("button", { name: "Italic" });
		const tooltip = page.locator(".emdash-inline-ui-tooltip");
		await italic.hover();
		await expect(tooltip).toBeVisible();
		const button = (await italic.boundingBox())!;
		await page.mouse.move(button.x + button.width / 2, button.y + button.height + 40);
		await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
		await expect(tooltip).toBeVisible();
		await expect(tooltip).toHaveAttribute("data-status", "open");

		const turnInto = toolbar.getByRole("button", { name: "Turn into" });
		const menu = page.getByRole("menu");
		await turnInto.click();
		await expect(menu).toBeVisible();
		// Closes the menu, then opens it again a task later, while it fades out.
		await turnInto.evaluate(async (trigger: HTMLElement) => {
			trigger.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
			trigger.click();
		});
		await expect(menu).toBeVisible();
		await expect(menu).toHaveAttribute("data-status", "open");
	});

	test("opens the slash menu, toolbar menus, and tooltips in place", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		const maxDrift = 1;

		await placeSelection(page, "newLine");
		const slashDrift = await measureEntranceDrift(page, ".emdash-slash-menu", () =>
			page.keyboard.type("/"),
		);
		expect(slashDrift).toBeLessThan(maxDrift);
		await page.keyboard.press("Escape");

		await placeSelection(page, "firstWord");
		const toolbar = page.getByRole("toolbar", { name: "Format selection" });
		await expect(toolbar).toBeVisible();
		const menuDrift = await measureEntranceDrift(page, '[role="menu"]', () =>
			toolbar.getByRole("button", { name: "Turn into" }).click(),
		);
		expect(menuDrift).toBeLessThan(maxDrift);
		await page.keyboard.press("Escape");

		const tooltipDrift = await measureEntranceDrift(page, ".emdash-inline-ui-tooltip", () =>
			toolbar.getByRole("button", { name: "Italic" }).hover(),
		);
		expect(tooltipDrift).toBeLessThan(maxDrift);
	});

	test.fixme("slash menu does not scroll page to top", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		// Inject extra height so the page is scrollable
		await page.evaluate(() => {
			const spacer = document.createElement("div");
			spacer.style.height = "2000px";
			document.body.appendChild(spacer);
		});

		// Scroll down a bit first to have a non-zero scroll position
		await page.evaluate(() => window.scrollTo(0, 200));
		await page.waitForTimeout(100);
		const scrollBefore = await page.evaluate(() => window.scrollY);
		expect(scrollBefore).toBeGreaterThan(0);

		// Focus editor and type /
		await editor.locator("p").last().click();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await page.keyboard.type("/");

		const slashMenu = page.locator(".emdash-slash-menu");
		await expect(slashMenu).toBeVisible({ timeout: 5000 });

		// Scroll position should not have jumped to top
		const scrollAfter = await page.evaluate(() => window.scrollY);
		// Allow some tolerance (e.g. +-20px for natural scroll adjustments)
		expect(scrollAfter).toBeGreaterThan(scrollBefore - 20);
	});

	test("/image opens the image picker below its line, with its first image focused", async ({
		page,
	}) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });

		const picker = await openImagePicker(page);

		await expect(picker.getByRole("option").first()).toBeFocused();
		await animationsFinished(picker);
		const line = (await page.locator(".emdash-inline-editor > p").nth(1).boundingBox())!;
		const box = (await picker.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(line.y + line.height);
		expect(Math.abs(box.x - line.x)).toBeLessThan(2);
	});

	test("Enter held down on the slash menu doesn't choose the picker's first image", async ({
		page,
	}) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		await placeSelection(page, "newLine");
		await page.keyboard.type("/image");
		await expect(page.locator(".emdash-slash-menu")).toBeVisible();
		await page.keyboard.down("Enter");
		const picker = page.getByRole("dialog", { name: "Insert image" });
		await expect(picker.getByRole("option").first()).toBeFocused();

		// Pressed again while still down, it repeats.
		await page.keyboard.down("Enter");
		await page.keyboard.up("Enter");

		await expect(picker).toBeVisible();
		await expect(editor.locator("figure.emdash-image")).toHaveCount(1);
	});

	test("Escape closes the image picker and puts the caret back", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		const picker = await openImagePicker(page);
		await expect(picker.getByRole("option").first()).toBeFocused();

		await page.keyboard.press("Escape");

		await expect(picker).toBeHidden();
		await expect(page.locator(".emdash-inline-editor")).toBeFocused();
		await page.keyboard.type("Back on the line");
		await expect(page.locator(".emdash-inline-editor > p").nth(1)).toHaveText("Back on the line");
	});

	test("a click elsewhere on the page closes the image picker", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		const picker = await openImagePicker(page);
		await expect(picker.getByRole("option").first()).toBeFocused();

		// The page's margin, where nothing takes focus.
		await page.mouse.click(4, 4);

		await expect(picker).toBeHidden();
	});

	test("scrolling the page closes the image picker, and scrolling over it doesn't", async ({
		page,
	}) => {
		await stubSaves(page);
		await stubLibrary(page, 15);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		await makeRoomToScroll(page);
		const picker = await openImagePicker(page);
		await expect(picker.getByRole("option").first()).toBeFocused();
		const scrolled = () => page.evaluate(() => window.scrollY);
		// The page would have moved by the next frame but one.
		const settled = () =>
			page.evaluate(
				() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
			);
		const before = await scrolled();

		await picker.getByRole("button", { name: "Next page" }).focus();
		await page.keyboard.press("PageDown");
		await settled();
		expect(await scrolled()).toBe(before);
		await picker.locator(".emdash-inline-ui-picker-count").hover();
		await page.mouse.wheel(0, 300);
		await settled();
		expect(await scrolled()).toBe(before);
		await expect(picker).toBeVisible();

		await wheelPage(page);

		await expect(picker).toBeHidden();
		expect(await scrolled()).toBeGreaterThan(before);
		await expect(editor).toBeFocused();
		await page.keyboard.type("Back on the line");
		await expect(editor.locator("> p").nth(1)).toHaveText("Back on the line");
	});

	test("refuses file drop and paste without losing edits or breaking image insertion", async ({
		page,
	}) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		await editor.locator("p").last().click();
		await page.keyboard.press("End");
		await page.keyboard.type(" SafeTransferEdits");

		const dropResult = await editor.evaluate((element) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File(["image"], "drop.png", { type: "image/png" }));
			const dragEnter = new DragEvent("dragenter", {
				bubbles: true,
				cancelable: true,
				dataTransfer: transfer,
			});
			const dragEnterDispatched = element.dispatchEvent(dragEnter);
			const dragOver = new DragEvent("dragover", {
				bubbles: true,
				cancelable: true,
				dataTransfer: transfer,
			});
			const dragOverDispatched = element.dispatchEvent(dragOver);
			const event = new DragEvent("drop", {
				bubbles: true,
				cancelable: true,
				dataTransfer: transfer,
			});
			const dispatched = element.dispatchEvent(event);
			return {
				dragEnterDefaultPrevented: dragEnter.defaultPrevented,
				dragEnterDispatched,
				dragOverDefaultPrevented: dragOver.defaultPrevented,
				dragOverDispatched,
				defaultPrevented: event.defaultPrevented,
				dispatched,
				fileCount: event.dataTransfer?.files.length,
				itemCount: event.dataTransfer?.items.length,
				itemKind: event.dataTransfer?.items[0]?.kind,
			};
		});

		expect(dropResult).toEqual({
			dragEnterDefaultPrevented: true,
			dragEnterDispatched: false,
			dragOverDefaultPrevented: true,
			dragOverDispatched: false,
			defaultPrevented: true,
			dispatched: false,
			fileCount: 1,
			itemCount: 1,
			itemKind: "file",
		});
		await expect(editor).toContainText("SafeTransferEdits");
		const guidance = page.getByRole("status");
		await expect(guidance).toContainText("Type /image");
		const firstGuidance = await guidance.elementHandle();
		expect(firstGuidance).not.toBeNull();

		const pasteResult = await editor.evaluate((element) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File(["document"], "paste.pdf", { type: "application/pdf" }));
			const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: transfer });
			const dispatched = element.dispatchEvent(event);
			return { defaultPrevented: event.defaultPrevented, dispatched };
		});

		expect(pasteResult).toEqual({ defaultPrevented: true, dispatched: false });
		await expect(editor).toContainText("SafeTransferEdits");
		await expect(guidance).toContainText("Type /image");
		expect(await firstGuidance!.evaluate((element) => element.isConnected)).toBe(false);

		await editor.locator("p").last().click();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await page.keyboard.type("/image");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("dialog", { name: "Insert image" })).toBeVisible({
			timeout: 5000,
		});
	});

	test("refuses a file dropped on an image or its caption", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const image = page.locator(".emdash-inline-editor figure.emdash-image");
		await expect(image).toBeVisible({ timeout: 15000 });

		for (const target of [image.locator("img"), image.locator("textarea")]) {
			const prevented = await target.evaluate((element) => {
				const transfer = new DataTransfer();
				transfer.items.add(new File(["image"], "drop.png", { type: "image/png" }));
				return ["dragenter", "dragover", "drop"].map((type) => {
					const event = new DragEvent(type, {
						bubbles: true,
						cancelable: true,
						dataTransfer: transfer,
					});
					element.dispatchEvent(event);
					return event.defaultPrevented;
				});
			});
			// The browser opens a file dropped where the page didn't take the drag.
			expect(prevented).toEqual([true, true, true]);
		}
		await expect(page.getByRole("status")).toContainText("Type /image");
	});

	test("shows file-transfer guidance in Arabic with RTL direction", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		await page.evaluate(() => {
			document.documentElement.lang = "ar";
			document.documentElement.dir = "rtl";
		});

		await editor.evaluate((element) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File(["image"], "drop.png", { type: "image/png" }));
			element.dispatchEvent(
				new DragEvent("drop", {
					bubbles: true,
					cancelable: true,
					dataTransfer: transfer,
				}),
			);
		});

		const guidance = page.locator(".emdash-inline-editor-guidance");
		await expect(guidance).toHaveText(
			"لا يمكن إفلات الملفات أو لصقها هنا. اكتب /image لاختيار صورة من مكتبة الوسائط.",
		);
		expect(await guidance.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");
	});

	test("inserts the chosen image, selects it, and saves it", async ({ page }) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		const picker = await openImagePicker(page);
		await expect(picker.locator(".emdash-inline-ui-picker-count")).toHaveText(
			/^Showing 1–\d+ of \d+$/,
		);
		const save = nextSave(page);

		await picker.getByRole("option").first().click();

		await expect(picker).toBeHidden();
		await expect(editor.locator("figure.emdash-image")).toHaveCount(2);
		await expect(page.getByRole("toolbar", { name: "Image controls" })).toBeVisible();
		const body = (await save).postDataJSON() as SavedBody;
		expect(body.data.body.map((block) => block._type)).toEqual([
			"block",
			"image",
			"image",
			"block",
		]);
	});

	test("chooses an image with the arrow keys and Enter", async ({ page }) => {
		await stubSaves(page);
		await stubLibrary(page, 3);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		const picker = await openImagePicker(page);
		await expect(picker.getByRole("option", { name: "e2e-0.png" })).toBeFocused();
		const save = nextSave(page);

		await page.keyboard.press("ArrowRight");
		const second = picker.getByRole("option", { name: "e2e-1.png" });
		await expect(second).toBeFocused();
		await expect(second).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("Enter");

		await expect(picker).toBeHidden();
		await expect(page.getByRole("toolbar", { name: "Image controls" })).toBeVisible();
		const body = (await save).postDataJSON() as SavedBody;
		expect(body.data.body.map((block) => block.asset?._ref)).toContain("e2e-1");
	});

	test("flushes unsaved edits when navigating away (#1582)", async ({ page }) => {
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);

		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });

		// Type into the editor and do NOT blur — the only save trigger
		// used to be the blur handler, so browser-back lost the edit.
		await editor.locator("p").last().click();
		await page.keyboard.press("End");
		const marker = `Repro1582-${Date.now()}`;
		await page.keyboard.type(` ${marker}`);

		const readPost = async () => (await page.request.get(POST_WITH_IMAGE_PATH)).text();
		expect(await readPost()).not.toContain(marker);

		// Browser back: no React blur fires, only pagehide.
		await page.goBack();

		// Playwright reports no request events for an unloading page, so poll
		// the server for what the pagehide flush saved.
		await expect.poll(readPost, { timeout: 10000 }).toContain(marker);

		// The edit must survive a fresh load of the post.
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const reloadedEditor = page.locator(".emdash-inline-editor");
		await expect(reloadedEditor).toBeVisible({ timeout: 15000 });
		await expect(reloadedEditor.getByText(marker)).toBeVisible();
	});

	test("replaces the selected image from its toolbar, keeping the caption typed under it", async ({
		page,
	}) => {
		await stubSaves(page);
		// The library offers another image to choose instead.
		await page.route(
			(url) => url.pathname === "/_emdash/api/media",
			async (route) => {
				const response = await route.fetch();
				const json = (await response.json()) as MediaList;
				json.data.items[0] = {
					...json.data.items[0],
					id: "e2e-replacement",
					filename: "replacement.png",
				};
				await route.fulfill({ response, json });
			},
		);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		const toolbar = page.getByRole("toolbar", { name: "Image controls" });

		await editor.locator("figure.emdash-image img").click();
		await expect(toolbar).toBeVisible();
		// Focus moving from the editor to the caption keeps the image's toolbar.
		await editor.getByRole("textbox", { name: "Caption" }).click();
		await expect(toolbar).toBeVisible();
		await page.keyboard.type("Seeded caption");

		await toolbar.getByRole("button", { name: "Replace" }).click();
		const picker = page.getByRole("dialog", { name: "Replace image" });
		await expect(picker).toBeVisible();
		await animationsFinished(picker);
		const bar = (await toolbar.boundingBox())!;
		expect((await picker.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
		const save = nextSave(page);
		await picker.getByRole("option", { name: "replacement.png" }).click();

		await expect(picker).toBeHidden();
		await expect(toolbar.getByRole("button", { name: "Replace" })).toBeFocused();
		const body = (await save).postDataJSON() as SavedBody;
		expect(body.data.body.find((block) => block._type === "image")).toMatchObject({
			asset: { _ref: "e2e-replacement" },
			caption: "Seeded caption",
		});
	});

	test("goes from the Replace picker to the alt text field, keeping the image's toolbar", async ({
		page,
	}) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		const toolbar = page.getByRole("toolbar", { name: "Image controls" });
		await editor.locator("figure.emdash-image img").click();
		await toolbar.getByRole("button", { name: "Replace" }).click();
		const picker = page.getByRole("dialog", { name: "Replace image" });
		await expect(picker.getByRole("option").first()).toBeFocused();

		await toolbar.getByRole("button", { name: "Alt text" }).click();

		await expect(picker).toBeHidden();
		await expect(toolbar.getByRole("textbox", { name: "Alt text" })).toBeFocused();
	});

	test("scrolling the page closes the Replace picker and goes back to Replace", async ({
		page,
	}) => {
		await stubSaves(page);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		const editor = page.locator(".emdash-inline-editor");
		await expect(editor).toBeVisible({ timeout: 15000 });
		await makeRoomToScroll(page);
		const toolbar = page.getByRole("toolbar", { name: "Image controls" });
		await editor.locator("figure.emdash-image img").click();
		await toolbar.getByRole("button", { name: "Replace" }).click();
		const picker = page.getByRole("dialog", { name: "Replace image" });
		await expect(picker.getByRole("option").first()).toBeFocused();

		await wheelPage(page);

		await expect(picker).toBeHidden();
		await expect(toolbar.getByRole("button", { name: "Replace" })).toBeFocused();
	});

	test("keeps the page buttons in place on a short last page", async ({ page }) => {
		await stubSaves(page);
		// A page of nine and a page of six.
		await stubLibrary(page, 15);
		await gotoWithRetry(page, POST_WITH_IMAGE_PATH);
		await expect(page.locator(".emdash-inline-editor")).toBeVisible({ timeout: 15000 });
		const picker = await openImagePicker(page);
		const count = picker.locator(".emdash-inline-ui-picker-count");
		const pages = picker.getByRole("navigation", { name: "Image pages" });
		await expect(count).toHaveText("Showing 1–9 of 15");
		await animationsFinished(picker);
		const before = (await pages.boundingBox())!;

		await pages.getByRole("button", { name: "Next page" }).click();

		await expect(count).toHaveText("Showing 10–15 of 15");
		await expect(picker.getByRole("option")).toHaveCount(6);
		expect(Math.abs((await pages.boundingBox())!.y - before.y)).toBeLessThan(1);
	});
});

/**
 * A point a quarter into the character at `index` of a field's text (negative
 * counts from the end), where a click puts the caret right before it.
 */
function positionBeforeCharacter(field: import("@playwright/test").Locator, index: number) {
	return field.evaluate((element, at) => {
		const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
		const start = at < 0 ? text.textContent!.length + at : at;
		const range = document.createRange();
		range.setStart(text, start);
		range.setEnd(text, start + 1);
		const character = range.getBoundingClientRect();
		const box = element.getBoundingClientRect();
		return {
			x: character.left - box.left + character.width / 4,
			y: character.top - box.top + character.height / 2,
		};
	}, index);
}

test.describe("Text field editing", () => {
	test.beforeEach(async ({ page }) => {
		await enableEditMode(page);
		await gotoWithRetry(page, "/text-fields");
	});

	for (const { name, selector } of [
		{ name: "a text field", selector: "#excerpt" },
		{ name: "a text field inside a link", selector: "#linked-title" },
	]) {
		test(`places the caret where ${name} is clicked`, async ({ page }) => {
			const field = page.locator(selector);
			const text = (await field.textContent())!;

			await field.click({ position: await positionBeforeCharacter(field, -1) });
			await expect(field).toHaveAttribute("data-emdash-editing", "");
			await page.keyboard.type("X");

			await expect(field).toHaveText(`${text.slice(0, -1)}X${text.slice(-1)}`);
			// Discard the edit so the seeded post stays unchanged.
			await page.keyboard.press("Escape");
		});
	}

	test("keeps text selected by dragging across a text field", async ({ page }) => {
		const field = page.locator("#excerpt");
		const text = (await field.textContent())!;

		await field.dragTo(field, {
			sourcePosition: await positionBeforeCharacter(field, 1),
			targetPosition: await positionBeforeCharacter(field, -1),
		});
		await expect(field).toHaveAttribute("data-emdash-editing", "");
		await page.keyboard.type("X");

		await expect(field).toHaveText(`${text[0]}X${text.slice(-1)}`);
		await page.keyboard.press("Escape");
	});
});

test.describe("Visual editing toolbar", () => {
	for (const { locale, editModeLabel } of [
		{ locale: "en", editModeLabel: "Edit mode" },
		{ locale: "de", editModeLabel: "Bearbeitungsmodus" },
	]) {
		test(`keeps Publish and all controls on screen at 320px (${locale})`, async ({ page }) => {
			const width = 320;
			await page.setViewportSize({ width, height: 800 });
			await enableEditMode(page);
			await page
				.context()
				.addCookies([{ name: "emdash-locale", value: locale, domain: "localhost", path: "/" }]);
			await stubSaves(page);
			await gotoWithRetry(page, "/text-fields");

			const toolbar = page.locator("#emdash-toolbar");
			await expect(toolbar).toContainText(editModeLabel);

			const field = page.locator("#excerpt");
			await field.click();
			await expect(field).toHaveAttribute("data-emdash-editing", "");
			await page.keyboard.type("X");
			await page.keyboard.press("Enter");

			await expect(toolbar.locator("#emdash-tb-publish")).toBeVisible();
			await expect(toolbar.locator(".emdash-tb-badge--saved")).toBeVisible();
			await expect(toolbar.locator("#emdash-tb-admin")).toBeVisible();

			// Measure all rects in one frame so the 2s Saved badge cannot disappear mid-check.
			const rects = await page.evaluate(
				(selectors) => {
					return selectors.map((selector) => {
						const el = document.querySelector(selector);
						if (!el) return { selector, found: false, left: 0, right: 0 };
						const rect = el.getBoundingClientRect();
						return { selector, found: true, left: rect.left, right: rect.right };
					});
				},
				[
					"#emdash-toolbar",
					".emdash-tb-logo",
					".emdash-tb-toggle",
					"#emdash-tb-status",
					"#emdash-tb-save-status",
					"#emdash-tb-admin",
					"#emdash-tb-publish",
					"#emdash-tb-dismiss",
				],
			);

			for (const rect of rects) {
				expect(rect.found, `${rect.selector} should exist`).toBe(true);
				expect(rect.left, `${rect.selector} left`).toBeGreaterThanOrEqual(0);
				expect(rect.right, `${rect.selector} right`).toBeLessThanOrEqual(width);
			}
		});
	}
});
