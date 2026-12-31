/**
 * Enforces the memoization contract of ContentSettingsPanel and the header's bylines.
 *
 * Both are React.memo'd and ContentEditor promises that every prop it
 * passes is referentially stable across editor keystrokes (see the useCallback
 * scaffolding in ContentEditor.tsx and router.tsx). One future inline arrow
 * among those props silently defeats the memo — they re-render on every
 * keystroke with green CI. This suite pins the contract by counting probe
 * renders while typing.
 */

import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import { ContentEditor, type ContentEditorProps } from "../../src/components/ContentEditor";
import type { FieldDescriptor } from "../../src/components/ContentEditor";
import type { ListLayout } from "../../src/lib/admin-layout";
import type { ContentItem } from "../../src/lib/api";
import { layoutManifest, resolvedLayout } from "../utils/editor-layout.ts";
import { render as renderUi } from "../utils/render.tsx";
import { createMockFetch } from "../utils/test-helpers.js";

const render: typeof renderUi = (ui, options) => renderUi(ui, { wrapper: Toasty, ...options });

let panelRenderCount = 0;
let bylinesRenderCount = 0;
let termsRenderCount = 0;

// Replace only the panel with a memoized render-counting probe; the action
// bar and the rest of the module stay real. The probe must be memo'd exactly
// like the real panel so a re-render means "a prop identity changed".
vi.mock("../../src/components/ContentSettingsPanel", async () => {
	const actual = await vi.importActual<typeof import("../../src/components/ContentSettingsPanel")>(
		"../../src/components/ContentSettingsPanel",
	);
	return {
		...actual,
		ContentSettingsPanel: React.memo(function PanelProbe() {
			panelRenderCount++;
			return <div data-testid="panel-probe" />;
		}),
	};
});

vi.mock("../../src/components/editor-layout/HeaderBylines", () => ({
	HeaderBylines: React.memo(function BylinesProbe() {
		bylinesRenderCount++;
		return <div data-testid="bylines-probe" />;
	}),
}));

// The header's terms hand it new props whenever they render.
vi.mock("../../src/components/editor-layout/TokenField", () => ({
	TokenField: function TokenFieldProbe() {
		termsRenderCount++;
		return <div data-testid="terms-probe" />;
	},
}));

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, ...props }: any) => <a {...props}>{children}</a>,
		useBlocker: () => ({ status: "idle" }),
	};
});

const fields: Record<string, FieldDescriptor> = {
	title: { kind: "string", label: "Title", required: true },
	body: { kind: "string", label: "Body" },
};

const adminLayout: ListLayout = { order: ["seo", "publish"], hidden: ["revisions"] };

function makeItem(): ContentItem {
	return {
		id: "item-1",
		type: "posts",
		slug: "my-post",
		status: "draft",
		data: { title: "My Post", body: "Some content" },
		authorId: null,
		createdAt: "2025-01-15T10:30:00Z",
		updatedAt: "2025-01-15T10:30:00Z",
		publishedAt: null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: null,
	};
}

describe("ContentSettingsPanel memo contract", () => {
	it("does not re-render the panel while the user types in the editor", async () => {
		const props: ContentEditorProps = {
			collection: "posts",
			collectionLabel: "Post",
			fields,
			isNew: false,
			item: makeItem(),
			onSave: vi.fn(),
			onAutosave: vi.fn(),
			onPublish: vi.fn(),
			onDelete: vi.fn(),
			adminLayout,
		};

		const screen = await render(<ContentEditor {...props} />);
		await expect.element(screen.getByTestId("panel-probe")).toBeInTheDocument();

		const baseline = panelRenderCount;
		expect(baseline).toBeGreaterThan(0);

		const titleInput = screen.getByLabelText("Title");
		await titleInput.fill("A completely new title");
		const bodyInput = screen.getByLabelText("Body");
		await bodyInput.fill("More typing in another field");

		// The editor itself re-rendered — the form is dirty and Save is live…
		await expect.element(screen.getByRole("button", { name: "Save" }).first()).toBeEnabled();

		// …but no panel prop changed identity, so the memo held.
		expect(panelRenderCount).toBe(baseline);
	});

	it("does not re-render the header's bylines while the user types in the editor", async () => {
		const screen = await render(
			<ContentEditor
				collection="posts"
				collectionLabel="Post"
				fields={fields}
				isNew={false}
				item={makeItem()}
				onSave={vi.fn()}
				currentUser={{ id: "u-1", role: 50 }}
				manifest={layoutManifest(
					resolvedLayout({ title: "title", body: "body", header: ["title", "bylines"] }),
				)}
			/>,
		);
		await expect.element(screen.getByTestId("bylines-probe")).toBeInTheDocument();
		const baseline = bylinesRenderCount;

		await screen.getByRole("textbox", { name: "Title" }).fill("A completely new title");
		await screen.getByRole("textbox", { name: "Body" }).fill("More typing in another field");

		await expect.element(screen.getByRole("button", { name: "Save" }).first()).toBeEnabled();
		expect(bylinesRenderCount).toBe(baseline);
	});
});

describe("header terms", () => {
	const taxonomy = {
		id: "tag",
		name: "tag",
		label: "Tags",
		hierarchical: false,
		collections: ["posts"],
	};
	let mockFetch: ReturnType<typeof createMockFetch>;

	beforeEach(() => {
		mockFetch = createMockFetch();
		mockFetch
			.on("GET", "/_emdash/api/taxonomies", { data: { taxonomies: [taxonomy] } })
			.on("GET", "/_emdash/api/content/posts/item-1/terms/tag", {
				data: { terms: [], unresolved: [], entryLocale: "en" },
			});
	});

	afterEach(() => mockFetch.restore());

	it("don't re-render while the user types in the editor", async () => {
		const screen = await render(
			<ContentEditor
				collection="posts"
				collectionLabel="Post"
				fields={fields}
				item={makeItem()}
				onSave={vi.fn()}
				currentUser={{ id: "u-1", role: 50 }}
				manifest={layoutManifest(
					resolvedLayout({ title: "title", header: ["terms", "title"], page: ["body"] }),
					{ taxonomies: [taxonomy] },
				)}
			/>,
		);
		await expect.element(screen.getByTestId("terms-probe")).toBeInTheDocument();
		const baseline = termsRenderCount;

		await screen.getByRole("textbox", { name: "Title" }).fill("A completely new title");
		await screen.getByRole("textbox", { name: "Body" }).fill("More typing in another field");
		await expect.element(screen.getByRole("button", { name: "Save" }).first()).toBeEnabled();

		expect(termsRenderCount).toBe(baseline);
	});
});
