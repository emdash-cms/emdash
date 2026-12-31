import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

vi.mock("../../../src/plugins/lifecycle.js", () => ({
	disableRuntimePlugin: vi.fn(async () => ({ success: true, data: { enabled: false } })),
}));

import {
	onRequest,
	siteWriteFenceScope,
	type SiteWriteRequestScope,
} from "../../../src/astro/middleware/media-usage-write-fence.js";
import { POST as disablePlugin } from "../../../src/astro/routes/api/admin/plugins/[id]/disable.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { TransferOperationRepository } from "../../../src/transfer/ops/operations.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const SITE_WRITE: SiteWriteRequestScope = {
	transfer: true,
	mediaUsage: false,
	readOnly: true,
	recordWrite: true,
};
const CONTENT_WRITE: SiteWriteRequestScope = { ...SITE_WRITE, mediaUsage: true };
const READ_ONLY_ONLY: SiteWriteRequestScope = {
	transfer: false,
	mediaUsage: false,
	readOnly: true,
	recordWrite: false,
};
const ENTRY_LOCK: SiteWriteRequestScope = {
	transfer: false,
	mediaUsage: true,
	readOnly: true,
	recordWrite: false,
};
const ROUTE_CHECKED: SiteWriteRequestScope = {
	transfer: false,
	mediaUsage: false,
	readOnly: false,
	recordWrite: true,
};
const PLUGIN: SiteWriteRequestScope = { ...SITE_WRITE, readOnly: false };
const CONTENT_PLUGIN: SiteWriteRequestScope = { ...CONTENT_WRITE, readOnly: false };

/** Every rule of the request scope, with the scope it yields. */
const SCOPE_RULES: Array<[string, string, SiteWriteRequestScope | null]> = [
	// Site writes
	["POST", "/_emdash/api/content/posts", CONTENT_WRITE],
	["PUT", "/_emdash/api/content/posts/01ABC", CONTENT_WRITE],
	["POST", "/_emdash/api/content/posts/01ABC/publish", CONTENT_WRITE],
	["POST", "/_emdash/api/schema/collections", CONTENT_WRITE],
	["POST", "/_emdash/api/media", SITE_WRITE],
	["POST", "/_emdash/api/comments/posts/01ABC", SITE_WRITE],
	["POST", "/_emdash/api/settings", SITE_WRITE],
	["PUT", "/_emdash/api/settings/backups", SITE_WRITE],
	["DELETE", "/_emdash/api/settings/backups/archives/backup-1.zip", SITE_WRITE],
	["PUT", "/_emdash/api/admin/plugins/forms/settings", SITE_WRITE],
	["PUT", "/_emdash/api/admin/hooks/exclusive/content:beforeSave", SITE_WRITE],
	["POST", "/_emdash/api/import/wordpress/analyze", CONTENT_WRITE],
	["POST", "/_emdash/api/setup/atproto-admin", SITE_WRITE],
	// Allowlist
	["POST", "/_emdash/api/content/posts/01ABC/preview-url", CONTENT_PLUGIN],
	["POST", "/_emdash/api/themes/preview", PLUGIN],
	["POST", "/_emdash/api/site/domain-proof", PLUGIN],
	["POST", "/_emdash/api/settings/backups/archives", PLUGIN],
	["PUT", "/_emdash/api/settings/backups/archives", SITE_WRITE],
	["POST", "/_emdash/api/visual-editing/action-token", null],
	// Plugin routes
	["POST", "/_emdash/api/plugins/forms/submit", PLUGIN],
	["DELETE", "/_emdash/api/plugins/forms/entries/1", PLUGIN],
	["POST", "/_emdash/api/content/posts/01ABC/plugin-extensions/seo/panel/main", CONTENT_PLUGIN],
	// Plugin lifecycle
	["POST", "/_emdash/api/admin/plugins/forms/enable", ROUTE_CHECKED],
	["POST", "/_emdash/api/admin/plugins/forms/disable", ROUTE_CHECKED],
	["POST", "/_emdash/api/admin/plugins/forms/uninstall", ROUTE_CHECKED],
	["POST", "/_emdash/api/admin/plugins/marketplace/forms/install", ROUTE_CHECKED],
	["POST", "/_emdash/api/admin/plugins/registry/install", ROUTE_CHECKED],
	// Editor coordination
	["POST", "/_emdash/api/content/posts/01ABC/lock", ENTRY_LOCK],
	["DELETE", "/_emdash/api/content/posts/01ABC/lock", ENTRY_LOCK],
	["POST", "/_emdash/api/content/posts/01ABC/room", READ_ONLY_ONLY],
	["POST", "/_emdash/api/content/posts/01ABC/threads", READ_ONLY_ONLY],
	["PATCH", "/_emdash/api/content/posts/01ABC/threads/01DEF/comments/01GHI", READ_ONLY_ONLY],
	// Exempt
	["POST", "/_emdash/api/admin/read-only", null],
	["PUT", "/_emdash/api/admin/read-only", null],
	["DELETE", "/_emdash/api/admin/read-only", null],
	["POST", "/_emdash/api/admin/transfer/imports/01ABC/execute", null],
	["POST", "/_emdash/api/mcp", null],
	["POST", "/_emdash/api/auth/dev-bypass", null],
	["POST", "/_emdash/api/setup/dev-bypass", null],
	["POST", "/_emdash/api/setup/dev-reset", null],
	["POST", "/_emdash/api/typegen", null],
	["POST", "/_emdash/api/settings/cache/invalidate", null],
	["POST", "/some/site/page", null],
	["GET", "/_emdash/api/content/posts", null],
];

/** Identity writes that stay available while frozen. */
const KEPT_IDENTITY_WRITES: Array<[string, string]> = [
	["POST", "/_emdash/api/auth/logout"],
	["POST", "/_emdash/api/auth/handover"],
	["POST", "/_emdash/api/auth/passkey/options"],
	["POST", "/_emdash/api/auth/passkey/verify"],
	["POST", "/_emdash/api/auth/magic-link/send"],
	["POST", "/_emdash/api/auth/magic-link/verify"],
	["POST", "/_emdash/api/auth/atproto/login"],
	["POST", "/_emdash/api/oauth/token"],
	["POST", "/_emdash/api/oauth/token/refresh"],
	["POST", "/_emdash/api/oauth/token/revoke"],
	["POST", "/_emdash/api/oauth/device/code"],
	["POST", "/_emdash/api/oauth/device/token"],
	["POST", "/_emdash/api/oauth/device/authorize"],
	["DELETE", "/_emdash/api/auth/passkey/cred-1"],
	["DELETE", "/_emdash/api/admin/api-tokens/01ABC"],
	["DELETE", "/_emdash/api/admin/oauth-clients/client-1"],
	["POST", "/_emdash/api/admin/users/01ABC/disable"],
];

/** Identity writes that read-only mode refuses. */
const REFUSED_IDENTITY_WRITES: Array<[string, string]> = [
	["POST", "/_emdash/api/auth/me"],
	["POST", "/_emdash/api/auth/invite"],
	["POST", "/_emdash/api/auth/invite/register-options"],
	["POST", "/_emdash/api/auth/invite/complete"],
	["POST", "/_emdash/api/auth/signup/request"],
	["POST", "/_emdash/api/auth/signup/register-options"],
	["POST", "/_emdash/api/auth/signup/complete"],
	["POST", "/_emdash/api/auth/passkey/register/options"],
	["POST", "/_emdash/api/auth/passkey/register/verify"],
	["PATCH", "/_emdash/api/auth/passkey/cred-1"],
	["POST", "/_emdash/api/auth/some-future-route"],
	["POST", "/_emdash/api/oauth/register"],
	["PUT", "/_emdash/api/admin/users/01ABC"],
	["POST", "/_emdash/api/admin/users/01ABC/enable"],
	["POST", "/_emdash/api/admin/users/01ABC/send-recovery"],
	["POST", "/_emdash/api/admin/api-tokens"],
	["POST", "/_emdash/api/admin/oauth-clients"],
	["PUT", "/_emdash/api/admin/oauth-clients/client-1"],
	["POST", "/_emdash/api/admin/allowed-domains"],
	["PATCH", "/_emdash/api/admin/allowed-domains/example.com"],
	["DELETE", "/_emdash/api/admin/allowed-domains/example.com"],
];

const FROZEN = {
	message: "Moving to a new account",
	enabledAt: "2026-12-17T10:00:00.000Z",
	enabledBy: "user_admin",
};

describe("siteWriteFenceScope: read-only mode", () => {
	it.each(SCOPE_RULES)("scopes %s %s", (method, pathname, scope) => {
		expect(siteWriteFenceScope(method, pathname)).toEqual(scope);
	});

	it.each(KEPT_IDENTITY_WRITES)("keeps %s %s exempt", (method, pathname) => {
		expect(siteWriteFenceScope(method, pathname)).toBeNull();
	});

	it.each(REFUSED_IDENTITY_WRITES)("fences %s %s for read-only mode alone", (method, pathname) => {
		expect(siteWriteFenceScope(method, pathname)).toEqual(READ_ONLY_ONLY);
	});

	it("matches the rules under an Astro base, in any case and with trailing slashes", () => {
		expect(siteWriteFenceScope("delete", "/_EMDASH/api/auth/passkey/cred-1/")).toBeNull();
		expect(siteWriteFenceScope("post", "/_emdash/API/auth/me//")).toEqual(READ_ONLY_ONLY);
		expect(siteWriteFenceScope("POST", "/_emdash/api/plugins")).toEqual(PLUGIN);
		expect(siteWriteFenceScope("POST", "/_emdash/api/pluginsx")).toEqual(SITE_WRITE);
	});
});

describeEachDialect("site write fence middleware: read-only mode", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function freeze(): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${JSON.stringify(FROZEN)})`.execute(
			ctx.db,
		);
	}

	async function unfreeze(): Promise<void> {
		await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
	}

	async function operationInState(kind: "import" | "export", state: string): Promise<string> {
		const { operation } = await new TransferOperationRepository(ctx.db).create({
			kind,
			createdBy: "admin-1",
		});
		await ctx.db
			.updateTable("_emdash_transfer_operations")
			.set({ state, mutation_started_at: kind === "import" ? "2026-01-01T00:00:00.000Z" : null })
			.where("id", "=", operation.id)
			.execute();
		return operation.id;
	}

	async function writeEpoch(id: string): Promise<number> {
		const row = await ctx.db
			.selectFrom("_emdash_transfer_operations")
			.select("write_epoch")
			.where("id", "=", id)
			.executeTakeFirstOrThrow();
		return Number(row.write_epoch);
	}

	function invoke(
		method: string,
		pathname: string,
		options: { user?: { id: string } | null } = {},
	): Promise<Response> {
		const url = new URL(pathname, "https://example.com");
		const next = vi.fn(async () => new Response(null, { status: 204 }));
		return onRequest(
			{
				request: new Request(url, { method }),
				url,
				locals: { emdash: { db: ctx.db }, user: options.user ?? null },
			} as never,
			next,
		) as Promise<Response>;
	}

	async function errorOf(response: Response): Promise<unknown> {
		return ((await response.json()) as { error: unknown }).error;
	}

	it("refuses a content write with the administrator's message for signed-in callers only", async () => {
		await freeze();

		const signedIn = await invoke("PUT", "/_emdash/api/content/posts/01ABC", {
			user: { id: "editor" },
		});
		expect(signedIn.status).toBe(503);
		expect(await errorOf(signedIn)).toEqual({
			code: "SITE_READ_ONLY",
			message: "This site is read-only",
			details: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
		});

		const anonymous = await invoke("POST", "/_emdash/api/comments/posts/01ABC");
		expect(anonymous.status).toBe(503);
		expect(await errorOf(anonymous)).toEqual({
			code: "SITE_READ_ONLY",
			message: "This site is read-only",
		});
	});

	it("allows the allowlist, plugin routes and kept identity writes while frozen", async () => {
		await freeze();
		const allowed: Array<[string, string]> = [
			["POST", "/_emdash/api/content/posts/01ABC/preview-url"],
			["POST", "/_emdash/api/themes/preview"],
			["POST", "/_emdash/api/visual-editing/action-token"],
			["POST", "/_emdash/api/site/domain-proof"],
			["POST", "/_emdash/api/settings/backups/archives"],
			["POST", "/_emdash/api/plugins/forms/definition"],
			["POST", "/_emdash/api/content/posts/01ABC/plugin-extensions/seo/panel/main"],
			["PUT", "/_emdash/api/admin/read-only"],
			["DELETE", "/_emdash/api/admin/read-only"],
			...KEPT_IDENTITY_WRITES,
		];
		for (const [method, pathname] of allowed) {
			expect((await invoke(method, pathname)).status, `${method} ${pathname}`).toBe(204);
		}
	});

	it("refuses the room join, editorial threads, the entry lock and identity changes while frozen", async () => {
		await freeze();
		const refused: Array<[string, string]> = [
			["POST", "/_emdash/api/content/posts/01ABC/room"],
			["POST", "/_emdash/api/content/posts/01ABC/threads"],
			["POST", "/_emdash/api/content/posts/01ABC/lock"],
			["DELETE", "/_emdash/api/content/posts/01ABC/lock"],
			["PUT", "/_emdash/api/settings/backups"],
			["DELETE", "/_emdash/api/settings/backups/archives/backup-1.zip"],
			["PUT", "/_emdash/api/admin/plugins/forms/settings"],
			...REFUSED_IDENTITY_WRITES,
		];
		for (const [method, pathname] of refused) {
			const response = await invoke(method, pathname);
			expect(response.status, `${method} ${pathname}`).toBe(503);
			expect(((await errorOf(response)) as { code: string }).code).toBe("SITE_READ_ONLY");
		}
	});

	it("lets the room join and identity changes through during an import", async () => {
		await operationInState("import", "running");
		expect((await invoke("POST", "/_emdash/api/content/posts/01ABC/room")).status).toBe(204);
		expect((await invoke("POST", "/_emdash/api/auth/me")).status).toBe(204);
		expect((await invoke("POST", "/_emdash/api/plugins/forms/submit")).status).toBe(503);
	});

	it("records nothing for a running export while frozen, and resumes recording after", async () => {
		const exportId = await operationInState("export", "running");
		await freeze();
		for (const [method, pathname] of [
			["POST", "/_emdash/api/plugins/forms/submit"],
			["POST", "/_emdash/api/themes/preview"],
			["POST", "/_emdash/api/auth/logout"],
		]) {
			expect((await invoke(method!, pathname!)).status).toBe(204);
		}
		expect(await writeEpoch(exportId)).toBe(0);

		await unfreeze();
		expect((await invoke("POST", "/_emdash/api/plugins/forms/submit")).status).toBe(204);
		expect(await writeEpoch(exportId)).toBe(1);
		expect((await invoke("POST", "/_emdash/api/auth/me")).status).toBe(204);
		expect((await invoke("POST", "/_emdash/api/content/posts/01ABC/room")).status).toBe(204);
		expect(await writeEpoch(exportId)).toBe(1);
	});

	describe("plugin disable route", () => {
		function disable(): Promise<Response> {
			return disablePlugin({
				params: { id: "forms" },
				locals: { emdash: { db: ctx.db }, user: { id: "admin", role: 50 } },
			} as never) as Promise<Response>;
		}

		it("disables a plugin while frozen", async () => {
			await freeze();
			expect((await disable()).status).toBe(200);
		});

		it("refuses to disable a plugin during an import", async () => {
			await operationInState("import", "running");
			const response = await disable();
			expect(response.status).toBe(503);
			expect(((await errorOf(response)) as { code: string }).code).toBe(
				"TRANSFER_IMPORT_IN_PROGRESS",
			);
		});
	});
});
