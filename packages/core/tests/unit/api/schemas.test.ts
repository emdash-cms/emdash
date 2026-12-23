import { describe, it, expect } from "vitest";

import {
	blockFieldDefinitionSchema,
	contentCreateBody,
	contentListQuery,
	contentTrashQuery,
	contentUpdateBody,
	createFieldBody,
	updateFieldBody,
	httpUrl,
	localeCode,
	localeFilterQuery,
	mediaUploadUrlBody,
	DEFAULT_MAX_UPLOAD_SIZE,
} from "../../../src/api/schemas/index.js";

describe("contentCreateBody schema", () => {
	it("accepts status 'draft'", () => {
		const result = contentCreateBody.parse({ data: { title: "Hi" }, status: "draft" });
		expect(result.status).toBe("draft");
	});

	it("accepts omitted status", () => {
		const result = contentCreateBody.parse({ data: { title: "Hi" } });
		expect(result.status).toBeUndefined();
	});

	it("rejects status 'published'", () => {
		expect(() => contentCreateBody.parse({ data: { title: "Hi" }, status: "published" })).toThrow();
	});

	it("rejects status 'scheduled'", () => {
		expect(() => contentCreateBody.parse({ data: { title: "Hi" }, status: "scheduled" })).toThrow();
	});

	it("preserves publishedAt and createdAt when valid ISO 8601 datetimes are provided", () => {
		const result = contentCreateBody.parse({
			data: { title: "Hi" },
			publishedAt: "2019-03-15T10:30:00.000Z",
			createdAt: "2019-03-15T10:30:00.000Z",
		});
		expect(result.publishedAt).toBe("2019-03-15T10:30:00.000Z");
		expect(result.createdAt).toBe("2019-03-15T10:30:00.000Z");
	});

	it("accepts offset-suffixed ISO datetimes", () => {
		const result = contentCreateBody.parse({
			data: { title: "Hi" },
			publishedAt: "2019-03-15T10:30:00+00:00",
		});
		expect(result.publishedAt).toBe("2019-03-15T10:30:00+00:00");
	});

	it("accepts minute-precision ISO datetimes", () => {
		const result = contentCreateBody.parse({
			data: { title: "Hi" },
			publishedAt: "2019-03-15T10:30Z",
		});
		expect(result.publishedAt).toBe("2019-03-15T10:30Z");
	});

	it("rejects malformed datetime strings", () => {
		expect(() =>
			contentCreateBody.parse({ data: { title: "Hi" }, publishedAt: "yesterday" }),
		).toThrow();
		expect(() =>
			contentCreateBody.parse({ data: { title: "Hi" }, createdAt: "2019-03-15" }),
		).toThrow();
	});

	it("accepts null to explicitly clear the field", () => {
		const result = contentCreateBody.parse({ data: { title: "Hi" }, publishedAt: null });
		expect(result.publishedAt).toBeNull();
	});

	it("preserves references when provided", () => {
		const result = contentCreateBody.parse({
			data: {},
			references: { grp_x: ["a", "b"] },
		});
		expect(result.references).toEqual({ grp_x: ["a", "b"] });
	});

	it("accepts omitted references", () => {
		const result = contentCreateBody.parse({ data: {} });
		expect(result.references).toBeUndefined();
	});
});

describe("contentUpdateBody schema", () => {
	it("should pass through skipRevision when present", () => {
		const input = {
			data: { title: "Hello" },
			skipRevision: true,
		};
		const result = contentUpdateBody.parse(input);
		expect(result.skipRevision).toBe(true);
	});

	it("should accept updates without skipRevision", () => {
		const input = {
			data: { title: "Hello" },
		};
		const result = contentUpdateBody.parse(input);
		expect(result.skipRevision).toBeUndefined();
	});

	it("accepts status 'draft'", () => {
		const result = contentUpdateBody.parse({ data: { title: "Hi" }, status: "draft" });
		expect(result.status).toBe("draft");
	});

	it("accepts omitted status", () => {
		const result = contentUpdateBody.parse({ data: { title: "Hi" } });
		expect(result.status).toBeUndefined();
	});

	it("rejects status 'published'", () => {
		expect(() => contentUpdateBody.parse({ data: { title: "Hi" }, status: "published" })).toThrow();
	});

	it("rejects status 'scheduled'", () => {
		expect(() => contentUpdateBody.parse({ data: { title: "Hi" }, status: "scheduled" })).toThrow();
	});

	it("preserves publishedAt when a valid ISO 8601 datetime is provided", () => {
		const result = contentUpdateBody.parse({
			data: { title: "Hi" },
			publishedAt: "2019-03-15T10:30:00.000Z",
		});
		expect(result.publishedAt).toBe("2019-03-15T10:30:00.000Z");
	});

	it("rejects malformed publishedAt strings", () => {
		expect(() =>
			contentUpdateBody.parse({ data: { title: "Hi" }, publishedAt: "yesterday" }),
		).toThrow();
	});

	it("strips createdAt — treat created_at as immutable on update", () => {
		const result = contentUpdateBody.parse({
			data: { title: "Hi" },
			createdAt: "2019-03-15T10:30:00.000Z",
		} as Parameters<typeof contentUpdateBody.parse>[0]);
		expect("createdAt" in result).toBe(false);
	});

	it("preserves references when provided", () => {
		const result = contentUpdateBody.parse({
			data: { title: "Hi" },
			references: { grp_x: ["a", "b"] },
		});
		expect(result.references).toEqual({ grp_x: ["a", "b"] });
	});

	it("accepts omitted references", () => {
		const result = contentUpdateBody.parse({ data: { title: "Hi" } });
		expect(result.references).toBeUndefined();
	});
});

describe("localeCode validator", () => {
	// The site config, stored locale columns, and public query path keep raw
	// BCP-47 casing, so the schema must preserve it instead of normalizing it.
	it("preserves region/script subtag casing", () => {
		expect(localeCode.parse("zh-TW")).toBe("zh-TW");
		expect(localeCode.parse("pt-BR")).toBe("pt-BR");
		expect(localeCode.parse("zh-Hant")).toBe("zh-Hant");
	});

	it("leaves plain language codes unchanged", () => {
		expect(localeCode.parse("en")).toBe("en");
	});

	it("still accepts mixed-case input (case-insensitive validation)", () => {
		expect(localeCode.parse("EN-us")).toBe("EN-us");
	});

	it("rejects malformed locale codes", () => {
		expect(() => localeCode.parse("english")).toThrow();
		expect(() => localeCode.parse("e")).toThrow();
		expect(() => localeCode.parse("en_US")).toThrow();
	});

	it("contentListQuery keeps the ?locale= filter casing", () => {
		const result = contentListQuery.parse({ locale: "zh-TW" });
		expect(result.locale).toBe("zh-TW");
	});

	it("contentListQuery treats ?status=all as no status filter", () => {
		expect(contentListQuery.parse({ status: "all" }).status).toBeUndefined();
	});

	it("contentListQuery rejects a status no entry can have", () => {
		expect(() => contentListQuery.parse({ status: "publishd" })).toThrow();
	});

	it("contentListQuery still filters by WordPress-style statuses such as pending", () => {
		expect(contentListQuery.parse({ status: "pending" }).status).toBe("pending");
	});

	it("content list and trash queries take a numbered page, but not with a cursor", () => {
		for (const query of [contentListQuery, contentTrashQuery]) {
			expect(query.parse({ page: "2" }).page).toBe(2);
			expect(() => query.parse({ page: "2", cursor: "cursor" })).toThrow();
		}
	});

	it("contentListQuery parses bounded indexed field filters", () => {
		const result = contentListQuery.parse({
			fieldFilters: JSON.stringify({
				priority: { in: ["urgent", "high"] },
				score: { gte: 80 },
				resolved: false,
			}),
		});

		expect(result.fieldFilters).toEqual({
			priority: { in: ["urgent", "high"] },
			score: { gte: 80 },
			resolved: false,
		});
	});

	it("contentListQuery rejects malformed or unsupported field filters", () => {
		expect(() => contentListQuery.parse({ fieldFilters: "not-json" })).toThrow();
		expect(() =>
			contentListQuery.parse({ fieldFilters: JSON.stringify({ priority: { in: [] } }) }),
		).toThrow();
		expect(() =>
			contentListQuery.parse({ fieldFilters: JSON.stringify({ "priority;drop": "urgent" }) }),
		).toThrow();
	});

	it("contentListQuery enforces indexed field filter boundaries", () => {
		const twentyFilters = Object.fromEntries(
			Array.from({ length: 20 }, (_, index) => [`field_${index}`, index]),
		);
		expect(
			contentListQuery.parse({ fieldFilters: JSON.stringify(twentyFilters) }).fieldFilters,
		).toEqual(twentyFilters);
		expect(() =>
			contentListQuery.parse({
				fieldFilters: JSON.stringify({ ...twentyFilters, field_20: 20 }),
			}),
		).toThrow();

		const fiftyValues = Array.from({ length: 50 }, (_, index) => index);
		expect(
			contentListQuery.parse({
				fieldFilters: JSON.stringify({ score: { in: fiftyValues } }),
			}).fieldFilters,
		).toEqual({ score: { in: fiftyValues } });
		expect(() =>
			contentListQuery.parse({
				fieldFilters: JSON.stringify({ score: { in: [...fiftyValues, 50] } }),
			}),
		).toThrow();
		expect(() =>
			contentListQuery.parse({
				fieldFilters: JSON.stringify({
					queue: { in: Array.from({ length: 30 }, (_, index) => `queue-${index}`) },
					resolved: { in: Array.from({ length: 21 }, (_, index) => index % 2 === 0) },
				}),
			}),
		).toThrow();

		expect(
			contentListQuery.parse({
				fieldFilters: JSON.stringify({ queue: "x".repeat(2048) }),
			}).fieldFilters,
		).toEqual({ queue: "x".repeat(2048) });
		expect(() =>
			contentListQuery.parse({
				fieldFilters: JSON.stringify({ queue: "x".repeat(2049) }),
			}),
		).toThrow();
	});

	it("contentListQuery parses taxonomy term filters", () => {
		const result = contentListQuery.parse({
			termFilters: JSON.stringify({ topics: ["rodeo", "polo"], places: ["kentucky"] }),
		});

		expect(result.termFilters).toEqual({ topics: ["rodeo", "polo"], places: ["kentucky"] });
	});

	it("contentListQuery enforces taxonomy term filter boundaries", () => {
		const parse = (value: unknown) =>
			contentListQuery.parse({ termFilters: JSON.stringify(value) }).termFilters;

		expect(() => contentListQuery.parse({ termFilters: "not-json" })).toThrow();
		expect(() => parse({ topics: [] })).toThrow();
		expect(() => parse({ topics: [""] })).toThrow();
		expect(() => parse({ "topics;drop": ["rodeo"] })).toThrow();
		expect(() => parse({ Topics: ["rodeo"] })).toThrow();
		expect(() => parse({ [`t${"x".repeat(63)}`]: ["rodeo"] })).toThrow();
		expect(parse({ topics: ["x".repeat(200)] })).toEqual({ topics: ["x".repeat(200)] });
		expect(() => parse({ topics: ["x".repeat(201)] })).toThrow();

		const ten = Object.fromEntries(
			Array.from({ length: 10 }, (_, index) => [`tax_${index}`, ["a"]]),
		);
		expect(parse(ten)).toEqual(ten);
		expect(() => parse({ ...ten, tax_10: ["a"] })).toThrow();

		// Slugs are bound as one JSON value per taxonomy, so their number has no
		// parameter budget; only the raw parameter's length bounds it.
		const many = Array.from({ length: 300 }, (_, index) => `slug-${index}`);
		expect(parse({ topics: many })).toEqual({ topics: many });
		expect(() =>
			contentListQuery.parse({ termFilters: JSON.stringify({ topics: ["x".repeat(8192)] }) }),
		).toThrow();
	});

	it("contentCreateBody keeps the locale casing", () => {
		const result = contentCreateBody.parse({ data: { title: "Hi" }, locale: "pt-BR" });
		expect(result.locale).toBe("pt-BR");
	});

	it("localeFilterQuery keeps the ?locale= casing and rejects malformed values", () => {
		expect(localeFilterQuery.parse({ locale: "zh-TW" }).locale).toBe("zh-TW");
		expect(localeFilterQuery.parse({}).locale).toBeUndefined();
		expect(() => localeFilterQuery.parse({ locale: "_invalid_" })).toThrow();
	});
});

describe("httpUrl validator", () => {
	it("accepts http URLs", () => {
		expect(httpUrl.parse("http://example.com")).toBe("http://example.com");
	});

	it("accepts https URLs", () => {
		expect(httpUrl.parse("https://example.com/path?q=1")).toBe("https://example.com/path?q=1");
	});

	it("rejects javascript: URIs", () => {
		expect(() => httpUrl.parse("javascript:alert(1)")).toThrow();
	});

	it("rejects data: URIs", () => {
		expect(() => httpUrl.parse("data:text/html,<script>alert(1)</script>")).toThrow();
	});

	it("rejects ftp: URIs", () => {
		expect(() => httpUrl.parse("ftp://example.com")).toThrow();
	});

	it("rejects empty string", () => {
		expect(() => httpUrl.parse("")).toThrow();
	});

	it("rejects non-URL strings", () => {
		expect(() => httpUrl.parse("not a url")).toThrow();
	});

	it("is case-insensitive for scheme", () => {
		expect(httpUrl.parse("HTTPS://EXAMPLE.COM")).toBe("HTTPS://EXAMPLE.COM");
	});
});

describe("createFieldBody / updateFieldBody — allowedMimeTypes", () => {
	it("preserves allowedMimeTypes on image repeater sub-fields", () => {
		const result = createFieldBody.parse({
			slug: "cards",
			label: "Cards",
			type: "repeater",
			validation: {
				subFields: [
					{
						slug: "logo",
						label: "Logo",
						type: "image",
						validation: { allowedMimeTypes: ["image/svg+xml"] },
					},
				],
			},
		});
		expect(result.validation?.subFields?.[0]?.validation?.allowedMimeTypes).toEqual([
			"image/svg+xml",
		]);
	});

	it("preserves allowedMimeTypes through createFieldBody parse", () => {
		const result = createFieldBody.parse({
			slug: "attachment",
			label: "Attachment",
			type: "file",
			validation: { allowedMimeTypes: ["application/pdf"] },
		});
		expect(result.validation?.allowedMimeTypes).toEqual(["application/pdf"]);
	});

	it("preserves allowedMimeTypes through updateFieldBody parse", () => {
		const result = updateFieldBody.parse({
			label: "Attachment",
			validation: { allowedMimeTypes: ["font/", "application/font-woff"] },
		});
		expect(result.validation?.allowedMimeTypes).toEqual(["font/", "application/font-woff"]);
	});

	it("preserves type through updateFieldBody parse (so #1397 type changes reach the registry)", () => {
		const result = updateFieldBody.parse({ type: "slug", validation: null });
		expect(result.type).toBe("slug");
	});
});

describe("mediaUploadUrlBody schema factory", () => {
	it("DEFAULT_MAX_UPLOAD_SIZE is 50 MB", () => {
		expect(DEFAULT_MAX_UPLOAD_SIZE).toBe(50 * 1024 * 1024);
	});

	it("rejects size above the configured limit", () => {
		const schema = mediaUploadUrlBody(1_000);
		expect(() =>
			schema.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 1_001 }),
		).toThrow();
	});

	it("accepts size equal to the configured limit", () => {
		const schema = mediaUploadUrlBody(1_000);
		const result = schema.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 1_000 });
		expect(result.size).toBe(1_000);
	});

	it("accepts size below the configured limit", () => {
		const schema = mediaUploadUrlBody(1_000);
		const result = schema.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 500 });
		expect(result.size).toBe(500);
	});

	it("accepts an empty file", () => {
		const schema = mediaUploadUrlBody(1_000);
		const result = schema.parse({ filename: "empty.pdf", contentType: "application/pdf", size: 0 });
		expect(result.size).toBe(0);
	});

	it("accepts client content hashes in existing formats", () => {
		const schema = mediaUploadUrlBody(1_000);
		const contentHash = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
		const result = schema.parse({
			filename: "a.jpg",
			contentType: "image/jpeg",
			size: 500,
			contentHash,
		});
		expect(result.contentHash).toBe(contentHash);
	});

	it("each call returns an independent schema with its own limit", () => {
		const strict = mediaUploadUrlBody(100);
		const loose = mediaUploadUrlBody(1_000_000);
		expect(() =>
			strict.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 500 }),
		).toThrow();
		expect(() =>
			loose.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 500 }),
		).not.toThrow();
	});

	it("throws when maxSize is NaN", () => {
		expect(() => mediaUploadUrlBody(NaN)).toThrow(/maxUploadSize/);
	});

	it("throws when maxSize is 0", () => {
		expect(() => mediaUploadUrlBody(0)).toThrow(/maxUploadSize/);
	});

	it("throws when maxSize is negative", () => {
		expect(() => mediaUploadUrlBody(-1024)).toThrow(/maxUploadSize/);
	});

	it("error message uses whole MB, not fractional", () => {
		const schema = mediaUploadUrlBody(75_000_000);
		let errorMessage = "";
		try {
			schema.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 75_000_001 });
		} catch (e) {
			errorMessage = String(e);
		}
		expect(errorMessage).not.toBe("");
		expect(errorMessage).not.toMatch(/\d+\.\d+MB/);
	});

	it("error message does not overstate the limit in MB", () => {
		// 75_000_000 bytes / 1024 / 1024 ≈ 71.5 MB; floor gives 71, round gives 72
		const schema = mediaUploadUrlBody(75_000_000);
		let errorMessage = "";
		try {
			schema.parse({ filename: "a.jpg", contentType: "image/jpeg", size: 75_000_001 });
		} catch (e) {
			errorMessage = String(e);
		}
		expect(errorMessage).toContain("71MB");
	});
});

describe("repeater sub-field darkVariant", () => {
	const repeater = (subField: Record<string, unknown>) => ({
		slug: "logos",
		label: "Logos",
		type: "repeater",
		validation: { subFields: [{ slug: "logo", label: "Logo", ...subField }] },
	});

	it("keeps darkVariant on an image sub-field", () => {
		const result = createFieldBody.parse(repeater({ type: "image", darkVariant: true }));
		expect(result.validation?.subFields?.[0]?.darkVariant).toBe(true);
	});

	it("keeps darkVariant on a block type's image sub-field", () => {
		const result = blockFieldDefinitionSchema.parse(repeater({ type: "image", darkVariant: true }));
		expect(result.validation?.subFields?.[0]?.darkVariant).toBe(true);
	});

	it("rejects a non-boolean darkVariant", () => {
		expect(createFieldBody.safeParse(repeater({ type: "image", darkVariant: "yes" })).success).toBe(
			false,
		);
	});

	it("rejects darkVariant on a sub-field that is not an image", () => {
		const result = updateFieldBody.safeParse({
			validation: repeater({ type: "string", darkVariant: true }).validation,
		});
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["validation", "subFields", 0, "darkVariant"]);
	});
});
