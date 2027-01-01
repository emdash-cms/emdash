import type { APIContext } from "astro";
import { createDialect } from "emdash/db/sqlite";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { POST as loginPost } from "../src/routes/login.js";
import { POST as setupAdminPost } from "../src/routes/setup-admin.js";

const CHUNK = 64 * 1024;
/** Past this, the route is reading without a limit. */
const UNBOUNDED_AFTER = 64 * 1024 * 1024;

/** A JSON body that never ends and sends no `Content-Length`. */
function endlessRequest(path: string) {
	let pulled = 0;
	const chunk = new Uint8Array(CHUNK).fill(0x20);
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (pulled > UNBOUNDED_AFTER) {
				controller.error(new Error("read without a limit"));
				return;
			}
			pulled += CHUNK;
			controller.enqueue(chunk);
		},
	});
	const init: RequestInit & { duplex: "half" } = {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body,
		duplex: "half",
	};
	return { request: new Request(`http://localhost${path}`, init), pulled: () => pulled };
}

describe("AT Protocol routes read request bodies within a budget", () => {
	let db: Kysely<unknown>;

	beforeAll(async () => {
		db = new Kysely({ dialect: createDialect({ url: ":memory:" }) });
		await sql`CREATE TABLE options (name TEXT PRIMARY KEY, value TEXT NOT NULL)`.execute(db);
	});

	afterAll(async () => {
		await db.destroy();
	});

	for (const [name, handler] of [
		["login", loginPost],
		["setup-admin", setupAdminPost],
	] as const) {
		it(`${name} refuses an endless body with the oversized-body error`, async () => {
			const { request, pulled } = endlessRequest(`/_emdash/api/auth/atproto/${name}`);

			const response = await handler({
				request,
				locals: { emdash: { db, config: {} } },
			} as unknown as APIContext);

			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({ error: { code: "PAYLOAD_TOO_LARGE" } });
			expect(pulled()).toBeLessThan(UNBOUNDED_AFTER);
		});
	}
});
