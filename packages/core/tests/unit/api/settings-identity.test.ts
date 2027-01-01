import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleSettingsGet, handleSettingsUpdate } from "../../../src/api/handlers/settings.js";
import type { Database } from "../../../src/database/types.js";
import { siteIdentityInputSchema } from "../../../src/identity/schemas.js";
import { getSiteSettingsWithDb, setSiteSettings } from "../../../src/settings/index.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("site identity settings API", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("preserves legacy social links when updating a synthesized identity", async () => {
		await setSiteSettings(
			{
				title: "Legacy Site",
				social: { github: "legacyuser", twitter: "@legacyuser" },
			},
			db,
		);

		const getResult = await handleSettingsGet(db, null);
		expect(getResult.success).toBe(true);
		if (!getResult.success) throw new Error(getResult.error.message);

		const identity = getResult.data.identity;
		expect(identity?.links).toHaveLength(2);
		if (!identity) throw new Error("Settings response did not include site identity");

		const updateResult = await handleSettingsUpdate(db, null, {
			identity: { name: "Updated Site" },
		});
		expect(updateResult.success).toBe(true);

		const savedSettings = await getSiteSettingsWithDb(db);
		expect(savedSettings.social).toMatchObject({
			github: "legacyuser",
			twitter: "@legacyuser",
		});
	});

	it("merges partial publisher identity updates without resetting omitted fields", async () => {
		await setSiteSettings(
			{
				identity: {
					type: "Person",
					name: "Ada Lovelace",
					jobTitle: "Writer",
					links: [
						{
							id: "github",
							platform: "github",
							value: "ada",
							sameAs: true,
							relMe: true,
						},
					],
				},
			},
			db,
		);

		const partialIdentity = siteIdentityInputSchema.parse({ name: "Ada Byron" });
		expect(partialIdentity).toEqual({ name: "Ada Byron" });
		const updateResult = await handleSettingsUpdate(db, null, { identity: partialIdentity });
		expect(updateResult.success).toBe(true);

		const savedSettings = await getSiteSettingsWithDb(db);
		expect(savedSettings.identity).toMatchObject({
			type: "Person",
			name: "Ada Byron",
			jobTitle: "Writer",
			links: [{ id: "github", platform: "github", value: "ada", relMe: true }],
		});
	});
});
