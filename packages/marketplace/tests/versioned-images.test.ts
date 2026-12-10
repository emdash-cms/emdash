import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import app from "../src/app.js";

const schema = readFileSync(new URL("../src/db/schema.sql", import.meta.url), "utf8");

function d1(db: DatabaseSync): D1Database {
	const prepare = (query: string) => {
		let params: unknown[] = [];
		const statement = {
			bind(...values: unknown[]) {
				params = values;
				return statement;
			},
			async first() {
				return db.prepare(query).get(...(params as never[])) ?? null;
			},
			async all() {
				return { results: db.prepare(query).all(...(params as never[])) };
			},
		};
		return statement;
	};
	return { prepare } as unknown as D1Database;
}

function r2(objects: Map<string, Uint8Array>): R2Bucket {
	return {
		async get(key: string) {
			const bytes = objects.get(key);
			if (!bytes) return null;
			return { body: new Blob([bytes]).stream(), httpMetadata: { contentType: "image/png" } };
		},
	} as unknown as R2Bucket;
}

describe("versioned plugin images", () => {
	let env: Env;

	beforeEach(() => {
		const db = new DatabaseSync(":memory:");
		db.exec(schema);
		db.exec(`INSERT INTO authors (id, name) VALUES ('a1', 'Author')`);
		db.exec(
			`INSERT INTO plugins (id, name, author_id, capabilities) VALUES ('demo', 'Demo', 'a1', '[]')`,
		);
		const insertVersion = db.prepare(
			`INSERT INTO plugin_versions (id, plugin_id, version, bundle_key, bundle_size, checksum, has_icon, screenshot_count, capabilities, status)
			 VALUES (?, 'demo', ?, 'k', 1, 'c', 1, 1, '[]', ?)`,
		);
		insertVersion.run("v1", "1.0.0", "published");
		insertVersion.run("v2", "2.0.0", "pending");
		insertVersion.run("v3", "3.0.0", "rejected");

		const objects = new Map<string, Uint8Array>();
		for (const version of ["1.0.0", "2.0.0", "3.0.0"]) {
			objects.set(`plugin-bundles/demo/${version}/icon.png`, new Uint8Array([1]));
			objects.set(`plugin-bundles/demo/${version}/screenshots/one.png`, new Uint8Array([1]));
		}

		env = { DB: d1(db), R2: r2(objects), IMAGES: {} } as unknown as Env;
	});

	it("serves the icon and screenshots of a published version", async () => {
		const icon = await app.request("/api/v1/plugins/demo/versions/1.0.0/icon", {}, env);
		expect(icon.status).toBe(200);
		expect(icon.headers.get("Content-Type")).toBe("image/png");

		const shot = await app.request(
			"/api/v1/plugins/demo/versions/1.0.0/screenshots/one.png",
			{},
			env,
		);
		expect(shot.status).toBe(200);
	});

	it.each(["2.0.0", "3.0.0"])("returns 404 for the icon of version %s", async (version) => {
		const res = await app.request(`/api/v1/plugins/demo/versions/${version}/icon`, {}, env);
		expect(res.status).toBe(404);
	});

	it.each(["2.0.0", "3.0.0", "9.9.9"])(
		"returns 404 for screenshots of version %s",
		async (version) => {
			const res = await app.request(
				`/api/v1/plugins/demo/versions/${version}/screenshots/one.png`,
				{},
				env,
			);
			expect(res.status).toBe(404);
		},
	);
});
