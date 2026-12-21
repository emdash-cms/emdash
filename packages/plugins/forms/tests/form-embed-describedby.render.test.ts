/**
 * A field's help text and error message are only announced with the field when the control (or, for radios and
 * checkbox groups, the group) points at them with aria-describedby.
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
					id: "email",
					type: "email",
					label: "Email",
					name: "email",
					required: true,
					width: "full",
					helpText: "We only use it to reply.",
				},
				{
					id: "message",
					type: "textarea",
					label: "Message",
					name: "message",
					required: false,
					width: "full",
				},
				{
					id: "reply",
					type: "radio",
					label: "How should we reply?",
					name: "reply",
					required: true,
					width: "full",
					helpText: "Pick one.",
					options: [
						{ label: "Email", value: "email" },
						{ label: "Phone", value: "phone" },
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

/** The text of the elements an element's aria-describedby points at, in order */
function descriptionOf(html: string, openingTag: RegExp): string[] {
	const tag = html.match(openingTag)?.[0];
	const ids = tag?.match(/aria-describedby="([^"]+)"/)?.[1]?.split(" ") ?? [];
	return ids.map((id) => {
		const element = html.match(new RegExp(`<span[^>]*\\sid="${id}"[^>]*>([\\s\\S]*?)</span>`));
		expect(element, `aria-describedby target "${id}" exists`).not.toBeNull();
		return element![1]!.trim();
	});
}

describe("FormEmbed descriptions", () => {
	let html: string;

	beforeAll(async () => {
		const { default: FormEmbed } = await import("../src/astro/FormEmbed.astro");
		const container = await AstroContainer.create();
		html = await container.renderToString(FormEmbed, { props: { node: { formId: "contact" } } });
	});

	test("a control is described by its help text and its error message", () => {
		expect(descriptionOf(html, /<input[^>]*name="email"[^>]*>/)).toEqual([
			"We only use it to reply.",
			"",
		]);
	});

	test("a control without help text is described by its error message", () => {
		expect(descriptionOf(html, /<textarea[^>]*>/)).toEqual([""]);
	});

	test("a radio group is described by its help text and error message", () => {
		expect(descriptionOf(html, /<fieldset[^>]*class="ec-form-radio-group"[^>]*>/)).toEqual([
			"Pick one.",
			"",
		]);
	});
});
