import { DatabaseSync } from "node:sqlite";

import { getSiteSettings } from "emdash";
import { afterEach, describe, expect, it, vi } from "vitest";

const { fakeEnv } = vi.hoisted(() => ({ fakeEnv: {} as Record<string, unknown> }));

vi.mock("cloudflare:workers", () => ({ env: fakeEnv }));
vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("virtual:emdash/object-cache", () => ({}));

import { createPreviewMiddleware } from "../../src/db/do-preview.js";

function createSessionStub(title: string) {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(
		"CREATE TABLE options (name TEXT PRIMARY KEY, value TEXT NOT NULL, revision TEXT NOT NULL DEFAULT 'r1')",
	);
	sqlite
		.prepare("INSERT INTO options (name, value) VALUES (?, ?)")
		.run("site:title", JSON.stringify(title));
	return {
		async query(sql: string, params: unknown[] = []) {
			const rows = sqlite.prepare(sql).all(...(params as never[]));
			return { rows: rows as Record<string, unknown>[] };
		},
		async getSnapshotMeta() {
			return { generatedAt: "2026-01-01T00:00:00.000Z" };
		},
	};
}

function useSessions(stubs: Record<string, ReturnType<typeof createSessionStub>>) {
	fakeEnv.PREVIEW_DB = {
		idFromName: (name: string) => name,
		get: (id: string) => stubs[id],
	};
}

async function renderTitle(sessionToken: string) {
	const middleware = createPreviewMiddleware({ binding: "PREVIEW_DB", secret: "secret" });
	const context = {
		url: new URL("https://preview.test/"),
		cookies: {
			get: (name: string) =>
				name === "__Host-emdash_preview" ? { value: sessionToken } : undefined,
			set: () => undefined,
			delete: () => undefined,
		},
	};
	const response = (await middleware(
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context for the middleware
		context as never,
		async () => new Response((await getSiteSettings()).title ?? ""),
	)) as Response;
	return response.text();
}

describe("preview middleware site settings", () => {
	afterEach(() => {
		delete fakeEnv.PREVIEW_DB;
	});

	it("renders each preview session with its own site settings", async () => {
		useSessions({
			"session-a": createSessionStub("Preview A"),
			"session-b": createSessionStub("Preview B"),
		});

		expect(await renderTitle("session-a")).toBe("Preview A");
		expect(await renderTitle("session-b")).toBe("Preview B");
	});
});
