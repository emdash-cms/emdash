import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { BylineRepository } from "../../src/database/repositories/byline.js";
import { OptionsRepository } from "../../src/database/repositories/options.js";
import { UserRepository } from "../../src/database/repositories/user.js";
import type { Database } from "../../src/database/types.js";
import type { ProfileLink } from "../../src/identity/types.js";
import { setSiteSettings } from "../../src/settings/index.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let db: Kysely<Database>;

beforeAll(() => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
});

beforeEach(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
});

afterAll(async () => {
	await db.destroy();
});

const initialIdentity = {
	type: "Organization" as const,
	name: "Before",
	links: [{ id: "github", platform: "github", value: "alice", sameAs: true, relMe: false }],
};

async function setInitialIdentity() {
	await setSiteSettings({ identity: initialIdentity }, db);
	const options = new OptionsRepository(db);
	return {
		options,
		identity: await options.get("site:identity"),
		social: await options.get("site:social"),
	};
}

describe("site identity writes on D1", () => {
	it("keeps identity and social unchanged when the social upsert fails", async () => {
		const before = await setInitialIdentity();
		await sql`
			CREATE TRIGGER reject_social_update
			BEFORE UPDATE ON options
			WHEN OLD.name = 'site:social'
			BEGIN SELECT RAISE(ABORT, 'social update rejected'); END
		`.execute(db);

		await expect(
			setSiteSettings(
				{
					identity: {
						...initialIdentity,
						name: "After",
						links: [{ id: "github", platform: "github", value: "bob", sameAs: true, relMe: false }],
					},
				},
				db,
			),
		).rejects.toThrow("social update rejected");

		expect(await before.options.get("site:identity")).toEqual(before.identity);
		expect(await before.options.get("site:social")).toEqual(before.social);
	});

	it("keeps identity and social unchanged when a legacy social update fails", async () => {
		const before = await setInitialIdentity();
		await sql`
			CREATE TRIGGER reject_social_update
			BEFORE UPDATE ON options
			WHEN OLD.name = 'site:social'
			BEGIN SELECT RAISE(ABORT, 'social update rejected'); END
		`.execute(db);

		await expect(setSiteSettings({ social: { twitter: "@bob" } }, db)).rejects.toThrow(
			"social update rejected",
		);

		expect(await before.options.get("site:identity")).toEqual(before.identity);
		expect(await before.options.get("site:social")).toEqual(before.social);
	});

	it("keeps identity and social unchanged when clearing the last legacy link fails", async () => {
		const before = await setInitialIdentity();
		await sql`
			CREATE TRIGGER reject_social_delete
			BEFORE DELETE ON options
			WHEN OLD.name = 'site:social'
			BEGIN SELECT RAISE(ABORT, 'social delete rejected'); END
		`.execute(db);

		await expect(setSiteSettings({ social: { github: null } }, db)).rejects.toThrow(
			"social delete rejected",
		);

		expect(await before.options.get("site:identity")).toEqual(before.identity);
		expect(await before.options.get("site:social")).toEqual(before.social);
	});
});

describe("profile links on D1", () => {
	it("persists signed-in user and guest byline links", async () => {
		const links: ProfileLink[] = [
			{
				id: "github",
				platform: "github",
				label: "GitHub",
				value: "https://github.com/alice",
				sameAs: true,
				relMe: true,
			},
		];
		const users = new UserRepository(db);
		const user = await users.create({ email: "alice@example.test", profileLinks: links });
		expect((await users.findById(user.id))?.profileLinks).toEqual(links);

		const bylines = new BylineRepository(db);
		const guest = await bylines.create({
			slug: "alice-guest",
			displayName: "Alice Guest",
			isGuest: true,
			profileLinks: links,
		});
		expect((await bylines.findById(guest.id))?.profileLinks).toEqual(links);
	});
});
