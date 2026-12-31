import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../../dist/styles.css";
import { render } from "../../utils/render.js";

vi.mock("@tanstack/react-router", async () => {
	const actual =
		await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, className, title }: React.ComponentProps<"a">) => (
			<a href="#entry" className={className} title={title}>
				{children}
			</a>
		),
	};
});

const { PreviewLinkSettings } =
	await import("../../../src/components/settings/PreviewLinkSettings.js");

const DAY = 86_400;
const now = Date.now();

const siteLink = (overrides: Record<string, unknown>) => ({
	id: "link-1",
	label: null,
	createdBy: { id: "u1", name: "Ada" },
	createdAt: new Date(now).toISOString(),
	expiresAt: new Date(now + 2 * DAY * 1000 + 60_000).toISOString(),
	lastViewedAt: null,
	viewCount: 0,
	canManage: true,
	entry: { collection: "posts", collectionLabel: "Posts", id: "post-1", title: "Hello world" },
	...overrides,
});

const requests: Array<{ method: string; url: string; body: unknown }> = [];
let links: ReturnType<typeof siteLink>[] = [];

const respond = (data: unknown) => Response.json({ success: true, data });

describe("preview link settings", () => {
	beforeEach(() => {
		requests.length = 0;
		links = [
			siteLink({ id: "legal", label: "Legal review", viewCount: 12_840 }),
			siteLink({ id: "theirs", createdBy: { id: "u2", name: "Grace" }, canManage: false }),
		];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string, init?: RequestInit) => {
				const method = init?.method ?? "GET";
				const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
				requests.push({ method, url: input, body });
				if (input.endsWith("/settings/preview-links")) {
					return respond({ defaultLifetime: 7 * DAY, maxLifetime: 30 * DAY });
				}
				if (input.includes("/preview-links/legal") && method === "PATCH") {
					const expiresAt = new Date(now + 7 * DAY * 1000 + 60_000).toISOString();
					links = links.map((item) => (item.id === "legal" ? { ...item, expiresAt } : item));
					return respond({ id: "legal", expiresAt });
				}
				if (input.includes("/preview-links") && method === "GET") {
					return respond({ items: links, total: links.length });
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

	it("lists every active link with its draft, label, creator, expiry and views", async () => {
		await render(<PreviewLinkSettings />, { wrapper: Toasty });

		const legal = page.getByRole("row", { name: /Legal review/ });
		await expect.element(legal).toHaveTextContent("Hello world");
		await expect.element(legal).toHaveTextContent("in 2 days");
		await expect.element(legal).toHaveTextContent("12,840");
		await expect.element(page.getByRole("row", { name: /Grace/ })).toHaveTextContent("No label");
		expect(page.getByRole("button", { name: /^More actions for/ }).elements()).toHaveLength(1);
	});

	it("extends a link from its row menu", async () => {
		await render(<PreviewLinkSettings />, { wrapper: Toasty });

		await page.getByRole("button", { name: "More actions for Legal review" }).click();
		await page.getByRole("menuitem", { name: "Extend" }).click();

		await expect.element(page.getByText("It now expires in 7 days.")).toBeInTheDocument();
		await expect
			.element(page.getByRole("row", { name: /Legal review/ }))
			.toHaveTextContent("in 7 days");
		expect(
			requests.some((request) => request.method === "PATCH" && request.url.endsWith("/legal")),
		).toBe(true);
	});
});
