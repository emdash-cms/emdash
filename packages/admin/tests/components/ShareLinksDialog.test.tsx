import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { ShareLinksDialog } from "../../src/components/ShareLinksDialog.js";

import "../../dist/styles.css";
import { render } from "../utils/render.tsx";

const DAY = 86_400;
const now = Date.now();

interface Link {
	id: string;
	label: string | null;
	createdBy: { id: string; name: string | null };
	createdAt: string;
	expiresAt: string;
	lastViewedAt: string | null;
	viewCount: number;
	url: string | null;
	canManage: boolean;
}

function link(overrides: Partial<Link>): Link {
	return {
		id: "link-1",
		label: null,
		createdBy: { id: "u1", name: "Ada" },
		createdAt: new Date(now).toISOString(),
		expiresAt: new Date(now + 6 * DAY * 1000 + 60_000).toISOString(),
		lastViewedAt: null,
		viewCount: 0,
		url: "https://example.com/posts/hello?_preview=pl_1",
		canManage: true,
		...overrides,
	};
}

let links: Link[] = [];

const renderDialog = () =>
	render(
		<ShareLinksDialog
			open
			onClose={() => undefined}
			collection="posts"
			entryId="post-1"
			canTurnOffAll
		/>,
		{ wrapper: Toasty },
	);
const requests: Array<{ method: string; url: string; body: unknown }> = [];

function respond(data: unknown): Response {
	return Response.json({ success: true, data });
}

describe("share links dialog", () => {
	beforeEach(() => {
		requests.length = 0;
		links = [
			link({
				id: "mine",
				label: "Legal review",
				viewCount: 3,
				lastViewedAt: new Date(now - 2 * 3600_000).toISOString(),
			}),
			link({ id: "theirs", createdBy: { id: "u2", name: "Grace" }, canManage: false, url: null }),
		];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string, init?: RequestInit) => {
				const method = init?.method ?? "GET";
				const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
				requests.push({ method, url: input, body });
				if (input.endsWith("/auth/me")) {
					return respond({ id: "u1", email: "ada@example.com", name: "Ada", role: 50 });
				}
				if (input.endsWith("/preview-links") && method === "GET") {
					return respond({
						items: links,
						settings: { defaultLifetime: 7 * DAY, maxLifetime: 14 * DAY },
					});
				}
				if (input.endsWith("/preview-links") && method === "POST") {
					const created = link({
						id: "new",
						label: body.label ?? null,
						url: "https://example.com/posts/hello?_preview=pl_new",
					});
					links = [created, ...links];
					return respond({ link: created });
				}
				if (input.includes("/preview-links/") && method === "DELETE") {
					const id = input.split("/").at(-1);
					links = links.filter((item) => item.id !== id);
					return respond({ id });
				}
				return Response.json(
					{ success: false, error: { code: "NOT_FOUND", message: "Not found" } },
					{ status: 404 },
				);
			}),
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("lists active links with when they expire, how often they were opened, and who else made them", async () => {
		await renderDialog();

		const mine = page.getByRole("row", { name: /Legal review/ });
		await expect.element(mine).toHaveTextContent("in 6 days");
		await expect.element(mine).toHaveTextContent("Last opened 2 hours ago");
		await expect.element(mine).not.toHaveTextContent("by Ada");
		await expect
			.element(page.getByRole("row", { name: /Preview link/ }))
			.toHaveTextContent("by Grace");
		expect(page.getByRole("button", { name: /^More actions for/ }).elements()).toHaveLength(1);
		expect(page.getByRole("button", { name: "Copy" }).elements()).toHaveLength(1);
	});

	it("only offers lifetimes up to the site's longest, preselecting the default", async () => {
		await renderDialog();

		const expires = page.getByRole("combobox", { name: "Expires after" });
		await expect.element(expires).toHaveTextContent("7 days");
		await expires.click();
		await expect.element(page.getByRole("option", { name: "14 days" })).toBeInTheDocument();
		expect(page.getByRole("option", { name: "30 days" }).elements()).toHaveLength(0);
	});

	it("creates a labelled link with the chosen lifetime", async () => {
		await renderDialog();

		await page.getByRole("textbox", { name: "Who the link is for" }).fill("Agency");
		await page.getByRole("combobox", { name: "Expires after" }).click();
		await page.getByRole("option", { name: "1 day" }).click();
		await page.getByRole("button", { name: "Create link" }).click();

		await expect.element(page.getByRole("row", { name: /Agency/ })).toBeInTheDocument();
		expect(requests.find((request) => request.method === "POST")?.body).toEqual({
			label: "Agency",
			expiresIn: DAY,
		});
	});

	it("copies a link's full URL", async () => {
		const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		await renderDialog();

		await page.getByRole("button", { name: "Copy" }).first().click();

		expect(writeText).toHaveBeenCalledWith("https://example.com/posts/hello?_preview=pl_1");
		await expect.element(page.getByRole("button", { name: "Copied" })).toBeInTheDocument();
	});

	it("offers Turn off all for a single link only someone else can manage", async () => {
		links = [link({ id: "theirs", createdBy: { id: "u2", name: "Grace" }, canManage: false })];
		await renderDialog();

		await expect.element(page.getByRole("row", { name: /Preview link/ })).toBeInTheDocument();
		await expect.element(page.getByRole("button", { name: "Turn off all" })).toBeInTheDocument();
	});

	it("leaves a single manageable link to its own menu", async () => {
		links = [link({ id: "mine", label: "Legal review" })];
		await renderDialog();

		await expect.element(page.getByRole("row", { name: /Legal review/ })).toBeInTheDocument();
		expect(page.getByRole("button", { name: "Turn off all" }).elements()).toHaveLength(0);
	});

	it("turns a link off after confirming", async () => {
		await renderDialog();

		await page.getByRole("button", { name: "More actions for Legal review" }).click();
		await page.getByRole("menuitem", { name: "Turn off" }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();

		await expect.element(page.getByText("Legal review")).not.toBeInTheDocument();
		expect(
			requests.some((request) => request.method === "DELETE" && request.url.endsWith("/mine")),
		).toBe(true);
	});
});
