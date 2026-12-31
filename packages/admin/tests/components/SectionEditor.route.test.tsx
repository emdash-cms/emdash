import { Toasty } from "@cloudflare/kumo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	Outlet,
	RouterProvider,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
} from "@tanstack/react-router";
import * as React from "react";
import { expect, it, vi } from "vitest";

import { SectionEditor } from "../../src/components/SectionEditor.js";
import { fetchSection, updateSection, type Section } from "../../src/lib/api.js";
import { render } from "../utils/render.tsx";

vi.mock("../../src/components/PortableTextEditor.js", () => ({ PortableTextEditor: () => null }));
vi.mock("../../src/components/MediaPickerModal.js", () => ({ MediaPickerModal: () => null }));
vi.mock("../../src/lib/api.js", async () => {
	const actual = await vi.importActual("../../src/lib/api.js");
	return {
		...actual,
		fetchSection: vi.fn(),
		updateSection: vi.fn(),
		fetchManifest: vi.fn().mockResolvedValue({ collections: {}, plugins: {} }),
	};
});

const FOOTER: Section = {
	id: "sec_footer",
	slug: "footer",
	title: "Footer",
	description: "All page footer",
	keywords: [],
	content: [],
	source: "user",
	createdAt: "2025-01-01T00:00:00Z",
	updatedAt: "2025-01-02T00:00:00Z",
};

it("keeps what was typed while a save that renames the section was running", async () => {
	let stored = FOOTER;
	vi.mocked(fetchSection).mockImplementation(async (slug) => {
		if (slug !== stored.slug) throw new Error(`Section "${slug}" not found`);
		return stored;
	});
	let finishSave!: () => void;
	vi.mocked(updateSection).mockImplementation(async (_slug, input) => {
		await new Promise<void>((resolve) => {
			finishSave = resolve;
		});
		stored = { ...stored, ...input, updatedAt: "2025-01-03T00:00:00Z" } as Section;
		return stored;
	});
	const root = createRootRoute({ component: Outlet });
	const admin = createRoute({ getParentRoute: () => root, id: "_admin", component: Outlet });
	const section = createRoute({
		getParentRoute: () => admin,
		path: "/sections/$slug",
		component: SectionEditor,
	});
	const router = createRouter({
		routeTree: root.addChildren([admin.addChildren([section])]),
		history: createMemoryHistory({ initialEntries: ["/sections/footer"] }),
	});
	const screen = await render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<Toasty>
				<RouterProvider router={router} />
			</Toasty>
		</QueryClientProvider>,
	);

	await screen.getByRole("textbox", { name: "Slug" }).fill("site-footer");
	await screen.getByRole("button", { name: "Save", exact: true }).first().click();
	await vi.waitFor(() => expect(updateSection).toHaveBeenCalledOnce());
	const description = screen.getByRole("textbox", { name: "Description" });
	await description.fill("Typed during the save");
	finishSave();

	await vi.waitFor(() => expect(router.state.location.pathname).toBe("/sections/site-footer"));
	await vi.waitFor(() => expect(fetchSection).toHaveBeenLastCalledWith("site-footer"));
	await expect.element(description).toHaveValue("Typed during the save");
	await expect
		.element(screen.getByRole("button", { name: "Save", exact: true }).first())
		.toBeEnabled();
});
