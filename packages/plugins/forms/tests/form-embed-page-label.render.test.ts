/**
 * A single-page form has nothing to tell apart, so its page fieldset carries no generated "Page 1" name: it only
 * added an extra English group announcement before the first field.
 */
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, test, vi } from "vitest";

import type { PublicFormDefinition } from "../src/public-definition.js";

const field = { type: "text", required: false, width: "full" } as const;
const definition: PublicFormDefinition = {
	name: "Contact",
	slug: "contact",
	pages: [],
	settings: { spamProtection: "honeypot", submitLabel: "Send" },
	status: "active",
	_turnstileSiteKey: null,
};

vi.mock("emdash/plugin-utils", () => ({ getPublicPluginApiRouteHandler: () => undefined }));
vi.mock("../src/public-definition.js", () => ({
	loadPublicFormDefinition: () => Promise.resolve(definition),
}));

async function pageLabels(pages: PublicFormDefinition["pages"]): Promise<Array<string | null>> {
	definition.pages = pages;
	const { default: FormEmbed } = await import("../src/astro/FormEmbed.astro");
	const container = await AstroContainer.create();
	const html = await container.renderToString(FormEmbed, {
		props: { node: { formId: "contact" } },
	});
	return Array.from(
		html.matchAll(/<fieldset[^>]*class="ec-form-page"[^>]*>/g),
		(m) => m[0].match(/aria-label="([^"]*)"/)?.[1] ?? null,
	);
}

describe("FormEmbed page names", () => {
	test("a single page has no generated name", async () => {
		expect(await pageLabels([{ fields: [{ ...field, id: "a", label: "A", name: "a" }] }])).toEqual([
			null,
		]);
	});

	test("a single page keeps the title an editor gave it", async () => {
		expect(
			await pageLabels([
				{ title: "Contact", fields: [{ ...field, id: "a", label: "A", name: "a" }] },
			]),
		).toEqual(["Contact"]);
	});

	test("pages of a multi-page form are still named", async () => {
		expect(
			await pageLabels([
				{ title: "About you", fields: [{ ...field, id: "a", label: "A", name: "a" }] },
				{ fields: [{ ...field, id: "b", label: "B", name: "b" }] },
			]),
		).toEqual(["About you", "Page 2"]);
	});
});
