import { Role } from "@emdash-cms/auth";
import { runCommand } from "citty";
import { consola } from "consola";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET, PUT } from "../../../src/astro/routes/api/schema/collections/[slug]/index.js";
import { schemaCommand } from "../../../src/cli/commands/schema.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

type RouteContext = Parameters<typeof PUT>[0];

const BASE_URL = "https://cms.example.test";

class ExitError extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

describe("emdash schema update", () => {
	let db: Kysely<Database>;
	let stdout: string;
	let errors: string[];
	let warnings: string[];

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "projects", label: "Projects" });
		for (const [slug, type] of [
			["title", "string"],
			["headline", "string"],
			["summary", "text"],
			["featured", "boolean"],
			["content", "portableText"],
		] as const) {
			await registry.createField("projects", { slug, label: slug, type });
		}

		stdout = "";
		errors = [];
		warnings = [];
		vi.stubEnv("EMDASH_TOKEN", "");
		vi.stubEnv("EMDASH_HEADERS", "");
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdout += String(chunk);
			return true;
		});
		vi.spyOn(consola, "error").mockImplementation((message: unknown) => {
			errors.push(String(message));
		});
		vi.spyOn(consola, "warn").mockImplementation((message: unknown) => {
			warnings.push(String(message));
		});
		vi.spyOn(consola, "success").mockImplementation(() => {});
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new ExitError(typeof code === "number" ? code : undefined);
		});
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			const slug = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
			const route = request.method === "PUT" ? PUT : GET;
			return route({
				params: { slug },
				url,
				request,
				locals: {
					emdash: { db, invalidateUrlPatternCache: vi.fn() },
					user: { id: "admin-1", role: Role.ADMIN },
				},
			} as unknown as RouteContext);
		});
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		await teardownTestDatabase(db);
	});

	async function cli(...args: string[]): Promise<number | undefined> {
		try {
			await runCommand(schemaCommand, {
				rawArgs: [...args, "--url", BASE_URL, "--token", "ec_pat_test", "--json"],
			});
			return undefined;
		} catch (error) {
			if (error instanceof ExitError) return error.code;
			throw error;
		}
	}

	it("sets a layout and the title field, and schema get reads both back", async () => {
		const editorLayout = { header: ["headline", "summary"], panel: ["featured"] };
		const resolvedEditorLayout = {
			title: "headline",
			body: "content",
			header: ["headline", "summary"],
			page: ["title", "content"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
		};

		const exitCode = await cli(
			"update",
			"projects",
			"--title-field",
			"headline",
			"--editor-layout",
			JSON.stringify(editorLayout),
		);
		expect(exitCode, errors.join("\n")).toBeUndefined();
		expect(JSON.parse(stdout)).toMatchObject({
			titleField: "headline",
			editorLayout,
			resolvedEditorLayout,
		});

		stdout = "";
		expect(await cli("get", "projects")).toBeUndefined();
		expect(JSON.parse(stdout)).toMatchObject({ editorLayout, resolvedEditorLayout });
	});

	it("warns about a header part that doesn't show, after an update and in schema get", async () => {
		const warning =
			"\"readingTime\" doesn't show in the editor's header. This collection has no body, because editorLayout.body is false.";
		const layout = JSON.stringify({ header: ["title", "readingTime"], body: false });

		expect(await cli("update", "projects", "--editor-layout", layout)).toBeUndefined();
		expect(warnings).toEqual([warning]);

		warnings = [];
		expect(await cli("get", "projects")).toBeUndefined();
		expect(warnings).toEqual([warning]);

		warnings = [];
		expect(await cli("update", "projects", "--editor-layout", '{"body":null}')).toBeUndefined();
		expect(warnings).toEqual([]);
	});

	it("clears the setting with null", async () => {
		await new SchemaRegistry(db).updateCollection("projects", {
			editorLayout: { panel: ["featured"] },
		});

		expect(await cli("update", "projects", "--editor-layout", "null")).toBeUndefined();
		expect(JSON.parse(stdout).editorLayout).toBeUndefined();
		expect((await new SchemaRegistry(db).getCollection("projects"))?.editorLayout).toBeUndefined();
	});

	it("prints the server's full message when the write fails", async () => {
		const exitCode = await cli(
			"update",
			"projects",
			"--editor-layout",
			JSON.stringify({ panel: ["content"] }),
		);
		expect(exitCode).toBe(1);
		expect(errors).toEqual([
			'editorLayout.panel cannot include "content": rich text, blocks and repeater fields need the page\'s width (got "portableText")',
		]);
	});

	it("prints control characters in the server's message as text", async () => {
		vi.stubGlobal("fetch", async () =>
			Response.json(
				{
					error: { code: "INVALID_EDITOR_LAYOUT", message: "bad\u001b]52;c;cHduZWQ=\u0007 layout" },
				},
				{ status: 400 },
			),
		);

		expect(await cli("update", "projects", "--editor-layout", "{}")).toBe(1);
		expect(errors).toEqual(["bad\\x1b]52;c;cHduZWQ=\\x07 layout"]);
	});

	it("fails when the site ignores editorLayout because it predates editor layouts", async () => {
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(
					JSON.stringify({
						success: true,
						data: { item: { slug: "projects", label: "Projects" } },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
		);

		const exitCode = await cli(
			"update",
			"projects",
			"--editor-layout",
			JSON.stringify({ panel: ["featured"] }),
		);
		expect(exitCode).toBe(1);
		expect(errors).toEqual(["This site's EmDash version does not support editor layouts."]);
	});

	it("refuses an --editor-layout that isn't a JSON object", async () => {
		expect(await cli("update", "projects", "--editor-layout", "[1]")).toBe(1);
		expect(errors).toEqual(["--editor-layout must be a JSON object or null"]);
	});
});
