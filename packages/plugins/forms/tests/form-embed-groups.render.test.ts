/**
 * Radio and checkbox groups have no single control a `<label for>` can point at, so the group is named by its
 * fieldset's legend. Without it, assistive technology announces an unnamed group.
 */
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, test, vi } from "vitest";

import type { PublicFormDefinition } from "../src/public-definition.js";

const definition: PublicFormDefinition = {
	name: "Contact",
	slug: "contact",
	pages: [
		{
			fields: [
				{
					id: "reply",
					type: "radio",
					label: "How should we reply?",
					name: "reply",
					required: true,
					width: "full",
					options: [
						{ label: "Email", value: "email" },
						{ label: "Phone", value: "phone" },
					],
				},
				{
					id: "topics",
					type: "checkbox-group",
					label: "Topics",
					name: "topics",
					required: false,
					width: "full",
					options: [
						{ label: "Sales", value: "sales" },
						{ label: "Support", value: "support" },
					],
				},
			],
		},
	],
	settings: { spamProtection: "honeypot", submitLabel: "Send" },
	status: "active",
	_turnstileSiteKey: null,
};

vi.mock("emdash/plugin-utils", () => ({ getPublicPluginApiRouteHandler: () => undefined }));
vi.mock("../src/public-definition.js", () => ({
	loadPublicFormDefinition: () => Promise.resolve(definition),
}));

const idsIn = (html: string): string[] => Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
const labelTargetsIn = (html: string): string[] =>
	Array.from(html.matchAll(/<label[^>]*\sfor="([^"]+)"/g), (m) => m[1]);
const legendOf = (html: string, groupClass: string): string | undefined =>
	html
		.match(
			new RegExp(`<fieldset[^>]*class="${groupClass}"[^>]*>\\s*<legend[^>]*>([\\s\\S]*?)</legend>`),
		)?.[1]
		?.replace(/<[^>]+>/g, "")
		.trim();

describe("FormEmbed choice groups", () => {
	let html: string;

	beforeAll(async () => {
		const { default: FormEmbed } = await import("../src/astro/FormEmbed.astro");
		const container = await AstroContainer.create();
		html = await container.renderToString(FormEmbed, { props: { node: { formId: "contact" } } });
	});

	test("a radio group is named by its legend", () => {
		expect(legendOf(html, "ec-form-radio-group")).toBe("How should we reply?*");
	});

	test("a checkbox group is named by its legend", () => {
		expect(legendOf(html, "ec-form-checkbox-group")).toBe("Topics");
	});

	test("no label points at an id that does not exist", () => {
		const ids = new Set(idsIn(html));
		for (const target of labelTargetsIn(html)) {
			expect(ids.has(target), `label for="${target}" matches an id`).toBe(true);
		}
	});
});
