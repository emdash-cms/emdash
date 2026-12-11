import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiPath, encodePathSegment, withQuery } from "../../../src/utils/api-path.js";
import type { TestServerContext } from "../server.js";
import { assertNodeVersion, createTestServer } from "../server.js";

/** Slugs with each character the segment-safe encoding keeps and `encodeURIComponent` escapes. */
const SLUGS = ["c++", "a:b", "user@host", "a,b", "a=b", "a;b", "rock&roll", "us$"];
const PATH_SLUGS = ["a/b", "a?b#c", "%41", "%2e%2e"];

let ctx: TestServerContext;

function request(path: string, init: RequestInit = {}) {
	return fetch(`${ctx.baseUrl}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${ctx.token}`,
			"Content-Type": "application/json",
			"X-EmDash-Request": "1",
		},
	});
}

beforeAll(async () => {
	assertNodeVersion();
	ctx = await createTestServer({ port: 4628 });
	for (const slug of [...SLUGS, ...PATH_SLUGS]) {
		const response = await request("/_emdash/api/taxonomies/tag/terms", {
			method: "POST",
			body: JSON.stringify({ slug, label: slug }),
		});
		expect(response.status, slug).toBe(201);
	}
});

afterAll(async () => {
	await ctx?.cleanup();
});

describe("term slugs in API paths", () => {
	it.each(SLUGS)("leaves %j as it is in the path segment", (slug) => {
		expect(encodePathSegment(slug)).toBe(slug);
		expect(encodePathSegment(slug)).not.toBe(encodeURIComponent(slug));
	});

	it.each(SLUGS)("reaches the term route as %j", async (slug) => {
		const path = apiPath`/_emdash/api/taxonomies/${"tag"}/terms/${slug}`;
		const response = await request(String(path));
		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: { term: { slug: string } } };
		expect(body.data.term.slug).toBe(slug);
	});
});

describe("path-like term slugs", () => {
	it.each(PATH_SLUGS)("supports the full lifecycle for %j", async (slug) => {
		const termPath = apiPath`/_emdash/api/taxonomies/${"tag"}/terms/${slug}`;
		const translationsPath = apiPath`${termPath}/translations`;
		const getTerm = (locale?: string) =>
			request(String(locale ? withQuery(termPath, { locale }) : termPath));

		const initial = await getTerm();
		expect(initial.status).toBe(200);
		const initialBody = (await initial.json()) as {
			data: { term: { id: string; slug: string; label: string } };
		};
		expect(initialBody.data.term.slug).toBe(slug);

		const updatedLabel = `updated ${slug}`;
		const updated = await request(String(termPath), {
			method: "PUT",
			body: JSON.stringify({ label: updatedLabel }),
		});
		expect(updated.status).toBe(200);

		const translations = await request(String(translationsPath));
		expect(translations.status).toBe(200);
		const translationsBody = (await translations.json()) as {
			data: { translations: { id: string; slug: string; label: string; locale: string }[] };
		};
		expect(translationsBody.data.translations).toEqual([
			{ id: initialBody.data.term.id, slug, label: updatedLabel, locale: "en" },
		]);

		const french = await request(String(translationsPath), {
			method: "POST",
			body: JSON.stringify({ locale: "fr", label: `fr ${slug}` }),
		});
		expect(french.status).toBe(201);

		const englishAfterTranslation = await getTerm("en");
		expect(englishAfterTranslation.status).toBe(200);
		const englishBody = (await englishAfterTranslation.json()) as {
			data: { term: { slug: string; label: string; locale: string } };
		};
		expect(englishBody.data.term).toMatchObject({
			slug,
			label: updatedLabel,
			locale: "en",
		});

		const frenchTerm = await getTerm("fr");
		expect(frenchTerm.status).toBe(200);
		const frenchBody = (await frenchTerm.json()) as {
			data: { term: { slug: string; label: string; locale: string } };
		};
		expect(frenchBody.data.term).toMatchObject({ slug, label: `fr ${slug}`, locale: "fr" });

		const deleted = await request(String(withQuery(termPath, { locale: "en" })), {
			method: "DELETE",
		});
		expect(deleted.status).toBe(200);
		expect((await getTerm("en")).status).toBe(404);
		expect((await getTerm("fr")).status).toBe(200);
	});
});
