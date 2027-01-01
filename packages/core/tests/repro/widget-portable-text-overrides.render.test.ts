import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import CustomPortableTextLink from "./fixtures/CustomPortableTextLink.astro";

vi.mock("../../src/widgets/index.js", () => ({
	getWidgetAreaWithCacheHint: async () => ({
		data: {
			name: "footer",
			widgets: [
				{
					id: "content-widget",
					type: "content",
					content: [
						{
							_type: "block",
							_key: "widget-paragraph",
							style: "normal",
							markDefs: [{ _type: "link", _key: "widget-link", href: "/widget" }],
							children: [
								{
									_type: "span",
									_key: "widget-span",
									text: "Widget link",
									marks: ["widget-link"],
								},
							],
						},
					],
				},
			],
		},
		cacheHint: {},
	}),
}));

import WidgetArea from "../../src/components/WidgetArea.astro";
import WidgetRenderer from "../../src/components/WidgetRenderer.astro";

const components = { mark: { link: CustomPortableTextLink } };
const widget = {
	id: "content-widget",
	type: "content" as const,
	content: [
		{
			_type: "block",
			_key: "widget-paragraph",
			style: "normal",
			markDefs: [{ _type: "link", _key: "widget-link", href: "/widget" }],
			children: [
				{ _type: "span", _key: "widget-span", text: "Widget link", marks: ["widget-link"] },
			],
		},
	],
};

describe("widget PortableText component overrides", () => {
	it("forwards components from WidgetRenderer to content widgets", async () => {
		const container = await AstroContainer.create();
		const html = await container.renderToString(WidgetRenderer, { props: { widget, components } });

		const document = new JSDOM(html).window.document;
		expect(document.querySelectorAll('p a[data-custom-link="true"]')).toHaveLength(1);
		expect(document.querySelectorAll("p")).toHaveLength(1);
	});

	it("forwards components from WidgetArea to content widgets", async () => {
		const container = await AstroContainer.create();
		const html = await container.renderToString(WidgetArea, {
			props: { name: "footer", components },
		});

		const document = new JSDOM(html).window.document;
		expect(document.querySelectorAll('p a[data-custom-link="true"]')).toHaveLength(1);
		expect(document.querySelectorAll("p")).toHaveLength(1);

		const defaults = await container.renderToString(WidgetArea, { props: { name: "footer" } });
		const defaultDocument = new JSDOM(defaults).window.document;
		expect(defaultDocument.querySelectorAll("a")).toHaveLength(1);
		expect(defaultDocument.querySelectorAll('a[data-custom-link="true"]')).toHaveLength(0);
	});
});
