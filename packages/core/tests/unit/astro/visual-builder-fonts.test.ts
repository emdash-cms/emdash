/**
 * The visual builder font list: starts as the site's loaded fonts plus the
 * generic families, an Admin can replace it, and a font name that is not an
 * identifier is refused.
 */

import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadedFontIds } from "../../../src/astro/integration/loaded-fonts.js";
import { GET, PUT } from "../../../src/astro/routes/api/visual-builder/fonts.js";
import type { Database } from "../../../src/database/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

vi.mock("virtual:emdash/config", () => ({ default: { loadedFonts: ["inter", "lora"] } }));

const ADMIN = { id: "u-admin", role: Role.ADMIN };
const EDITOR = { id: "u-editor", role: Role.EDITOR };

interface FontsBody {
	data?: { fonts: string[]; defaults: string[]; custom: boolean };
	error?: { code?: string };
}

async function bodyOf(response: Response): Promise<FontsBody> {
	const body: FontsBody = await response.json();
	return body;
}

describe("loadedFontIds", () => {
	it("takes the id from each --font-<id> variable and leaves out the admin font and odd names", () => {
		expect(
			loadedFontIds([
				{ cssVariable: "--font-inter" },
				{ cssVariable: "--font-emdash" },
				{ cssVariable: "--font-Not Valid" },
				{ cssVariable: "--other" },
				{ cssVariable: "--font-inter" },
				{ name: "no variable" },
			]),
		).toEqual(["inter"]);
		expect(loadedFontIds(undefined)).toEqual([]);
	});
});

describe("visual builder font list route", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	function get(user: typeof ADMIN | null) {
		return GET({
			locals: { emdash: { db }, user },
		} as unknown as Parameters<typeof GET>[0]);
	}

	function put(user: typeof ADMIN | null, body: unknown) {
		return PUT({
			request: new Request("http://localhost/_emdash/api/visual-builder/fonts", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: { emdash: { db }, user },
		} as unknown as Parameters<typeof PUT>[0]);
	}

	it("starts as the loaded fonts plus sans-serif and serif", async () => {
		const body = await bodyOf(await get(EDITOR));
		expect(body.data).toEqual({
			fonts: ["inter", "lora", "sans-serif", "serif"],
			defaults: ["inter", "lora", "sans-serif", "serif"],
			custom: false,
		});
	});

	it("lets an Admin replace the list and put the defaults back with an empty one", async () => {
		const saved = await put(ADMIN, { fonts: ["lora", "mono", "lora"] });
		expect(saved.status).toBe(200);
		expect((await bodyOf(await get(EDITOR))).data).toMatchObject({
			fonts: ["lora", "mono"],
			custom: true,
		});

		await put(ADMIN, { fonts: [] });
		expect((await bodyOf(await get(EDITOR))).data).toMatchObject({
			fonts: ["inter", "lora", "sans-serif", "serif"],
			custom: false,
		});
	});

	it("refuses a typed font name and keeps the saved list", async () => {
		await put(ADMIN, { fonts: ["lora"] });

		for (const typed of ["Comic Sans MS", "Helvetica, Arial", "x; color:red", "Inter"]) {
			const response = await put(ADMIN, { fonts: ["lora", typed] });
			expect(response.status).toBe(400);
		}
		expect((await bodyOf(await get(ADMIN))).data?.fonts).toEqual(["lora"]);
	});

	it("lets only an Admin change the list", async () => {
		expect((await put(EDITOR, { fonts: ["lora"] })).status).toBe(403);
		expect((await put(null, { fonts: ["lora"] })).status).toBe(401);
		expect((await get(null)).status).toBe(401);
		expect((await bodyOf(await get(EDITOR))).data?.custom).toBe(false);
	});
});
