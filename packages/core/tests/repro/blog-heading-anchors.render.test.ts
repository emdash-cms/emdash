import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, test, vi } from "vitest";

import CloudflarePage from "../../../../templates/blog-cloudflare/src/pages/pages/[slug].astro";
import CloudflarePost from "../../../../templates/blog-cloudflare/src/pages/posts/[slug].astro";
import NodePage from "../../../../templates/blog/src/pages/pages/[slug].astro";
import NodePost from "../../../../templates/blog/src/pages/posts/[slug].astro";

const query = vi.hoisted(() => ({
	collection: [] as unknown[],
	entry: null as unknown,
}));

vi.mock("emdash", async (importOriginal) => ({
	...(await importOriginal<typeof import("emdash")>()),
	getEmDashEntry: async () => ({ entry: query.entry, error: undefined, cacheHint: {} }),
	getEmDashCollection: async () => ({ entries: query.collection, cacheHint: {} }),
	getTermsForEntries: async () => new Map(),
	getSiteSettings: async () => ({}),
	decodeSlug: (slug: string | undefined) => slug,
}));

vi.mock("emdash/ui", async (importOriginal) => {
	const { createComponent, render } = await import("astro/runtime/server/index.js");
	return {
		...(await importOriginal<typeof import("emdash/ui")>()),
		WidgetArea: createComponent(() => render``),
	};
});
vi.mock("emdash/ui/comments", async () => {
	const { createComponent, render } = await import("astro/runtime/server/index.js");
	return {
		Comments: createComponent(() => render``),
		CommentForm: createComponent(() => render``),
	};
});

const layout = vi.hoisted(() => async () => {
	const { createComponent, render, renderSlot } = await import("astro/runtime/server/index.js");
	return {
		default: createComponent(
			(result, _props, slots) => render`${renderSlot(result, slots.default)}`,
		),
	};
});

vi.mock("../../../../templates/blog/src/layouts/Base.astro", layout);
vi.mock("../../../../templates/blog-cloudflare/src/layouts/Base.astro", layout);

function block(style: string, text: string, key = text) {
	return {
		_type: "block",
		_key: key,
		style,
		children: [{ _type: "span", _key: `${key}-span`, text, marks: [] }],
		markDefs: [],
	};
}

function htmlBlock(html: string, key: string, isolated = false) {
	return { _type: "htmlBlock", _key: key, html, css: "", js: "", isolated };
}

function markedBlock(key = "marked") {
	return {
		_type: "block",
		_key: key,
		style: "h2",
		children: [
			{ _type: "span", _key: `${key}-one`, text: "Marked ", marks: ["strong"] },
			{ _type: "span", _key: `${key}-two`, text: "heading", marks: [] },
		],
		markDefs: [],
	};
}

function entry(collection: "posts" | "pages", content: unknown[]) {
	const now = new Date("2025-01-01T00:00:00.000Z");
	return {
		id: `${collection}-1`,
		data: {
			id: `${collection}-1`,
			title: "Anchor test",
			excerpt: "",
			content,
			bylines: [],
			terms: {},
			publishedAt: now,
			updatedAt: now,
		},
		edit: { title: {}, excerpt: {}, content: {} },
	};
}

const routes = [
	["Node post", NodePost, "posts"],
	["Cloudflare post", CloudflarePost, "posts"],
	["Node page", NodePage, "pages"],
	["Cloudflare page", CloudflarePage, "pages"],
] as const;

describe.each(routes)("%s heading anchors", (_name, component, collection) => {
	test("renders stable text-based IDs in SSR and reserves IDs used later in the document", async () => {
		const content = [
			block("h2", "First heading"),
			markedBlock(),
			block("h3", "Third heading"),
			block("h2", "Third heading", "duplicate"),
			block("h2", "Café & crème 日本語", "unicode"),
			htmlBlock("<h2>AT&amp;T &amp; Co.</h2>", "entity-heading"),
			block("h2", "!!!", "punctuation"),
			block("h2", "Collision", "collision-heading"),
			block("h2", "Collision heading", "html-heading-collision"),
			htmlBlock('<div id="collision">Existing target</div>', "later-id"),
			htmlBlock('<h2 id="collision-heading">Existing heading target</h2>', "later-heading-id"),
			htmlBlock("<h2 id='isolated-target'>Isolated HTML</h2>", "isolated", true),
			block("h2", "Isolated target", "isolated-heading"),
			htmlBlock(
				'<h2 id="explicit-section">Already explicit</h2><h1>Untouched h1</h1><p>Untouched paragraph</p>',
				"explicit",
			),
		];
		query.entry = entry(collection, content);
		query.collection = [];

		const container = await AstroContainer.create();
		const first = await container.renderToString(component, {
			request: new Request(`http://localhost/${collection}/anchor-test`),
			params: { slug: "anchor-test" },
		});

		expect(first).toMatch(/<h2[^>]*id="first-heading"[^>]*>First heading<\/h2>/);
		expect(first).toMatch(/<h2[^>]*id="marked-heading"[^>]*>.*Marked.*heading.*<\/h2>/);
		expect(first).toMatch(/<h3[^>]*id="third-heading"[^>]*>Third heading<\/h3>/);
		expect(first).toMatch(/<h2[^>]*id="third-heading-2"[^>]*>Third heading<\/h2>/);
		expect(first).toMatch(/<h2[^>]*id="café-crème-日本語"[^>]*>/);
		expect(first).toMatch(/<h2[^>]*id="att-co"[^>]*>AT&amp;T &amp; Co\.<\/h2>/);
		expect(first).toMatch(/<h2[^>]*id="section"[^>]*>!!!<\/h2>/);
		expect(first).toMatch(/<h2[^>]*id="collision-2"[^>]*>Collision<\/h2>/);
		expect(first).toMatch(/<h2[^>]*id="collision-heading-2"[^>]*>Collision heading<\/h2>/);
		expect(first).toContain('<div id="collision">Existing target</div>');
		expect(first).toContain('<h2 id="collision-heading">Existing heading target</h2>');
		expect(first).toMatch(/<h2[^>]*id="isolated-target"[^>]*>Isolated target<\/h2>/);
		expect(first).toContain(
			"&amp;lt;h2 id='isolated-target'&amp;gt;Isolated HTML&amp;lt;/h2&amp;gt;",
		);
		expect(first).toMatch(/<iframe[^>]*sandbox="([^"]*allow-scripts[^"]*)"/);
		expect(first).not.toMatch(/<iframe[^>]*sandbox="[^"]*allow-same-origin/);
		expect(first).toContain('<h2 id="explicit-section">Already explicit</h2>');
		expect(first).toContain("<h1>Untouched h1</h1>");
		expect(first).toContain("<p>Untouched paragraph</p>");
		expect(first).not.toMatch(/id="heading-\d+"/);

		query.entry = entry(collection, [block("h2", "Inserted earlier", "inserted"), ...content]);
		const second = await container.renderToString(component, {
			request: new Request(`http://localhost/${collection}/anchor-test`),
			params: { slug: "anchor-test" },
		});
		expect(second).toMatch(/<h3[^>]*id="third-heading"[^>]*>Third heading<\/h3>/);
	});
});
