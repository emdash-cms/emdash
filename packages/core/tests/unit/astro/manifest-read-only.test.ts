import type { APIContext } from "astro";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { enableReadOnly } from "../../../src/api/handlers/read-only.js";
import { GET as getManifest } from "../../../src/astro/routes/api/manifest.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

interface ManifestEnvelope {
	data: {
		timezone?: string;
		readOnly?: { message: string | null; enabledAt: string | null } | null;
	};
}

/** Counts the queries that read or write the `options` table. */
function countOptionsQueries(db: Kysely<Database>) {
	let count = 0;
	const counted = db.withPlugin({
		transformQuery(args) {
			if (JSON.stringify(args.node).includes('"name":"options"')) count += 1;
			return args.node;
		},
		async transformResult(args) {
			return args.result;
		},
	});
	return { db: counted, count: () => count };
}

async function manifest(db: Kysely<Database>): Promise<ManifestEnvelope["data"]> {
	const context = {
		locals: {
			emdash: {
				db,
				config: { admin: { siteName: "Configured name" } },
				getManifest: async () => ({
					version: "test",
					hash: "test",
					collections: {},
					plugins: {},
					taxonomies: [],
				}),
			},
		},
	} as unknown as APIContext;
	const response = await getManifest(context);
	expect(response.status).toBe(200);
	return ((await response.json()) as ManifestEnvelope).data;
}

describeEachDialect("manifest read-only mode", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await new OptionsRepository(ctx.db).set("site:timezone", "Asia/Tokyo");
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("is null while the mode is off", async () => {
		const data = await manifest(ctx.db);
		expect(data.readOnly).toBeNull();
		expect(data.timezone).toBe("Asia/Tokyo");
	});

	it("carries the message and start time, not who turned it on, in the one options query", async () => {
		const on = await enableReadOnly(ctx.db, { id: "admin-1" }, "Moving hosts");
		if (!on.success) throw new Error(on.error.message);
		const counted = countOptionsQueries(ctx.db);
		const data = await manifest(counted.db);

		expect(counted.count()).toBe(1);
		expect(data.readOnly).toEqual({ message: "Moving hosts", enabledAt: on.data.enabledAt });
		expect(JSON.stringify(data)).not.toContain("admin-1");
		expect(data.timezone).toBe("Asia/Tokyo");
	});

	it("reports a malformed row as on", async () => {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{not json')`.execute(
			ctx.db,
		);
		const data = await manifest(ctx.db);
		expect(data.readOnly).toEqual({ message: null, enabledAt: null });
		expect(data.timezone).toBe("Asia/Tokyo");
	});
});
