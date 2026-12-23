import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleSettingsGet, handleSettingsUpdate } from "../../../src/api/handlers/settings.js";
import { settingsUpdateBody } from "../../../src/api/schemas/settings.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { getSiteSettingsWithDb, setSiteSettings } from "../../../src/settings/index.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("handleSettingsUpdate timezone", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("saves a valid IANA timezone", async () => {
		const result = await handleSettingsUpdate(db, null, { timezone: "Europe/Lisbon" });

		expect(result.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).timezone).toBe("Europe/Lisbon");
	});

	it("rejects a timezone the runtime does not recognize", async () => {
		const result = await handleSettingsUpdate(db, null, { timezone: "Lisboa" });

		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.error.code).toBe("VALIDATION_ERROR");
		expect(result.error.message).toContain("Lisboa");
		expect((await getSiteSettingsWithDb(db, null)).timezone).toBeUndefined();
	});

	it("still saves other settings when an already stored timezone is sent back unchanged", async () => {
		await setSiteSettings({ timezone: "Lisboa" }, db);

		const result = await handleSettingsUpdate(db, null, { timezone: "Lisboa", title: "Renamed" });

		expect(result.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).title).toBe("Renamed");
	});
});

describe("handleSettingsUpdate seo.authorUrlPattern", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("saves a valid root-relative author URL pattern and allows clearing it", async () => {
		const saved = await handleSettingsUpdate(db, null, {
			seo: { authorUrlPattern: "/authors/{slug}/" },
		});
		expect(saved.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).seo?.authorUrlPattern).toBe("/authors/{slug}/");

		const clearedEmpty = await handleSettingsUpdate(db, null, {
			seo: { authorUrlPattern: "" },
		});
		expect(clearedEmpty.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).seo?.authorUrlPattern).toBe("");

		const clearedNull = await handleSettingsUpdate(db, null, {
			seo: { authorUrlPattern: null },
		});
		expect(clearedNull.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).seo?.authorUrlPattern).toBeUndefined();
	});

	it("omits malformed archive settings from admin responses without erasing them on save", async () => {
		const options = new OptionsRepository(db);
		const seo = { authorUrlPattern: { old: true }, robotsTxt: "Keep" };
		await options.set("site:seo", seo);
		const result = await handleSettingsGet(db, null);
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.seo).toEqual({ robotsTxt: "Keep" });
		const body = settingsUpdateBody.parse({
			...result.data,
			seo: { ...result.data.seo, googleVerification: "abc123" },
		});
		const saved = await handleSettingsUpdate(db, null, body);
		expect(saved).toMatchObject({ success: true, data: { seo: { googleVerification: "abc123" } } });
		if (!saved.success) return;
		expect(saved.data.seo).not.toHaveProperty("authorUrlPattern");
		expect(await options.get("site:seo")).toEqual({ ...seo, googleVerification: "abc123" });
		expect(settingsUpdateBody.safeParse({ seo }).success).toBe(false);
		// @ts-expect-error A non-string must not bypass validation in a direct handler call.
		const invalid = await handleSettingsUpdate(db, null, { seo: { authorUrlPattern: 42 } });
		expect(invalid).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
		expect(await options.get("site:seo")).toEqual({ ...seo, googleVerification: "abc123" });
	});

	it("rejects invalid author URL patterns", async () => {
		for (const bad of [
			"authors/{slug}",
			"//evil.example/{slug}",
			"/authors/static",
			"/authors/{unknown}",
			"/authors/{slug}?ref=1",
		]) {
			const result = await handleSettingsUpdate(db, null, {
				seo: { authorUrlPattern: bad },
			});
			expect(result.success).toBe(false);
			if (result.success) return;
			expect(result.error.code).toBe("VALIDATION_ERROR");
			expect(result.error.details).toMatchObject({ field: "seo.authorUrlPattern" });
		}
	});

	it("still saves other SEO settings when an already stored invalid authorUrlPattern is sent back unchanged", async () => {
		await setSiteSettings({ seo: { authorUrlPattern: "/legacy-static-path" } }, db);

		const result = await handleSettingsUpdate(db, null, {
			seo: {
				authorUrlPattern: "/legacy-static-path",
				googleVerification: "abc123",
			},
		});

		expect(result.success).toBe(true);
		expect((await getSiteSettingsWithDb(db, null)).seo).toMatchObject({
			authorUrlPattern: "/legacy-static-path",
			googleVerification: "abc123",
		});
	});
});
