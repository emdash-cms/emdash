// runSetup runs the setup wizard's two steps on a database connection alone.

import { randomUUID } from "node:crypto";

import { Role } from "@emdash-cms/auth";
import type { APIContext, AstroCookies } from "astro";
import { Kysely, SqliteDialect, sql, type KyselyPlugin } from "kysely";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { NodeSqliteCompatDatabase as SqliteDatabase } from "#node-sqlite";

const templateSeed = vi.hoisted(() => ({
	version: "1" as const,
	settings: { title: "Template title", tagline: "Template tagline" },
	collections: [
		{
			slug: "posts",
			label: "Posts",
			fields: [
				{ slug: "title", label: "Title", type: "string" as const },
				{ slug: "cover", label: "Cover", type: "image" as const },
			],
		},
	],
	taxonomies: [
		{
			name: "topic",
			label: "Topics",
			hierarchical: false,
			collections: ["posts"],
			terms: [{ slug: "news", label: "News" }],
		},
	],
	menus: [
		{
			name: "primary",
			label: "Primary",
			items: [{ type: "custom" as const, label: "Home", url: "/" }],
		},
	],
	content: {
		posts: [
			{ id: "hello", slug: "hello", status: "published" as const, data: { title: "Hello" } },
			{ id: "second", slug: "second", data: { title: "Second" } },
		],
	},
}));

// The site route writes the submitted title into the seed it loads, so every load gets its own copy.
vi.mock("virtual:emdash/seed", () => ({
	get seed() {
		return structuredClone(templateSeed);
	},
	userSeed: null,
	mediaBasePath: undefined,
	mediaFiles: {},
}));

vi.mock("@emdash-cms/auth/passkey", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@emdash-cms/auth/passkey")>();
	return {
		...actual,
		verifyRegistrationResponse: vi.fn(async () => ({
			credentialId: "wizard-credential",
			publicKey: new Uint8Array([1, 2, 3, 4]),
			algorithm: -7,
			counter: 0,
			deviceType: "singleDevice" as const,
			backedUp: false,
			transports: [],
		})),
	};
});

import { applySiteSetup, runSetup, type SetupInput } from "../../../src/api/setup.js";
import { POST as postAdminVerify } from "../../../src/astro/routes/api/setup/admin-verify.js";
import { POST as postAdmin } from "../../../src/astro/routes/api/setup/admin.js";
import { POST as postSite } from "../../../src/astro/routes/api/setup/index.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { getI18nConfig, setI18nConfig } from "../../../src/i18n/config.js";
import { applySeed } from "../../../src/seed/apply.js";
import { claimExplicitSeedOwnership } from "../../../src/seed/ownership.js";
import type { SeedFile } from "../../../src/seed/types.js";
import type { Storage } from "../../../src/storage/types.js";
import { failFirstInsertInto } from "../../utils/query-plugins.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const SITE_URL = "https://bakery.example.com";
const ADMIN = { email: "owner@bakery.example.com", name: "Owner" };
const EXTERNAL_AUTH = { type: "cloudflare-access", entrypoint: "@emdash-cms/cloudflare/auth" };

function setupInput(overrides: Partial<SetupInput["site"]> = {}): SetupInput {
	return {
		site: {
			seed: structuredClone(templateSeed) as SeedFile,
			siteUrl: SITE_URL,
			title: "Corner Bakery",
			tagline: "Bread since 1970",
			includeContent: true,
			externalAuth: false,
			...overrides,
		},
		admin: ADMIN,
	};
}

const COVER_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A site whose first post has a cover. Only `cover.png` is supplied; another file is read from this directory. */
function siteWithCover(file: string, upload: Storage["upload"]): Partial<SetupInput["site"]> {
	const seed = structuredClone(templateSeed) as SeedFile;
	seed.content!.posts![0]!.data.cover = { $media: { file, alt: "Cover" } };
	return {
		seed,
		mediaFiles: { "cover.png": COVER_PNG },
		mediaBasePath: import.meta.dirname,
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub
		storage: { upload } as Storage,
	};
}

const UPLOAD_REFUSED = new Error("upload refused");

const refuseUpload: Storage["upload"] = async () => {
	throw UPLOAD_REFUSED;
};

function cookieJar(): AstroCookies {
	const jar = new Map<string, string>();
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub
	return {
		get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
		set: (name: string, value: string) => void jar.set(name, value),
		delete: (name: string) => void jar.delete(name),
		has: (name: string) => jar.has(name),
	} as unknown as AstroCookies;
}

function post(
	route: typeof postSite,
	path: string,
	db: Kysely<Database>,
	body: unknown,
	options: { config?: object; cookies?: AstroCookies } = {},
): Promise<Response> {
	const request = new Request(`${SITE_URL}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return Promise.resolve(
		route({
			params: {},
			url: new URL(request.url),
			request,
			cookies: options.cookies ?? cookieJar(),
			session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
			locals: {
				emdash: { db, config: { siteUrl: SITE_URL, ...options.config }, storage: undefined },
			},
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub
		} as unknown as APIContext),
	);
}

const CREDENTIAL = {
	credential: {
		id: "wizard-credential",
		rawId: "wizard-credential",
		type: "public-key" as const,
		response: { clientDataJSON: "AA", attestationObject: "AA" },
	},
};

async function errorCode(response: Response): Promise<string | undefined> {
	const body = (await response.json()) as { error?: { code?: string } };
	return body.error?.code;
}

/** Fails every query that carries `text`, such as an option's name. */
function failQueriesNaming(text: string): KyselyPlugin {
	return {
		transformQuery: (args) => {
			if (JSON.stringify(args.node).includes(text)) throw new Error(`Query naming ${text} failed`);
			return args.node;
		},
		transformResult: async (args) => args.result,
	};
}

// ULIDs, option revisions (UUIDs) and the collection-ID hash in a capture trigger's name.
const GENERATED_ID =
	/\b[0-9A-HJKMNP-TV-Z]{26}\b|\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|(?<=emdash_mu_)[0-9a-f]{32}/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g;

interface Skip {
	tables: string[];
	columns?: Record<string, string[]>;
}

/** Every row of every table, with generated IDs and timestamps blanked out. */
async function snapshot(db: Kysely<Database>, skip: Skip): Promise<Record<string, string[]>> {
	const tables = await sql<{ name: string }>`
		SELECT name FROM sqlite_master
		WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
		ORDER BY name
	`.execute(db);
	const schema = await sql<{ type: string; name: string; sql: string | null }>`
		SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'
	`.execute(db);
	const result: Record<string, string[]> = {
		"(schema)": schema.rows
			.filter((object) => !skip.tables.includes(object.name))
			.map((object) => JSON.stringify(object).replace(GENERATED_ID, "<id>"))
			.toSorted(),
	};
	for (const { name } of tables.rows) {
		if (skip.tables.includes(name)) continue;
		const { rows } = await sql<Record<string, unknown>>`SELECT * FROM ${sql.ref(name)}`.execute(db);
		result[name] = rows
			.map((row) => {
				for (const column of skip.columns?.[name] ?? []) delete row[column];
				return JSON.stringify(row).replace(GENERATED_ID, "<id>").replace(TIMESTAMP, "<time>");
			})
			.toSorted();
	}
	return result;
}

describe("runSetup and the setup wizard", () => {
	const open: Array<() => Promise<void>> = [];

	afterEach(async () => {
		setI18nConfig(null);
		for (const close of open.splice(0)) await close();
	});

	/** A site after its first request, which migrates, activates media usage capture and auto-seeds. */
	async function firstRequest(sqlite = new SqliteDatabase(":memory:")): Promise<Kysely<Database>> {
		const runtime = await EmDashRuntime.create({
			config: {
				database: { entrypoint: `run-setup-${randomUUID()}`, config: {}, type: "sqlite" },
			},
			plugins: [],
			createDialect: () => new SqliteDialect({ database: sqlite }),
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
		open.unshift(async () => {
			await runtime.stopCron();
			await runtime.db.destroy();
		});
		return runtime.db;
	}

	async function migrated(): Promise<Kysely<Database>> {
		const db = new Kysely<Database>({
			dialect: new SqliteDialect({ database: new SqliteDatabase(":memory:") }),
		});
		open.push(() => db.destroy());
		await runMigrations(db);
		return db;
	}

	async function siteStepThroughWizard(db: Kysely<Database>, site: SetupInput["site"]) {
		const body = { title: site.title, tagline: site.tagline, includeContent: site.includeContent };
		const config = site.externalAuth ? { auth: EXTERNAL_AUTH } : {};
		for (let request = 0; request < 20; request++) {
			const response = await post(postSite, "/_emdash/api/setup", db, body, { config });
			expect(response.status).toBe(200);
			const { data } = (await response.json()) as { data: { seedComplete: boolean } };
			if (data.seedComplete) return;
		}
		throw new Error("The wizard's site step never finished the seed");
	}

	async function adminStepThroughWizard(db: Kysely<Database>): Promise<Response> {
		const cookies = cookieJar();
		const started = await post(postAdmin, "/_emdash/api/setup/admin", db, ADMIN, { cookies });
		expect(started.status).toBe(200);
		return post(postAdminVerify, "/_emdash/api/setup/admin/verify", db, CREDENTIAL, { cookies });
	}

	const passkeySignIn: Skip = {
		// The passkey the wizard's Admin registers, and its ceremony.
		tables: ["credentials", "auth_challenges"],
		// The wizard signs its new Admin in.
		columns: { users: ["last_login_at"] },
	};

	it.each([
		{ site: "a title and a tagline", overrides: {} },
		{ site: "a title only", overrides: { tagline: undefined } },
	])("leaves the database the wizard's two steps leave, given $site", async ({ overrides }) => {
		const input = setupInput(overrides);
		const wizard = await firstRequest();
		await siteStepThroughWizard(wizard, input.site);
		expect((await adminStepThroughWizard(wizard)).status).toBe(200);

		const direct = await migrated();
		expect(await runSetup(direct, input)).toMatchObject({ status: "complete", adminCreated: true });

		expect(await snapshot(direct, passkeySignIn)).toEqual(await snapshot(wizard, passkeySignIn));
	});

	it("leaves the database the wizard leaves in a project whose default locale isn't English", async () => {
		const i18n = { defaultLocale: "de", locales: ["de", "en"] };
		const input = setupInput();
		// A site's middleware and `emdash migrate` both run with the project's locales.
		setI18nConfig(i18n);
		const wizard = await firstRequest();
		await siteStepThroughWizard(wizard, input.site);
		expect((await adminStepThroughWizard(wizard)).status).toBe(200);
		const direct = await migrated();
		setI18nConfig(null);

		await runSetup(direct, { ...input, site: { ...input.site, i18n } });

		expect(await snapshot(direct, passkeySignIn)).toEqual(await snapshot(wizard, passkeySignIn));
		const posts = await sql<{ locale: string }>`SELECT locale FROM ec_posts`.execute(direct);
		expect(posts.rows).toEqual([{ locale: "de" }, { locale: "de" }]);
	});

	it.each([
		{ site: "a title and a tagline", overrides: {} },
		{ site: "a title only", overrides: { tagline: undefined } },
	])(
		"leaves the database the wizard's site step leaves with external auth, plus the Admin, given $site",
		async ({ overrides }) => {
			const input = setupInput({ externalAuth: true, ...overrides });
			const wizard = await firstRequest();
			await siteStepThroughWizard(wizard, input.site);

			const direct = await migrated();
			expect(await runSetup(direct, input)).toMatchObject({
				status: "complete",
				adminCreated: true,
			});

			const skip = { tables: ["users"] };
			expect(await snapshot(direct, skip)).toEqual(await snapshot(wizard, skip));
			expect(await wizard.selectFrom("users").select("email").execute()).toEqual([]);
			expect(await direct.selectFrom("users").select(["email", "role"]).execute()).toEqual([
				{ email: ADMIN.email, role: Role.ADMIN },
			]);
		},
	);

	it("keeps setup incomplete when the wizard's passkey can't be stored", async () => {
		const wizard = await firstRequest();
		await siteStepThroughWizard(wizard, setupInput().site);
		vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await adminStepThroughWizard(
			wizard.withPlugin(failFirstInsertInto("credentials")),
		);

		expect(response.status).toBe(500);
		expect(await new OptionsRepository(wizard).get("emdash:setup_complete")).toBeNull();
	});

	it("leaves the runtime's first-request seed nothing to do", async () => {
		const sqlite = new SqliteDatabase(":memory:");
		const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) });
		open.push(() => db.destroy());
		await runMigrations(db);
		await runSetup(db, setupInput({ seed: { version: "1", collections: [] } }));

		const site = await firstRequest(sqlite);

		expect(await site.selectFrom("_emdash_collections").select("slug").execute()).toEqual([]);
		expect(await new OptionsRepository(site).get("emdash:seed_complete")).toBeNull();
		expect(
			await site
				.selectFrom("_emdash_media_usage_activation")
				.select("state")
				.where("task_key", "=", "incremental_capture")
				.executeTakeFirstOrThrow(),
		).toEqual({ state: "active" });
	});

	it("leaves nothing for the wizard's routes to do", async () => {
		const db = await migrated();
		await runSetup(db, setupInput());

		const site = await post(postSite, "/_emdash/api/setup", db, {
			title: "Taken over",
			includeContent: false,
		});
		const admin = await post(postAdmin, "/_emdash/api/setup/admin", db, {
			email: "intruder@example.com",
		});
		const verify = await post(postAdminVerify, "/_emdash/api/setup/admin/verify", db, CREDENTIAL);

		expect([site.status, await errorCode(site)]).toEqual([409, "ALREADY_CONFIGURED"]);
		expect([admin.status, await errorCode(admin)]).toEqual([400, "SETUP_COMPLETE"]);
		expect([verify.status, await errorCode(verify)]).toEqual([400, "SETUP_COMPLETE"]);
		expect(await db.selectFrom("users").select(["email", "role"]).execute()).toEqual([
			{ email: ADMIN.email, role: Role.ADMIN },
		]);
		expect(await new OptionsRepository(db).get("site:title")).toBe("Corner Bakery");
	});
});

describeEachDialect("runSetup run again", (dialect) => {
	let ctx: DialectTestContext;
	let options: OptionsRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		options = new OptionsRepository(ctx.db);
	});

	afterEach(async () => {
		setI18nConfig(null);
		await teardownForDialect(ctx);
	});

	const users = () =>
		ctx.db.selectFrom("users").select(["id", "email", "role"]).orderBy("email").execute();

	it("leaves a site whose setup is complete as it is", async () => {
		const first = await runSetup(ctx.db, setupInput());
		if (first.status !== "complete") throw new Error(`Expected complete, got ${first.status}`);

		const second = await runSetup(ctx.db, {
			site: { ...setupInput().site, title: "Another title", siteUrl: "https://other.example.com" },
			admin: { email: "someone-else@example.com" },
		});

		expect(second).toEqual({ status: "already_complete" });
		expect(await options.get("site:title")).toBe("Corner Bakery");
		expect(await options.get("emdash:site_url")).toBe(SITE_URL);
		expect(await users()).toEqual([{ id: first.admin.id, email: ADMIN.email, role: Role.ADMIN }]);
	});

	it("completes setup after a run that stopped once the Admin existed", async () => {
		const first = await runSetup(ctx.db, setupInput());
		if (first.status !== "complete") throw new Error(`Expected complete, got ${first.status}`);
		await options.delete("emdash:setup_complete");
		await options.set("emdash:setup_state", { step: "site_complete", title: "Corner Bakery" });

		const second = await runSetup(ctx.db, setupInput());

		expect(second).toMatchObject({
			status: "complete",
			adminCreated: false,
			admin: { id: first.admin.id, email: ADMIN.email },
		});
		expect(await options.get("emdash:setup_complete")).toBe(true);
		expect(await options.get("emdash:setup_state")).toBeNull();
		expect(await users()).toHaveLength(1);
	});

	it.each(
		[
			{ holders: "another Admin", existing: [{ email: "first@example.com", role: Role.ADMIN }] },
			{
				holders: "the requested email below Admin",
				existing: [{ email: ADMIN.email, role: Role.EDITOR }],
			},
			{
				holders: "the requested Admin and a second user",
				existing: [
					{ email: ADMIN.email, role: Role.ADMIN },
					{ email: "second@example.com", role: Role.EDITOR },
				],
			},
		].flatMap((row) => [
			{ ...row, auth: "passkey", externalAuth: false },
			{ ...row, auth: "external", externalAuth: true },
		]),
	)(
		"writes nothing when the users are $holders ($auth auth)",
		async ({ existing, externalAuth }) => {
			const now = new Date().toISOString();
			const rows = existing.map((user, index) => ({ id: `existing-${index}`, ...user }));
			await ctx.db
				.insertInto("users")
				.values(
					rows.map((row) => ({ ...row, email_verified: 1, created_at: now, updated_at: now })),
				)
				.execute();

			const result = await runSetup(ctx.db, setupInput({ externalAuth }));

			expect(result).toEqual({ status: "admin_exists" });
			expect(await options.get("emdash:setup_complete")).toBeNull();
			expect(await options.get("emdash:site_url")).toBeNull();
			expect(await ctx.db.selectFrom("_emdash_collections").select("slug").execute()).toEqual([]);
			expect(await users()).toEqual(rows.toSorted((a, b) => a.email.localeCompare(b.email)));
		},
	);

	it("sets up a database that was seeded before, leaving media usage capture as it was", async () => {
		const seed = structuredClone(templateSeed) as SeedFile;
		seed.collections?.push({ slug: "pages", label: "Pages", fields: [] });
		await applySeed(ctx.db, seed, { onConflict: "skip" });
		await claimExplicitSeedOwnership(ctx.db, seed);

		const result = await runSetup(ctx.db, setupInput({ seed }));

		expect(result).toMatchObject({ status: "complete", adminCreated: true });
		expect(
			await ctx.db
				.selectFrom("_emdash_media_usage_activation")
				.select("state")
				.where("task_key", "=", "incremental_capture")
				.executeTakeFirstOrThrow(),
		).toEqual({ state: "expanded" });
	});

	it("stores the seed's tagline after a run with external auth that stopped before it did", async () => {
		const input = setupInput({ externalAuth: true, tagline: undefined });
		await expect(
			runSetup(ctx.db.withPlugin(failQueriesNaming("site:tagline")), input),
		).rejects.toThrow("failed");
		expect(await options.get("emdash:setup_complete")).toBeNull();

		expect(await runSetup(ctx.db, input)).toMatchObject({ status: "complete" });

		expect(await options.get("site:tagline")).toBe("Template tagline");
		expect(await options.get("emdash:seed_complete")).toBe(true);
	});

	it("creates the Admin on a site whose setup is complete without any user", async () => {
		await options.set("emdash:setup_complete", true);

		const result = await runSetup(ctx.db, setupInput());

		expect(result).toMatchObject({ status: "complete", adminCreated: true });
		expect(await users()).toMatchObject([{ email: ADMIN.email, role: Role.ADMIN }]);
		expect(await options.get("site:title")).toBeNull();
	});

	it.each([
		{ failing: "the seed", plugin: failFirstInsertInto("_emdash_collections") },
		{ failing: "storing the site URL", plugin: failQueriesNaming("emdash:site_url") },
	])("throws and creates no Admin when $failing fails", async ({ plugin }) => {
		await expect(runSetup(ctx.db.withPlugin(plugin), setupInput())).rejects.toThrow("failed");

		expect(await users()).toEqual([]);
		expect(await options.get("emdash:setup_complete")).toBeNull();
	});

	it("throws the seed's error for content a collection doesn't accept, and creates no Admin", async () => {
		const seed = structuredClone(templateSeed) as SeedFile;
		seed.content!.posts![0]!.data.title = 123;

		await expect(runSetup(ctx.db, setupInput({ seed }))).rejects.toThrow(
			"content.posts[0].data.title",
		);

		expect(await users()).toEqual([]);
		expect(await options.get("emdash:setup_complete")).toBeNull();
		expect(await ctx.db.selectFrom("_emdash_collections").select("slug").execute()).toEqual([]);
	});

	it("sets up with a seed whose content is invalid when the content is left out", async () => {
		const seed = structuredClone(templateSeed) as SeedFile;
		seed.content!.posts![0]!.data.title = 123;

		const result = await runSetup(ctx.db, setupInput({ seed, includeContent: false }));

		expect(result).toMatchObject({ status: "complete", adminCreated: true });
		expect(await ctx.db.selectFrom("_emdash_collections").select("slug").execute()).toEqual([
			{ slug: "posts" },
		]);
	});

	it("stops before the content when a seed file can't be stored, and stores both when run again", async () => {
		const printed: unknown[] = [];
		const print = vi.spyOn(console, "error").mockImplementation((...args) => {
			printed.push(...args);
		});
		onTestFinished(() => print.mockRestore());

		await expect(
			runSetup(ctx.db, setupInput(siteWithCover("cover.png", refuseUpload))),
		).rejects.toBe(UPLOAD_REFUSED);

		expect(printed.join("\n")).toContain("cover.png");
		expect(printed.join("\n")).not.toContain("upload refused");
		expect(await options.get("emdash:setup_complete")).toBeNull();
		expect(await users()).toEqual([]);
		expect((await sql`SELECT slug FROM ec_posts`.execute(ctx.db)).rows).toEqual([]);

		const result = await runSetup(
			ctx.db,
			setupInput(siteWithCover("cover.png", async ({ key }) => ({ key, url: `/${key}`, size: 1 }))),
		);

		expect(result).toMatchObject({
			status: "complete",
			seed: { media: { created: 1, skipped: 0 } },
		});
		const withCover = await sql`SELECT slug FROM ec_posts WHERE cover IS NOT NULL`.execute(ctx.db);
		expect(withCover.rows).toEqual([{ slug: "hello" }]);
	});

	it("lets the other uploads of a list finish before it stops for one that can't be stored", async () => {
		const print = vi.spyOn(console, "error").mockImplementation(() => {});
		onTestFinished(() => print.mockRestore());
		const site = siteWithCover("cover.png", async ({ key, contentType }) => {
			if (contentType === "image/png") throw UPLOAD_REFUSED;
			await new Promise((resolve) => setTimeout(resolve, 50));
			return { key, url: `/${key}`, size: 1 };
		});
		site.seed!.collections![0]!.fields.push({ slug: "files", label: "Files", type: "json" });
		site.seed!.content!.posts![0]!.data = {
			title: "Hello",
			files: [{ $media: { file: "cover.png" } }, { $media: { file: "menu.txt" } }],
		};
		site.mediaFiles!["menu.txt"] = btoa("Bread");

		await expect(runSetup(ctx.db, setupInput(site))).rejects.toBe(UPLOAD_REFUSED);

		expect(await ctx.db.selectFrom("media").select("filename").execute()).toEqual([
			{ filename: "menu.txt" },
		]);
	});

	it("counts no failure for a seed file that no storage is given for", async () => {
		const site = siteWithCover("cover.png", refuseUpload);

		const result = await runSetup(ctx.db, setupInput({ ...site, storage: undefined }));

		expect(result).toMatchObject({
			status: "complete",
			seed: { media: { created: 0, skipped: 1, failed: 0 } },
		});
	});

	it("skips a seed file that can't be read", async () => {
		const result = await runSetup(ctx.db, setupInput(siteWithCover("missing.png", refuseUpload)));

		expect(result).toMatchObject({
			status: "complete",
			seed: { media: { created: 0, skipped: 1, failed: 1 } },
		});
		const withoutCover =
			await sql`SELECT slug FROM ec_posts WHERE cover IS NULL ORDER BY slug`.execute(ctx.db);
		expect(withoutCover.rows).toEqual([{ slug: "hello" }, { slug: "second" }]);
	});

	it.each([
		{ step: "the wizard's site step, which has a budget", seedBudget: {} },
		{ step: "a site step without a budget", seedBudget: undefined },
	])("skips a seed file that can't be stored in $step", async ({ seedBudget }) => {
		const { site } = setupInput(siteWithCover("cover.png", refuseUpload));

		const result = await applySiteSetup(ctx.db, { ...site, seedBudget });

		expect(result).toMatchObject({
			status: "applied",
			seed: { media: { created: 0, skipped: 1, failed: 1 } },
		});
	});

	it.each([
		{
			project: "a French default locale",
			i18n: { defaultLocale: "fr", locales: ["fr", "en"] },
			locale: "fr",
		},
		{ project: "no locales", i18n: undefined, locale: "en" },
	])(
		"stores the seed's content as $locale for a project with $project",
		async ({ i18n, locale }) => {
			await runSetup(ctx.db, setupInput({ i18n }));

			const posts = await sql<{ locale: string }>`SELECT locale FROM ec_posts`.execute(ctx.db);
			expect(posts.rows).toEqual([{ locale }, { locale }]);
			expect(getI18nConfig()).toBeNull();
		},
	);

	it("keeps the process's locales when it gets none", async () => {
		const running = { defaultLocale: "fr", locales: ["fr", "en"] };
		setI18nConfig(running);

		await runSetup(ctx.db, setupInput());

		const posts = await sql<{ locale: string }>`SELECT locale FROM ec_posts`.execute(ctx.db);
		expect(posts.rows).toEqual([{ locale: "fr" }, { locale: "fr" }]);
		expect(getI18nConfig()).toBe(running);
	});

	it("puts the process's locales back when setup throws", async () => {
		const before = { defaultLocale: "en", locales: ["en"] };
		setI18nConfig(before);

		await expect(
			runSetup(
				ctx.db.withPlugin(failFirstInsertInto("_emdash_collections")),
				setupInput({ i18n: { defaultLocale: "fr", locales: ["fr"] } }),
			),
		).rejects.toThrow("failed");

		expect(getI18nConfig()).toBe(before);
	});

	it("returns an invalid seed's errors before it writes anything", async () => {
		const mediaUsageCapture = () =>
			ctx.db
				.selectFrom("_emdash_media_usage_activation")
				.select(["task_key", "state"])
				.orderBy("task_key")
				.execute();
		const captureBefore = await mediaUsageCapture();

		const result = await runSetup(
			ctx.db,
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- an invalid seed on purpose
			setupInput({
				seed: { version: "1", collections: [{ slug: "Not A Slug" }] } as unknown as SeedFile,
			}),
		);

		expect(result).toMatchObject({ status: "invalid_seed" });
		expect(await mediaUsageCapture()).toEqual(captureBefore);
		expect(await users()).toEqual([]);
		expect(await options.get("emdash:site_url")).toBeNull();
		expect(await options.get("emdash:setup_complete")).toBeNull();
	});
});
