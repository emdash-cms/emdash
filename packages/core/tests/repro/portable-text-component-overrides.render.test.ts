import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import PortableText from "../../src/components/PortableText.astro";
import CustomOrderedList from "./fixtures/CustomOrderedList.astro";
import CustomPortableTextBlock from "./fixtures/CustomPortableTextBlock.astro";
import CustomPortableTextLink from "./fixtures/CustomPortableTextLink.astro";
import CustomPortableTextType from "./fixtures/CustomPortableTextType.astro";

const linkMark = {
	_type: "link",
	_key: "link",
	href: "/custom-link",
};

function paragraph(key: string, text: string, marks: string[] = ["link"]) {
	return {
		_type: "block",
		_key: key,
		style: "normal",
		markDefs: [linkMark],
		children: [{ _type: "span", _key: `${key}-span`, text, marks }],
	};
}

const table = {
	_type: "table",
	_key: "table",
	hasHeaderRow: true,
	rows: [
		{
			_type: "tableRow",
			_key: "header-row",
			cells: [
				{
					_type: "tableCell",
					_key: "header-cell",
					isHeader: true,
					content: [{ _type: "span", _key: "header-span", text: "Header", marks: ["link"] }],
					markDefs: [linkMark],
				},
			],
		},
		{
			_type: "tableRow",
			_key: "body-row",
			cells: [
				{
					_type: "tableCell",
					_key: "body-cell",
					content: [{ _type: "span", _key: "body-span", text: "Body", marks: ["link"] }],
					markDefs: [linkMark],
				},
			],
		},
	],
};

const quote = [paragraph("quote-one", "Quoted one"), paragraph("quote-two", "Quoted two")].map(
	(block) => ({ ...block, style: "blockquote" }),
);

const nestedCover = {
	_type: "cover",
	_key: "nested-cover",
	content: [paragraph("cover", "Cover"), ...quote, table],
};

const nestedColumns = {
	_type: "columns",
	_key: "nested-columns",
	columns: [
		{
			_type: "column",
			_key: "column",
			content: [
				paragraph("column", "Column"),
				nestedCover,
				{
					_type: "custom-card",
					_key: "nested-custom-card",
					content: [{ _type: "span", _key: "nested-card-span", text: "Nested card", marks: [] }],
				},
				{
					_type: "block",
					_key: "nested-list-item",
					style: "normal",
					listItem: "number",
					level: 1,
					listId: "nested-list",
					markDefs: [],
					children: [{ _type: "span", _key: "nested-list-span", text: "Nested list", marks: [] }],
				},
			],
		},
	],
};

const value = [
	paragraph("outer", "Outer"),
	...quote,
	table,
	nestedColumns,
	{
		_type: "block",
		_key: "list-item",
		style: "normal",
		listItem: "number",
		level: 1,
		listId: "list",
		listStart: 4,
		markDefs: [],
		children: [{ _type: "span", _key: "list-span", text: "List", marks: [] }],
	},
];

const components = {
	mark: { link: CustomPortableTextLink },
	block: { normal: CustomPortableTextBlock },
	type: { "custom-card": CustomPortableTextType },
	list: { number: CustomOrderedList },
};

async function render(props: Record<string, unknown>) {
	const container = await AstroContainer.create();
	return container.renderToString(PortableText, { props: { value, ...props } });
}

describe("PortableText component overrides", () => {
	it.each(["record", "component"])(
		"applies %s overrides in every nested container",
		async (mode) => {
			const before = structuredClone(value);
			const document = new JSDOM(
				await render({
					components: {
						...components,
						mark: mode === "record" ? components.mark : CustomPortableTextLink,
					},
				}),
			).window.document;
			const links = document.querySelectorAll('a[data-custom-link="true"]');
			const blockquotes = document.querySelectorAll("blockquote");
			const tables = document.querySelectorAll("table");
			const column = document.querySelector(".emdash-column");
			const cover = document.querySelector(".emdash-cover");

			expect(links).toHaveLength(11);
			expect(document.body.querySelectorAll('body > p a[data-custom-link="true"]')).toHaveLength(1);
			expect(blockquotes).toHaveLength(2);
			for (const blockquote of blockquotes) {
				expect(blockquote.querySelectorAll(":scope > p")).toHaveLength(2);
				expect(blockquote.querySelector("blockquote")).toBeNull();
				expect(blockquote.querySelectorAll('a[data-custom-link="true"]')).toHaveLength(2);
				expect(blockquote.querySelectorAll("[data-custom-block]")).toHaveLength(0);
			}
			for (const renderedTable of tables) {
				expect(renderedTable.querySelectorAll("tbody td, thead th")).toHaveLength(2);
				expect(renderedTable.querySelectorAll('p[data-custom-block="normal"]')).toHaveLength(2);
				expect(renderedTable.querySelectorAll('a[data-custom-link="true"]')).toHaveLength(2);
			}
			expect(column).not.toBeNull();
			expect(column?.querySelectorAll(':scope > p a[data-custom-link="true"]')).toHaveLength(1);
			expect(cover).not.toBeNull();
			expect(
				cover?.querySelectorAll('.emdash-cover__content > p a[data-custom-link="true"]'),
			).toHaveLength(1);
			expect(column?.querySelector('[data-custom-type="custom-card"]')).not.toBeNull();
			expect(column?.querySelector('ol[data-custom-list="true"]')).not.toBeNull();
			expect(document.querySelector('body > p[data-custom-block="normal"]')).not.toBeNull();
			expect(column?.querySelector(':scope > p[data-custom-block="normal"]')).not.toBeNull();
			expect(
				cover?.querySelector('.emdash-cover__content > p[data-custom-block="normal"]'),
			).not.toBeNull();
			expect(value).toEqual(before);
		},
	);

	it("keeps defaults and user overrides isolated across concurrent renders", async () => {
		const [overriddenHtml, defaultHtml] = await Promise.all([
			render({ components }),
			render({ onMissingComponent: false }),
		]);
		const overridden = new JSDOM(overriddenHtml).window.document;
		const defaults = new JSDOM(defaultHtml).window.document;

		expect(overridden.querySelectorAll('a[data-custom-link="true"]')).toHaveLength(11);
		expect(defaults.querySelectorAll("a")).toHaveLength(11);
		expect(defaults.querySelectorAll('a[data-custom-link="true"]')).toHaveLength(0);
		expect(defaults.querySelectorAll("blockquote > p")).toHaveLength(4);
		expect(defaults.querySelectorAll(".emdash-column > p a")).toHaveLength(1);
		expect(defaults.querySelectorAll(".emdash-cover__content > p a")).toHaveLength(1);
	});
});
