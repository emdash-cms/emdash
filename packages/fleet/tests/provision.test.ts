import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Role, verifyMagicLink } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import { saveCredentials } from "emdash/internal/cli/credentials";
import { sql, type KyselyPlugin, type QueryId } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { ADMIN, statuses, useCommands } from "../src/conformance/commands.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { FIXTURE_VERSION } from "../src/conformance/project.js";
import {
	FleetProviderError,
	type FleetProvider,
	type ProviderContext,
	type ResourceReport,
} from "../src/provider.js";
import { ENCRYPTION_KEY_SECRET, provision, type ProvisionOptions } from "../src/provision.js";
import { claimFirstDeploy } from "../src/site-database.js";
import {
	LOCAL_TOKEN,
	localHarness,
	namingStorageFromCheckout,
	reporting,
} from "./helpers/local-platform.js";

/** Wraps a provider so that one operation fails with `message` built from its arguments. */
function failing(
	provider: FleetProvider,
	operation: "deploy",
	message: (args: unknown[]) => string,
): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) =>
					failing(target.withContext(context), operation, message);
			}
			if (property === operation) {
				return async (...args: unknown[]) => {
					throw new Error(message(args));
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Wraps a provider so that `act` runs once a deploy has started, with the secrets it sends. */
function duringDeploy(
	provider: FleetProvider,
	act: (secrets: Record<string, string> | undefined) => Promise<void>,
): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => duringDeploy(target.withContext(context), act);
			}
			if (property === "deploy") {
				return async (...args: Parameters<FleetProvider["deploy"]>) => {
					await act(args[2]);
					return target.deploy(...args);
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Wraps a provider so that every upload to a site's media storage throws `error`. */
function refusingUploads(provider: FleetProvider, error: Error): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => refusingUploads(target.withContext(context), error);
			}
			if (property === "connectMediaStorage") {
				return async (...args: Parameters<FleetProvider["connectMediaStorage"]>) => {
					const storage = await target.connectMediaStorage(...args);
					return new Proxy(storage, {
						get(store, name) {
							if (name === "upload") {
								return async () => {
									throw error;
								};
							}
							const value: unknown = Reflect.get(store, name, store);
							return typeof value === "function" ? value.bind(store) : value;
						},
					});
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Wraps a provider so that someone registers as the site's first Admin right before setup runs. */
function claimedBeforeSetup(provider: FleetProvider, email: string): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => claimedBeforeSetup(target.withContext(context), email);
			}
			if (property === "connectMediaStorage") {
				return async (...args: Parameters<FleetProvider["connectMediaStorage"]>) => {
					const db = await target.connectDatabase(...args);
					await createKyselyAdapter(db).createUser({ email, role: Role.ADMIN });
					await db.destroy();
					return target.connectMediaStorage(...args);
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/**
 * Wraps a provider so that another fleet marks a site's database right before
 * the run's first write to the database's options.
 */
function markedByAnotherFleetFirst(provider: FleetProvider, databasePath: string): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) =>
					markedByAnotherFleetFirst(target.withContext(context), databasePath);
			}
			if (property === "connectDatabase") {
				return async (...args: Parameters<FleetProvider["connectDatabase"]>) => {
					const db = await target.connectDatabase(...args);
					return new Proxy(db, {
						get(kysely, name) {
							if (name === "insertInto") {
								return (table: Parameters<typeof kysely.insertInto>[0]) => {
									if (table === "options") {
										const other = new DatabaseSync(databasePath);
										other
											.prepare("INSERT OR IGNORE INTO options (name, value) VALUES (?, ?)")
											.run(
												"emdash:fleet",
												JSON.stringify({ fleet: "other", key: "bakery", origin: "provisioned" }),
											);
										other.close();
									}
									return kysely.insertInto(table);
								};
							}
							const value: unknown = Reflect.get(kysely, name, kysely);
							return typeof value === "function" ? value.bind(kysely) : value;
						},
					});
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

describe("provision", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);

	afterEach(() => {
		vi.useRealTimers();
	});

	async function withSiteDatabase<Result>(
		work: (db: Awaited<ReturnType<FleetProvider["connectDatabase"]>>) => Promise<Result>,
	): Promise<Result> {
		const db = await run.provider().connectDatabase(run.spec(run.fleet()));
		try {
			return await work(db);
		} finally {
			await db.destroy();
		}
	}

	function token(link: string): string {
		return new URL(link).searchParams.get("token")!;
	}

	it("stores the URL and title, puts the site in staging and writes the marker before setup ends", async () => {
		await provision(run.fleet(), "bakery", commands.options({ tagline: "Bread since 1911" }));

		const options = await withSiteDatabase((db) =>
			db.selectFrom("options").select(["name", "value"]).execute(),
		);
		const stored = Object.fromEntries(options.map((row) => [row.name, JSON.parse(row.value)]));
		expect(stored).toMatchObject({
			"emdash:site_url": "https://bakery.example.com",
			"site:title": "Corner Bakery",
			"site:tagline": "Bread since 1911",
			"site:staging": true,
			"emdash:setup_complete": true,
			"emdash:fleet": { fleet: "conformance", key: "bakery", origin: "provisioned" },
		});
	});

	async function writeSeedWithMedia() {
		const seedDir = join(run.root, "site", "seed");
		await mkdir(seedDir, { recursive: true });
		await writeFile(
			join(seedDir, "photo.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
				"base64",
			),
		);
		await writeFile(
			join(seedDir, "seed.json"),
			JSON.stringify({
				version: "1",
				collections: [
					{
						slug: "posts",
						label: "Posts",
						fields: [
							{ slug: "title", label: "Title", type: "string" },
							{ slug: "featured_image", label: "Featured image", type: "image" },
						],
					},
				],
				content: {
					posts: [
						{
							id: "post-1",
							slug: "hello",
							data: { title: "Hello", featured_image: { $media: { file: "photo.png" } } },
						},
					],
				},
			}),
		);
	}

	it("stops at setup when the platform refuses a seed media upload for its rate, and stores the file and the content on the next run", async () => {
		await writeSeedWithMedia();
		const refused = new FleetProviderError(
			"RATE_LIMITED",
			"The platform refused the upload. Run the command again in 30 seconds.",
			{ retryAfterSeconds: 30 },
		);
		const refusing = resolveFleetConfig(
			{
				name: "conformance",
				provider: refusingUploads(run.platform.provider, refused),
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(run.root, "fleet.config.ts"),
		);
		const hello = () =>
			withSiteDatabase(
				async (db) =>
					(
						await sql<{
							featured_image: string | null;
						}>`SELECT featured_image FROM ec_posts WHERE slug = 'hello'`.execute(db)
					).rows,
			);

		const first = await provision(refusing, "bakery", commands.options());

		expect(first.sites[0]?.steps.at(-1)).toMatchObject({ name: "setup", status: "failed" });
		expect(first.sites[0]?.error).toEqual({
			code: "RATE_LIMITED",
			message: "The platform refused the upload. Run the command again in 30 seconds.",
		});
		const complete = await withSiteDatabase((db) =>
			db
				.selectFrom("options")
				.select("value")
				.where("name", "=", "emdash:setup_complete")
				.executeTakeFirst(),
		);
		expect(complete?.value === undefined ? undefined : JSON.parse(complete.value)).not.toBe(true);
		expect(await hello()).toEqual([]);

		const second = await provision(run.fleet(), "bakery", commands.options());

		expect(second.sites[0]?.steps.find((step) => step.name === "setup")).toMatchObject({
			status: "done",
			detail: expect.stringContaining("applied the seed"),
		});
		const [post] = await hello();
		expect(JSON.parse(post?.featured_image ?? "null")).toMatchObject({
			filename: expect.any(String),
		});
	});

	it("says in the setup step how many of the seed's media references name a missing file", async () => {
		await writeSeedWithMedia();
		await rm(join(run.root, "site", "seed", "photo.png"));

		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(result.sites[0]?.steps.find((step) => step.name === "setup")).toMatchObject({
			status: "done",
			detail: expect.stringContaining(
				"1 of the seed's media references names a file that couldn't be read",
			),
		});
	});

	it.each([
		{ i18n: { defaultLocale: "fr", locales: ["fr", "en"] }, locale: "fr" },
		{ i18n: undefined, locale: "en" },
	])(
		"stores seed content without a locale in the build's default locale: $locale",
		async ({ i18n, locale }) => {
			const manifestPath = join(run.root, "site", ".emdash", "migrations.json");
			const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
			await writeFile(manifestPath, JSON.stringify({ ...manifest, i18n }));
			const seedDir = join(run.root, "site", "seed");
			await mkdir(seedDir, { recursive: true });
			await writeFile(
				join(seedDir, "seed.json"),
				JSON.stringify({
					version: "1",
					collections: [
						{
							slug: "posts",
							label: "Posts",
							fields: [{ slug: "title", label: "Title", type: "string" }],
						},
					],
					content: { posts: [{ id: "post-1", slug: "hello", data: { title: "Hello" } }] },
				}),
			);

			await provision(run.fleet(), "bakery", commands.options());

			const { rows } = await withSiteDatabase((db) =>
				sql<{ locale: string }>`SELECT locale FROM ec_posts`.execute(db),
			);
			expect(rows).toEqual([{ locale }]);
		},
	);

	it("issues a link that opens Security settings and signs the Admin in once", async () => {
		const result = await provision(run.fleet(), "bakery", commands.options());
		const link = new URL(result.sites[0]!.signInLink!);

		expect(link.origin).toBe("https://bakery.example.com");
		expect(link.searchParams.get("redirect")).toBe("/_emdash/admin/settings/security?addPasskey=1");
		await withSiteDatabase(async (db) => {
			const adapter = createKyselyAdapter(db);
			expect(await verifyMagicLink(adapter, token(link.href))).toMatchObject({ email: ADMIN });
			await expect(verifyMagicLink(adapter, token(link.href))).rejects.toMatchObject({
				code: "invalid_token",
			});
		});
	});

	it.each(["http://127.0.0.1:8787", "http://localhost:4321"])(
		"issues the link for a site on this machine at %s",
		async (url) => {
			const fleet = run.fleet({ bakery: { url } });

			const result = await provision(fleet, "bakery", commands.options());

			expect(new URL(result.sites[0]!.signInLink!).origin).toBe(url);
		},
	);

	it("issues a link that stops working after an hour, or after --link-ttl", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-11-28T09:00:00Z");
		vi.setSystemTime(start);
		const fleet = run.fleet();
		const hour = (await provision(fleet, "bakery", commands.options())).sites[0]!.signInLink!;
		const again = (await provision(fleet, "bakery", commands.options())).sites[0]!.signInLink!;
		const short = (await provision(fleet, "bakery", commands.options({ linkTtlSeconds: 600 })))
			.sites[0]!.signInLink!;
		expect(new Set([hour, again, short]).size).toBe(3);

		await withSiteDatabase(async (db) => {
			const adapter = createKyselyAdapter(db);
			vi.setSystemTime(new Date(start.getTime() + 11 * 60 * 1000));
			await expect(verifyMagicLink(adapter, token(short))).rejects.toMatchObject({
				code: "token_expired",
			});
			vi.setSystemTime(new Date(start.getTime() + 59 * 60 * 1000));
			expect(await verifyMagicLink(adapter, token(hour))).toMatchObject({ email: ADMIN });
			vi.setSystemTime(new Date(start.getTime() + 61 * 60 * 1000));
			await expect(verifyMagicLink(adapter, token(again))).rejects.toMatchObject({
				code: "token_expired",
			});
		});
	});

	it.each([59, 24 * 60 * 60 + 1, 90.5])(
		"refuses a link lifetime of %s seconds before it changes anything",
		async (linkTtlSeconds) => {
			const fleet = run.fleet();

			await expect(
				provision(fleet, "bakery", commands.options({ linkTtlSeconds })),
			).rejects.toMatchObject({ code: "OPTION_INVALID" });
			expect((await run.inspect(fleet)).found).toEqual({});
		},
	);

	it.each<[string, Partial<ProvisionOptions>]>([
		["--template", { template: "github:example-agency/templates/site" }],
		["--accept-repository", { acceptRepository: true }],
		["--pass-env", { passEnv: ["NPM_TOKEN"] }],
	])(
		"refuses %s for a site in the shared layout before it changes anything",
		async (option, extra) => {
			const fleet = run.fleet();

			await expect(provision(fleet, "bakery", commands.options(extra))).rejects.toMatchObject({
				code: "OPTION_INVALID",
				message: expect.stringContaining(`${option} is for a site in the repo layout`),
			});
			expect((await run.inspect(fleet)).found).toEqual({});
		},
	);

	it("issues no link once the Admin has a passkey", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		await withSiteDatabase(async (db) => {
			const admin = await db.selectFrom("users").select("id").executeTakeFirstOrThrow();
			await db
				.insertInto("credentials")
				.values({
					id: "credential-1",
					user_id: admin.id,
					public_key: new Uint8Array([1, 2, 3]),
					algorithm: -7,
					counter: 0,
					device_type: "multiDevice",
					backed_up: 1,
					transports: null,
					name: null,
				})
				.execute();
		});

		const result = await provision(fleet, "bakery", commands.options({ signInLink: false }));

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.signInLink).toBeUndefined();
		expect(statuses(result.sites[0]!)["sign-in-link"]).toBe("skipped");
	});

	async function addAdmin(email: string): Promise<void> {
		await withSiteDatabase(async (db) => {
			const first = await db.selectFrom("users").selectAll().executeTakeFirstOrThrow();
			await db
				.insertInto("users")
				.values({ ...first, id: "user-second-admin", email })
				.execute();
		});
	}

	it("issues the link for the Admin that --admin names, whoever else has a passkey", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options({ signInLink: false }));
		await addAdmin("client@example.com");
		await withSiteDatabase(async (db) => {
			await db
				.insertInto("credentials")
				.values({
					id: "credential-1",
					user_id: (
						await db
							.selectFrom("users")
							.select("id")
							.where("email", "=", ADMIN)
							.executeTakeFirstOrThrow()
					).id,
					public_key: new Uint8Array([1, 2, 3]),
					algorithm: -7,
					counter: 0,
					device_type: "multiDevice",
					backed_up: 1,
					transports: null,
					name: null,
				})
				.execute();
		});

		const result = await provision(
			fleet,
			"bakery",
			commands.options({ admin: "Client@example.com" }),
		);

		expect(result.sites[0]?.steps.at(-1)).toMatchObject({
			name: "sign-in-link",
			status: "done",
			detail: expect.stringContaining("sign in as client@example.com"),
		});
		await withSiteDatabase(async (db) => {
			expect(
				await verifyMagicLink(createKyselyAdapter(db), token(result.sites[0]!.signInLink!)),
			).toMatchObject({ email: "client@example.com" });
		});
		expect(
			statuses((await provision(fleet, "bakery", commands.options({ admin: ADMIN }))).sites[0]!)[
				"sign-in-link"
			],
		).toBe("skipped");
	});

	it("stops before any change when --admin names nobody among a set-up site's Admins", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const calls = run.observed.calls.length;

		await expect(
			provision(fleet, "bakery", commands.options({ admin: "client@example.com" })),
		).rejects.toMatchObject({
			code: "OPTION_INVALID",
			message: expect.stringContaining("client@example.com isn't one of its Admins"),
		});
		expect(run.observed.calls.slice(calls)).toEqual([
			"inspect",
			"connectDatabase",
			"boundDatabase",
		]);
	});

	it("gives no sign-in link for an Admin who registered before the run created the requested one", async () => {
		await provision(run.fleet(), "bakery", commands.options());
		await withSiteDatabase((db) => db.deleteFrom("users").execute());
		const fleet = resolveFleetConfig(
			{
				name: "conformance",
				provider: claimedBeforeSetup(run.platform.provider, "someone@example.net"),
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(run.root, "fleet.config.ts"),
		);

		const result = await provision(fleet, "bakery", commands.options({ signInLink: true }));

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { message: expect.stringContaining(`${ADMIN} isn't one of its Admins`) },
		});
		expect(result.sites[0]!.signInLink).toBeUndefined();
	});

	it("cuts a long line of another program's output in the error", async () => {
		const { migrator } = commands.dependencies;

		const result = await provision(
			run.fleet(),
			"bakery",
			commands.options({
				dependencies: {
					...commands.dependencies,
					migrator: {
						status: (migration) => migrator!.status(migration),
						check: (migration) => migrator!.check(migration),
						apply: async () => {
							throw new Error(`the migration failed: ${"x".repeat(10_000)}\nat the end`);
						},
					},
				},
			}),
		);

		expect(result.sites[0]?.error?.message).toMatch(
			/^the migration failed: x{100,500}\.\.\.x{100,500}\nat the end$/,
		);
	});

	it("ends the site as failed, with its steps, when the database becomes another fleet's during the run", async () => {
		const fleet = run.fleet();
		const { migrator } = commands.dependencies;
		const options = commands.options({
			dependencies: {
				...commands.dependencies,
				migrator: {
					status: (migration) => migrator!.status(migration),
					check: (migration) => migrator!.check(migration),
					async apply(migration, state) {
						const applied = await migrator!.apply(migration, state);
						await withSiteDatabase((db) =>
							db
								.insertInto("options")
								.values({
									name: "emdash:fleet",
									value: JSON.stringify({ fleet: "other", key: "bakery", origin: "provisioned" }),
								})
								.execute(),
						);
						return applied;
					},
				},
			},
		});

		const result = await provision(fleet, "bakery", options);

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "SITE_NOT_OWNED",
				message: expect.stringContaining('belongs to the fleet "other"'),
			},
		});
		expect(statuses(result.sites[0]!)).toMatchObject({
			database: "done",
			migrate: "done",
			setup: "failed",
		});
	});

	it("stops before setup when another fleet marks the database just before this run does", async () => {
		const names = run.spec(run.fleet()).names;
		const fleet = resolveFleetConfig(
			{
				name: "conformance",
				provider: markedByAnotherFleetFirst(
					run.platform.provider,
					join(run.root, "databases", `${names.database}.db`),
				),
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(run.root, "fleet.config.ts"),
		);

		const result = await provision(fleet, "bakery", commands.options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "SITE_NOT_OWNED",
				message: expect.stringContaining('belongs to the fleet "other"'),
			},
		});
		expect(statuses(result.sites[0]!)).toMatchObject({ setup: "failed" });
		expect(await commands.siteDatabase(fleet)).toMatchObject({ setupComplete: false, users: [] });
	});

	it.each([
		["sessionStore", "sessions", "the session store"],
		["otherStorage", "storage", "the storage"],
	] as const)(
		"fails the deploy step when it creates the deployed site's %s anew, and on each run until a deploy binds it",
		async (kind, step, named) => {
			const fleet = run.fleet();
			await provision(fleet, "bakery", commands.options());
			await run.provider().deleteResources(run.spec(fleet), [kind]);
			const calls = run.observed.calls.length;

			const planned = await provision(fleet, "bakery", commands.options({ dryRun: true }));
			const result = await provision(fleet, "bakery", commands.options());

			expect(planned.sites[0]?.steps.find((entry) => entry.name === "deploy")).toMatchObject({
				status: "skipped",
				detail: expect.stringContaining(`before this run would create ${named}`),
			});
			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: {
					message: expect.stringContaining(`binds other storage than ${named}`),
				},
			});
			expect(result.sites[0]?.error?.message).toContain('Run `deploy` for "bakery" to bind it');
			expect(statuses(result.sites[0]!)).toMatchObject({ [step]: "done", deploy: "failed" });
			expect(run.observed.calls.slice(calls)).not.toContain("deploy");

			const again = await provision(fleet, "bakery", commands.options());
			expect(again.sites[0]).toMatchObject({
				status: "failed",
				error: { message: expect.stringContaining(`${named} `) },
			});
			expect(again.sites[0]?.error?.message).toContain(`binds other storage than ${named} `);
			expect(again.sites[0]?.error?.message).toContain("so it isn't bound to it");
			expect(statuses(again.sites[0]!)).toMatchObject({ [step]: "skipped", deploy: "failed" });

			const provider = run.provider();
			const config = await provider.writeDeployConfig(run.spec(fleet), run.build);
			await provider.deploy(run.spec(fleet), config.path);
			expect(
				statuses((await provision(fleet, "bakery", commands.options())).sites[0]!),
			).toMatchObject({ deploy: "skipped", domain: "skipped" });
		},
	);

	it("tells storage that the deployment isn't bound to from created storage that the provider can't compare", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const { names } = run.spec(fleet);
		await run.provider().deleteResources(run.spec(fleet), ["sessionStore", "otherStorage"]);

		const result = await provision(
			{ ...fleet, provider: namingStorageFromCheckout(run.platform.provider) },
			"bakery",
			commands.options(),
		);

		expect(statuses(result.sites[0]!)).toMatchObject({ storage: "done", deploy: "failed" });
		expect(result.sites[0]?.error?.message).toContain(
			`${names.deployment} binds other storage than the session store ${names.sessionStore}, so it isn't bound to it, and it was deployed before this run created the storage emdash-bakery-cache, so it may not be bound to it. Run \`deploy\` for "bakery" to bind them:`,
		);
	});

	/** A report that doesn't list the site's session store and other storage yet. */
	const unlisted = ({ staleBindings: _, ...report }: ResourceReport): ResourceReport => ({
		...report,
		found: { ...report.found, sessionStore: undefined },
		otherStorage: [],
	});
	/** A report from after the traffic was split, once the site has a session store again. */
	const split = (report: ResourceReport): ResourceReport =>
		report.found.sessionStore ? { ...report, split: true, staleBindings: undefined } : report;

	it.each([
		["doesn't list it yet", unlisted],
		["is split between versions", split],
	])(
		"says that the deployment may not be bound to storage it created when the new report %s",
		async (_, change) => {
			const fleet = run.fleet();
			await provision(fleet, "bakery", commands.options());
			const { names } = run.spec(fleet);
			await run.provider().deleteResources(run.spec(fleet), ["sessionStore", "otherStorage"]);

			const result = await provision(
				{ ...fleet, provider: reporting(run.platform.provider, change) },
				"bakery",
				commands.options(),
			);

			expect(statuses(result.sites[0]!)).toMatchObject({ sessions: "done", deploy: "failed" });
			expect(result.sites[0]?.error?.message).toContain(
				`${names.deployment} was deployed before this run created the session store ${names.sessionStore} and the storage emdash-bakery-cache, so it may not be bound to them.`,
			);
		},
	);

	it("fails the deploy step when it creates media storage that the deployed site's Worker doesn't bind", async () => {
		await provision(run.fleet(), "bakery", commands.options());
		const fleet = run.fleet({ bakery: { resources: { mediaStorage: "bakery-uploads" } } });
		const calls = run.observed.calls.length;

		const result = await provision(fleet, "bakery", commands.options());

		expect(statuses(result.sites[0]!)).toMatchObject({ media: "done", deploy: "failed" });
		expect(result.sites[0]?.error?.message).toContain(
			"binds other storage than the media storage bakery-uploads, so it isn't bound to it",
		);
		expect(run.observed.calls.slice(calls)).not.toContain("deploy");
	});

	it("names storage it created once, when the deployed site's Worker binds other storage than it", async () => {
		await provision(run.fleet(), "bakery", commands.options());
		const fleet = run.fleet({ bakery: { resources: { mediaStorage: "bakery-uploads" } } });
		await run.provider().deleteResources(run.spec(fleet), ["sessionStore"]);
		const session = run.spec(fleet).names.sessionStore;

		const result = await provision(fleet, "bakery", commands.options());

		expect(statuses(result.sites[0]!)).toMatchObject({
			media: "done",
			sessions: "done",
			deploy: "failed",
		});
		const message = result.sites[0]?.error?.message ?? "";
		expect(message.split(`the session store ${session}`)).toHaveLength(2);
		expect(message.split("the media storage bakery-uploads")).toHaveLength(2);
		expect(message).toContain("so it isn't bound to them");
	});

	it("names the storage that the deploy of a deployed site without its key binds", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		await run.provider().deleteResources(run.spec(fleet), ["sessionStore"]);
		const path = join(run.root, "platform.json");
		const platform = JSON.parse(await readFile(path, "utf8"));
		platform.deployments[run.spec(fleet).names.deployment].secrets = [];
		await writeFile(path, JSON.stringify(platform));
		const named = `the session store ${run.spec(fleet).names.sessionStore}`;

		const planned = await provision(fleet, "bakery", commands.options({ dryRun: true }));
		const result = await provision(fleet, "bakery", commands.options());

		const deployStep = (site: (typeof result.sites)[number] | undefined) =>
			site?.steps.find((entry) => entry.name === "deploy");
		expect(deployStep(planned.sites[0])?.detail).toContain(
			`and bind the site to ${named}, which the running deployment may not be bound to`,
		);
		expect(deployStep(result.sites[0])).toMatchObject({
			status: "done",
			detail: expect.stringContaining(
				`; the site now runs on ${named}, which the earlier deployment wasn't bound to`,
			),
		});
	});

	it("says that the earlier deployment may not have been bound to storage the new report doesn't list", async () => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const { names } = run.spec(fleet);
		await run.provider().deleteResources(run.spec(fleet), ["sessionStore"]);
		const path = join(run.root, "platform.json");
		const platform = JSON.parse(await readFile(path, "utf8"));
		platform.deployments[names.deployment].secrets = [];
		await writeFile(path, JSON.stringify(platform));

		const result = await provision(
			{ ...fleet, provider: reporting(run.platform.provider, unlisted) },
			"bakery",
			commands.options(),
		);

		expect(result.sites[0]?.steps.find((entry) => entry.name === "deploy")).toMatchObject({
			status: "done",
			detail: expect.stringContaining(
				`; the site now runs on the session store ${names.sessionStore}, which the earlier deployment may not have been bound to`,
			),
		});
	});

	it("issues no link on a site with external authentication, and creates the Admin by email", async () => {
		const fleet = run.fleet();

		const result = await provision(
			fleet,
			"bakery",
			commands.options({ externalAuth: true, signInLink: true }),
		);

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.signInLink).toBeUndefined();
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({
			name: "sign-in-link",
			status: "skipped",
			detail: expect.stringContaining(ADMIN),
		});
		expect((await commands.siteDatabase(fleet)).users).toEqual([
			expect.objectContaining({ email: ADMIN, isAdmin: true }),
		]);
	});

	it("takes the external sign-in from the build, unless the option says otherwise", async () => {
		const manifestPath = join(run.root, "site", ".emdash", "migrations.json");
		const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
		await writeFile(manifestPath, JSON.stringify({ ...manifest, externalAuth: true }));
		const options = commands.options({ signInLink: true });

		const result = await provision(run.fleet(), "bakery", options);
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.signInLink).toBeUndefined();

		const overruled = await provision(run.fleet(), "bakery", { ...options, externalAuth: false });
		expect(overruled.sites[0]?.signInLink).toBeDefined();
	});

	it.each([
		{ lost: ["options"] },
		{ lost: ["users"] },
		{ lost: ["credentials"] },
		{ lost: ["options", "credentials"] },
	])("stops at a set-up site's database that lost $lost", async ({ lost }) => {
		const fleet = run.fleet();
		await provision(fleet, "bakery", commands.options());
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			for (const table of lost) await db.schema.dropTable(table).execute();
		} finally {
			await db.destroy();
		}

		const result = await provision(fleet, "bakery", commands.options());

		expect(result.sites[0]?.steps).toEqual([
			{ name: "limits", status: "failed", detail: expect.stringContaining(lost[0]!) },
		]);
	});

	it("finishes a site whose migrations stopped before the first one was recorded", async () => {
		const fleet = run.fleet();
		await run.provider().ensureDatabase(run.spec(fleet));
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db.schema
				.createTable("_emdash_migrations")
				.addColumn("name", "varchar(255)", (column) => column.notNull().primaryKey())
				.addColumn("timestamp", "varchar(255)", (column) => column.notNull())
				.execute();
		} finally {
			await db.destroy();
		}

		const result = await provision(fleet, "bakery", commands.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
	});

	it("stops before any change when the Admin's address isn't an email address", async () => {
		await expect(
			provision(run.fleet(), "bakery", commands.options({ admin: "not-an-email" })),
		).rejects.toMatchObject({
			code: "OPTION_INVALID",
			message: expect.stringContaining('not "not-an-email"'),
		});
		expect(run.observed.calls).toEqual([]);
	});

	it("creates the Admin without the spaces around the address", async () => {
		await provision(run.fleet(), "bakery", commands.options({ admin: `  ${ADMIN}  ` }));

		const users = await withSiteDatabase((db) => db.selectFrom("users").select("email").execute());
		expect(users).toEqual([{ email: ADMIN }]);
	});

	it("needs --admin until the site has an Admin, and creates nothing without it", async () => {
		const fleet = run.fleet();

		await expect(
			provision(fleet, "bakery", commands.options({ admin: undefined })),
		).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
		expect(run.observed.created).toEqual([]);
	});

	it("stops with the limit's name when the platform holds no further site", async () => {
		const full = useFullPlatform();
		const fleet = full.fleet();

		await expect(provision(fleet, "bakery", full.options())).rejects.toMatchObject({
			code: "LIMIT_REACHED",
			message: expect.stringContaining("sites 0/0"),
		});
		expect((await run.provider().inspect(run.spec(fleet))).found).toEqual({});
	});

	function useFullPlatform() {
		const { provider } = run.fleet();
		const full: FleetProvider = new Proxy(provider!, {
			get(target, property) {
				if (property === "withContext") {
					return (context: ProviderContext) => {
						const bound = target.withContext(context);
						return new Proxy(bound, {
							get(inner, name) {
								if (name === "checkLimits") {
									return async () => ({
										ok: false,
										limits: [{ name: "sites", used: 0, limit: 0 }],
									});
								}
								const value: unknown = Reflect.get(inner, name, inner);
								return typeof value === "function" ? value.bind(inner) : value;
							},
						});
					};
				}
				return Reflect.get(target, property, target);
			},
		});
		return {
			fleet: () =>
				resolveFleetConfig(
					{
						name: "conformance",
						provider: full,
						defaults: { layout: "shared", project: "./site" },
						sites: { bakery: { url: "https://bakery.example.com" } },
					},
					join(run.root, "fleet.config.ts"),
				),
			options: commands.options,
		};
	}

	it("stops when the project has no build", async () => {
		const fleet = run.fleet();
		await rm(join(run.root, "site", ".emdash"), { recursive: true });

		await expect(provision(fleet, "bakery", commands.options())).rejects.toMatchObject({
			code: "BUILD_MISSING",
			message: expect.stringContaining(join(run.root, "site")),
		});
		expect(run.observed.created).toEqual([]);
	});

	it("stops before any change when the project was built with another emdash than the tool runs", async () => {
		const manifestPath = join(run.root, "site", ".emdash", "migrations.json");
		const manifest = await readFile(manifestPath, "utf8");
		await writeFile(manifestPath, manifest.replace(FIXTURE_VERSION, "0.9.0-other"));

		const stopped = provision(run.fleet(), "bakery", commands.options());

		await expect(stopped).rejects.toMatchObject({
			code: "EMDASH_VERSION_MISMATCH",
			message: expect.stringContaining("emdash 0.9.0-other"),
		});
		await expect(stopped).rejects.toThrow(`emdash ${FIXTURE_VERSION}`);
		expect(run.observed.calls).toEqual([]);
	});

	it("stops for a config without a provider, a missing credential, an unknown key and a repo site without a repository", async () => {
		const config = {
			name: "conformance",
			defaults: { project: "./site" },
			sites: {
				bakery: { url: "https://bakery.example.com", layout: "shared" },
				harbour: { url: "https://harbour.example.com", layout: "repo" },
			},
		};
		const path = join(run.root, "fleet.config.ts");
		const withProvider = resolveFleetConfig({ ...config, provider: run.platform.provider }, path);

		await expect(
			provision(resolveFleetConfig(config, path), "bakery", commands.options()),
		).rejects.toMatchObject({ code: "PROVIDER_REQUIRED" });
		await expect(
			provision(withProvider, "bakery", commands.options({ env: {} })),
		).rejects.toMatchObject({
			code: "CREDENTIAL_MISSING",
			message: expect.stringContaining("LOCAL_PLATFORM_TOKEN"),
		});
		await expect(provision(withProvider, "mill", commands.options())).rejects.toMatchObject({
			code: "SITE_UNKNOWN",
		});
		await expect(provision(withProvider, "harbour", commands.options())).rejects.toMatchObject({
			code: "REPOSITORY_REQUIRED",
		});
		expect((await run.provider().inspect(run.spec(withProvider))).found).toEqual({});
	});

	it.each(["provisioned", "adopted"])(
		"stops at a removed site that was %s before",
		async (origin) => {
			const fleet = run.fleet();
			await provision(fleet, "bakery", commands.options());
			await withSiteDatabase((db) =>
				db
					.updateTable("options")
					.set({
						value: JSON.stringify({
							fleet: "conformance",
							key: "bakery",
							origin,
							removedAt: "2026-11-20T10:00:00.000Z",
						}),
					})
					.where("name", "=", "emdash:fleet")
					.execute(),
			);
			const calls = run.observed.calls.length;

			await expect(provision(fleet, "bakery", commands.options())).rejects.toMatchObject({
				code: "SITE_REMOVED",
				message: expect.stringContaining("reconcile --site bakery --restore"),
			});
			expect(run.observed.calls.slice(calls)).toEqual(["inspect", "connectDatabase"]);
		},
	);

	it.each([
		["deployment ID", { deploymentId: "another-deployment" }, "deployment another-deployment"],
		["version", { version: "0.9.0-other" }, "emdash 0.9.0-other"],
	])(
		"fails the site when it reports another %s than the run deployed",
		async (_what, reported, answer) => {
			const fetchSite = commands.dependencies.fetch!;
			commands.dependencies.fetch = async (input, init) => {
				const response = await fetchSite(input, init);
				const body = (await response.json()) as { data: Record<string, unknown> };
				return Response.json({ data: { ...body.data, ...reported } }, { status: response.status });
			};

			const result = await provision(
				run.fleet(),
				"bakery",
				commands.options({ healthTimeoutMs: 0 }),
			);

			expect(statuses(result.sites[0]!)).toMatchObject({ deploy: "done", health: "failed" });
			expect(result.sites[0]?.error?.message).toContain(answer);
			expect(result.sites[0]?.signInLink).toBeUndefined();
		},
	);

	it("keeps the provider's credential, the site's key and the sign-in link out of errors and step details", async () => {
		const supplied = "emdash_enc_v1_" + "A".repeat(43);
		const path = join(run.root, "fleet.config.ts");
		const leaky = failing(
			run.platform.provider,
			"deploy",
			(args) => `deploy refused: ${JSON.stringify(args[2])} token=${LOCAL_TOKEN}\u001b[31m`,
		);
		const fleet = resolveFleetConfig(
			{
				name: "conformance",
				provider: leaky,
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "BAKERY_KEY" } },
			},
			path,
		);
		const steps: string[] = [];

		const result = await provision(
			fleet,
			"bakery",
			commands.options({
				env: { ...run.platform.env, BAKERY_KEY: supplied },
				onStep: (_key, step) => steps.push(JSON.stringify(step)),
			}),
		);

		const output = `${JSON.stringify(result)}\n${steps.join("\n")}`;
		expect(result.sites[0]?.error?.message).toContain(`{"${ENCRYPTION_KEY_SECRET}":"[redacted]"}`);
		expect(result.sites[0]?.error?.message).toContain("token=[redacted]");
		expect(output).not.toContain(supplied);
		expect(output).not.toContain(LOCAL_TOKEN);
		expect(output).not.toContain("\\u001b");
	});

	describe("when another run of the site is at its first deploy", () => {
		const CLAIM = "emdash:fleet-first-deploy";

		/** Provisions the site up to its deploy, which fails, and leaves `until` as another run's claim. */
		async function claimedUntil(until: string): Promise<void> {
			run.observed.failNext = "deploy";
			await provision(run.fleet(), "bakery", commands.options());
			await withSiteDatabase((db) =>
				db
					.insertInto("options")
					.values({ name: CLAIM, value: JSON.stringify({ run: "another", until }) })
					.execute(),
			);
			run.observed.deploySecrets.length = 0;
		}

		it("sends no second encryption key and waits", async () => {
			const keys: (string | undefined)[] = [];
			const second: Awaited<ReturnType<typeof provision>>[] = [];
			const fleet = resolveFleetConfig(
				{
					name: "conformance",
					provider: duringDeploy(run.platform.provider, async (secrets) => {
						keys.push(secrets?.[ENCRYPTION_KEY_SECRET]);
						if (keys.length === 1) {
							second.push(await provision(fleet, "bakery", commands.options()));
						}
					}),
					defaults: { layout: "shared", project: "./site" },
					sites: { bakery: { url: "https://bakery.example.com" } },
				},
				join(run.root, "fleet.config.ts"),
			);

			const first = await provision(fleet, "bakery", commands.options());

			expect(first.sites[0]?.status).toBe("done");
			expect(second[0]?.sites[0]?.status).toBe("waiting");
			expect(second[0]?.sites[0]?.steps.at(-1)).toMatchObject({
				name: "deploy",
				status: "waiting",
				detail: expect.stringContaining("Run provision bakery again once it has ended"),
			});
			expect(keys).toHaveLength(1);
			const again = await provision(fleet, "bakery", commands.options());
			expect(again.sites[0]?.status).toBe("done");
			expect(statuses(again.sites[0]!).deploy).toBe("skipped");
			expect(keys).toHaveLength(1);
		});

		it("says until when a run that was stopped holds the deploy", async () => {
			const until = new Date(Date.now() + 60_000).toISOString();
			await claimedUntil(until);

			const result = await provision(run.fleet(), "bakery", commands.options());

			expect(result.sites[0]?.status).toBe("waiting");
			expect(result.sites[0]?.steps.at(-1)?.detail).toContain(`from ${until} on`);
			expect(run.observed.deploySecrets).toEqual([]);
		});

		it.for([
			["has ended", new Date(Date.now() - 1000).toISOString()],
			["can't be read", "soon"],
		])("deploys when the other run's claim %s, and leaves no claim behind", async ([, until]) => {
			await claimedUntil(until!);

			const result = await provision(run.fleet(), "bakery", commands.options());

			expect(result.sites[0]?.status).toBe("done");
			expect(run.observed.deploySecrets).toHaveLength(1);
			const left = await withSiteDatabase((db) =>
				db.selectFrom("options").select("name").where("name", "=", CLAIM).execute(),
			);
			expect(left).toEqual([]);
		});

		it("holds the deploy for as long as it runs", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			const second: Awaited<ReturnType<typeof provision>>[] = [];
			let deploys = 0;
			const fleet = resolveFleetConfig(
				{
					name: "conformance",
					provider: duringDeploy(run.platform.provider, async () => {
						deploys++;
						if (deploys > 1) return;
						const ended = new Date(Date.now() - 1000).toISOString();
						await withSiteDatabase(async (db) => {
							const claim = db.selectFrom("options").select("value").where("name", "=", CLAIM);
							const { value } = await claim.executeTakeFirstOrThrow();
							const aged = JSON.stringify({ ...JSON.parse(value), until: ended });
							await db
								.updateTable("options")
								.set({ value: aged })
								.where("name", "=", CLAIM)
								.execute();
							vi.advanceTimersByTime(5 * 60_000);
							await vi.waitFor(async () =>
								expect((await claim.executeTakeFirstOrThrow()).value).not.toBe(aged),
							);
						});
						second.push(await provision(fleet, "bakery", commands.options()));
					}),
					defaults: { layout: "shared", project: "./site" },
					sites: { bakery: { url: "https://bakery.example.com" } },
				},
				join(run.root, "fleet.config.ts"),
			);
			try {
				const first = await provision(fleet, "bakery", commands.options());

				expect(first.sites[0]?.status).toBe("done");
				expect(second[0]?.sites[0]?.status).toBe("waiting");
				expect(deploys).toBe(1);
				const left = await withSiteDatabase((db) =>
					db.selectFrom("options").select("name").where("name", "=", CLAIM).execute(),
				);
				expect(left).toEqual([]);
			} finally {
				vi.useRealTimers();
			}
		});

		it("goes by the database's clock, not by the machine's", async () => {
			const until = new Date(Date.now() + 5 * 60_000).toISOString();
			await claimedUntil(until);
			vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 60_000 });
			try {
				const result = await provision(run.fleet(), "bakery", commands.options());

				expect(result.sites[0]?.status).toBe("waiting");
				expect(run.observed.deploySecrets).toEqual([]);
			} finally {
				vi.useRealTimers();
			}
		});

		it("gives a claim that has ended to one of two runs", async () => {
			await claimedUntil(new Date(Date.now() - 1000).toISOString());
			let first: Awaited<ReturnType<typeof claimFirstDeploy>> | undefined;
			const reads = new WeakSet<QueryId>();
			const overtaken: KyselyPlugin = {
				transformQuery({ node, queryId }) {
					if (node.kind === "SelectQueryNode") reads.add(queryId);
					return node;
				},
				async transformResult({ queryId, result }) {
					if (reads.has(queryId)) first ??= await withSiteDatabase((db) => claimFirstDeploy(db));
					return result;
				},
			};

			const second = await withSiteDatabase((db) => claimFirstDeploy(db.withPlugin(overtaken)));

			expect(first).toHaveProperty("release");
			expect(second).toHaveProperty("heldUntil");
		});

		it("leaves no claim behind when the answer to it gets lost", async () => {
			await claimedUntil(new Date(Date.now() - 1000).toISOString());
			const updates = new WeakSet<QueryId>();
			const lostAnswer: KyselyPlugin = {
				transformQuery({ node, queryId }) {
					if (node.kind === "UpdateQueryNode") updates.add(queryId);
					return node;
				},
				async transformResult({ queryId, result }) {
					if (updates.has(queryId)) throw new Error("The connection broke");
					return result;
				},
			};

			await expect(
				withSiteDatabase((db) => claimFirstDeploy(db.withPlugin(lostAnswer))),
			).rejects.toThrow("The connection broke");

			const next = await withSiteDatabase((db) => claimFirstDeploy(db));
			expect(next).not.toHaveProperty("heldUntil");
		});
	});

	it("never puts a generated key or a sign-in link into a step", async () => {
		const steps: string[] = [];

		const result = await provision(
			run.fleet(),
			"bakery",
			commands.options({ onStep: (_key, step) => steps.push(JSON.stringify(step)) }),
		);

		const key = run.observed.deploySecrets[0]![ENCRYPTION_KEY_SECRET]!;
		const { signInLink, ...rest } = result.sites[0]!;
		expect(signInLink).toBeDefined();
		expect(`${JSON.stringify(rest)}\n${steps.join("\n")}`).not.toContain(token(signInLink!));
		expect(`${JSON.stringify(result)}\n${steps.join("\n")}`).not.toContain(key);
	});

	function unknownHost(): never {
		throw new TypeError("fetch failed", {
			cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
		});
	}

	it("reaches a site this machine's resolver doesn't know yet through its zone's nameservers", async () => {
		const site = commands.dependencies.fetch!;
		const asked: string[] = [];
		commands.dependencies.fetch = async () => unknownHost();
		commands.dependencies.fetchThroughZone = async (hostname) => {
			asked.push(hostname);
			return site;
		};

		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(result.sites[0]?.status).toBe("done");
		const health = result.sites[0]?.steps.find((step) => step.name === "health");
		expect(health?.detail).toContain("asked through its zone's nameservers");
		expect(asked).toEqual([new URL(run.platform.siteUrl("bakery")).hostname]);
		expect(result.sites[0]?.signInLink).toBeDefined();
	});

	it("fails the health step with the resolver's answer when the zone's nameservers don't know the site either", async () => {
		commands.dependencies.fetch = async () => unknownHost();
		commands.dependencies.fetchThroughZone = async () => undefined;

		const result = await provision(run.fleet(), "bakery", commands.options({ healthTimeoutMs: 0 }));

		expect(statuses(result.sites[0]!).health).toBe("failed");
		expect(result.sites[0]?.error?.message).toContain("Its last answer: ENOTFOUND.");
	});
});

describe("provision with headers that emdash login stored for the site", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-store-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(configHome, { recursive: true, force: true });
	});

	function storeHeaders(url: string, value = "fleet"): void {
		saveCredentials(url, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { "CF-Access-Client-Id": value },
		});
	}

	/** The stored header that each request to a site carried. */
	function sentHeaders(): (string | null)[] {
		const sent: (string | null)[] = [];
		const site = commands.dependencies.fetch!;
		commands.dependencies.fetch = async (input, init) => {
			sent.push(new Headers(init?.headers).get("cf-access-client-id"));
			return site(input, init);
		};
		return sent;
	}

	it("sends them with each health request to an https site", async () => {
		storeHeaders(run.platform.siteUrl("bakery"));
		const sent = sentHeaders();

		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(result.sites[0]?.status).toBe("done");
		expect(sent.length).toBeGreaterThan(0);
		expect(sent.filter((value) => value !== "fleet")).toEqual([]);
	});

	it("keeps a stored header's value out of the site's answer in the health step's failure", async () => {
		const secret = "access-client-secret-0123456789abcdef";
		storeHeaders(run.platform.siteUrl("bakery"), secret);
		commands.dependencies.fetch = async (_input, init) => {
			const echoed = new Headers(init?.headers).get("cf-access-client-id");
			return Response.json({ data: { product: "emdash", version: echoed, deploymentId: echoed } });
		};

		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(statuses(result.sites[0]!)).toMatchObject({ deploy: "done", health: "failed" });
		expect(result.sites[0]?.error?.message).toContain("Its last answer: emdash ");
		expect(JSON.stringify(result)).not.toContain(secret);
	});

	it("fails the health step at once and sends nothing when a stored header can't be sent", async () => {
		storeHeaders(run.platform.siteUrl("bakery"), "fleet\r\nX-Injected: 1");
		const sent = sentHeaders();

		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(statuses(result.sites[0]!)).toMatchObject({ deploy: "done", health: "failed" });
		expect(result.sites[0]?.error).toMatchObject({
			code: "CREDENTIAL_UNSENDABLE",
			message: expect.stringContaining("the stored header CF-Access-Client-Id"),
		});
		expect(sent).toEqual([]);
	});
});

describe("provision on a platform without a session store or schedules", () => {
	const run = useConformancePlatform(localHarness({ sessionStore: false, schedule: false }));
	const commands = useCommands(run);

	it("skips both steps and still finishes the site", async () => {
		const result = await provision(run.fleet(), "bakery", commands.options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(statuses(result.sites[0]!)).toMatchObject({ sessions: "skipped", schedule: "skipped" });
		expect(run.observed.created.map((ref) => ref.kind)).not.toContain("sessionStore");
		expect((await run.inspect(run.fleet())).found.domain).toBeDefined();
	});
});

describe("provision with a provider that names its package", () => {
	const ADAPTER = "fleet-test-adapter";
	const run = useConformancePlatform(
		localHarness({ package: { name: ADAPTER, version: "2.1.0" } }),
	);
	const commands = useCommands(run);

	async function install(version: string): Promise<void> {
		const directory = join(run.root, "site", "node_modules", ADAPTER);
		await mkdir(directory, { recursive: true });
		await writeFile(join(directory, "package.json"), JSON.stringify({ name: ADAPTER, version }));
	}

	it("stops before any change when the project has another version of it installed", async () => {
		await install("2.0.0");

		await expect(provision(run.fleet(), "bakery", commands.options())).rejects.toMatchObject({
			code: "PROVIDER_VERSION_MISMATCH",
			message: expect.stringMatching(/fleet-test-adapter 2\.1\.0.*fleet-test-adapter 2\.0\.0/),
		});
		expect(run.observed.calls).toEqual([]);
	});

	it("stops when the project doesn't have it installed", async () => {
		await expect(provision(run.fleet(), "bakery", commands.options())).rejects.toMatchObject({
			code: "PROVIDER_VERSION_MISMATCH",
			message: expect.stringContaining("no fleet-test-adapter installed"),
		});
	});

	it("provisions when the project has the same version installed", async () => {
		await install("2.1.0");

		expect((await provision(run.fleet(), "bakery", commands.options())).sites[0]?.status).toBe(
			"done",
		);
	});
});
