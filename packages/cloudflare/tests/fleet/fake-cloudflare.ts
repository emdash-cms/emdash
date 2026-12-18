import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { CfRun, WranglerRun } from "../../src/fleet/provider.js";

export interface RecordedCall {
	method: string;
	path: string;
	query: Record<string, string>;
	body: unknown;
	authorization: string | null;
	contentType: string | null;
}

interface FakeWorker {
	bindings: Record<string, unknown>[];
	secrets: Set<string>;
	crons: string[];
	versions: string[];
	emdashVersion: string;
	/** A version that serves part of the traffic beside the latest one. */
	splitWith?: string;
	/** The Worker was last changed through the API, which stops `cf deploy` without `--force`. */
	changedByApi?: boolean;
}

/** The top-level fields of a Worker config that `cf` 1.1 reads; it refuses any other. */
const WORKER_CONFIG_FIELDS = new Set([
	"name",
	"compatibilityDate",
	"compatibilityFlags",
	"env",
	"exports",
	"triggers",
	"domains",
	"assets",
	"workersDev",
	"previewUrls",
	"limits",
	"placement",
	"observability",
	"logpush",
	"cache",
	"tailConsumers",
	"images",
	"access",
	"unsafe",
	"experimental",
	"manifest",
]);

function noSymlinks(dir: string): void {
	for (const entry of readdirSync(dir)) {
		const path = join(dir, entry);
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) throw new Error(`✘ Build Output contains a symbolic link: ${path}`);
		if (stat.isDirectory()) noSymlinks(path);
	}
}

interface FakeDomain {
	id: string;
	hostname: string;
	service: string;
	zone_id: string;
}

type Fault = (call: RecordedCall) => Response | undefined;

const READ_PATTERN = /^\s*(?:select|pragma|explain|with)\b/i;
const RETURNING_PATTERN = /\breturning\b/i;

function envelope(
	result: unknown,
	init: { status?: number; headers?: Record<string, string>; info?: Record<string, number> } = {},
) {
	return Response.json(
		{
			success: true,
			errors: [],
			messages: [],
			result,
			...(init.info ? { result_info: init.info } : {}),
		},
		{ status: init.status ?? 200, headers: init.headers },
	);
}

function failure(status: number, code: number, message: string, headers?: Record<string, string>) {
	return Response.json(
		{ success: false, errors: [{ code, message }], messages: [], result: null },
		{ status, headers },
	);
}

/**
 * An in-memory Cloudflare account behind `fetch`, with a stand-in for
 * `wrangler deploy` that acts on the same account. D1 queries run on real
 * SQLite databases.
 */
export class FakeCloudflare {
	readonly accountId = "0123456789abcdef0123456789abcdef";
	readonly token = "cf-token-5f1c9a7d2b3e4f60";
	readonly zones = [{ id: "zone-example-com", name: "example.com" }];
	readonly calls: RecordedCall[] = [];
	readonly wranglerRuns: (WranglerRun & {
		secretsFileMode?: number;
		secrets?: Record<string, string>;
	})[] = [];
	readonly cfRuns: (CfRun & {
		secretsFileMode?: number;
		secrets?: Record<string, string>;
		/** The Worker config `cf` read. */
		worker?: Record<string, any>;
	})[] = [];
	readonly databases = new Map<string, { name: string; db: DatabaseSync }>();
	readonly buckets = new Map<string, Map<string, Uint8Array>>();
	readonly namespaces = new Map<string, string>();
	readonly workers = new Map<string, FakeWorker>();
	readonly domains = new Map<string, FakeDomain>();
	/** How many Workers may have Cron Triggers. */
	cronTriggerLimit = Infinity;
	/** Added to every response, as the API's rate limit header. */
	ratelimitHeader: string | undefined;
	readonly #faults: Fault[] = [];

	/** The next call that `match` accepts gets `respond()` instead of the account's answer. */
	failNext(match: (call: RecordedCall) => boolean, respond: () => Response): void {
		let used = false;
		this.#faults.push((call) => {
			if (used || !match(call)) return undefined;
			used = true;
			return respond();
		});
	}

	rateLimitNext(match: (call: RecordedCall) => boolean, retryAfterSeconds: number): void {
		this.failNext(match, () =>
			failure(429, 971, "Please wait and consider throttling your request speed", {
				"retry-after": String(retryAfterSeconds),
			}),
		);
	}

	createDatabase(name: string): string {
		const uuid = randomUUID();
		this.databases.set(uuid, { name, db: new DatabaseSync(":memory:") });
		return uuid;
	}

	/** Makes the Worker's latest deployment split its traffic with an earlier version. */
	splitTraffic(name: string): void {
		const worker = this.workers.get(name);
		if (!worker) throw new Error(`${name} isn't deployed`);
		worker.splitWith = randomUUID();
	}

	changes(): RecordedCall[] {
		return this.calls.filter((call) => call.method !== "GET" && !call.path.endsWith("/query"));
	}

	close(): void {
		for (const { db } of this.databases.values()) db.close();
	}

	readonly fetch: typeof globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const bytes = new Uint8Array(await request.arrayBuffer());
		const isJson = request.headers.get("content-type")?.includes("json") === true;
		const call: RecordedCall = {
			method: request.method,
			path: decodeURIComponent(url.pathname.replace("/client/v4", "")),
			query: Object.fromEntries(url.searchParams),
			body: isJson && bytes.byteLength > 0 ? JSON.parse(new TextDecoder().decode(bytes)) : bytes,
			authorization: request.headers.get("authorization"),
			contentType: request.headers.get("content-type"),
		};
		this.calls.push(call);
		if (call.authorization !== `Bearer ${this.token}`) {
			return failure(403, 9109, "Invalid access token");
		}
		for (const fault of this.#faults) {
			const response = fault(call);
			if (response) return response;
		}
		const response = this.#route(call);
		if (this.ratelimitHeader) response.headers.set("ratelimit", this.ratelimitHeader);
		return response;
	};

	#route(call: RecordedCall): Response {
		const account = `/accounts/${this.accountId}`;
		const route = `${call.method} ${call.path}`;
		const rest = call.path.startsWith(account) ? call.path.slice(account.length) : call.path;
		const segments = rest.split("/").filter(Boolean);

		if (route === "GET /zones") return this.#page(call, this.zones);

		if (rest === "/workers/scripts" && call.method === "GET") {
			return envelope(Array.from(this.workers.keys(), (id) => ({ id })));
		}
		if (segments[0] === "workers" && segments[1] === "scripts" && segments[2]) {
			const name = segments[2];
			const worker = this.workers.get(name);
			if (call.method === "DELETE" && segments.length === 3) {
				if (!worker) return failure(404, 10007, "This Worker does not exist on your account.");
				this.workers.delete(name);
				for (const [id, domain] of this.domains) {
					if (domain.service === name) this.domains.delete(id);
				}
				return envelope(null);
			}
			if (!worker) return failure(404, 10007, "This Worker does not exist on your account.");
			if (segments[3] === "settings") return envelope({ bindings: worker.bindings });
			if (segments[3] === "secrets") {
				return envelope(
					Array.from(worker.secrets, (secret) => ({ name: secret, type: "secret_text" })),
				);
			}
			if (segments[3] === "deployments") {
				return envelope({
					deployments: worker.versions.toReversed().map((version, index) => ({
						id: randomUUID(),
						versions:
							index === 0 && worker.splitWith
								? [
										{ version_id: version, percentage: 50 },
										{ version_id: worker.splitWith, percentage: 50 },
									]
								: [{ version_id: version, percentage: 100 }],
					})),
				});
			}
			if (segments[3] === "schedules") {
				if (call.method === "PUT") {
					const crons = (Array.isArray(call.body) ? call.body : []).map(
						(schedule: { cron: string }) => schedule.cron,
					);
					const refused = this.#setCrons(name, crons);
					if (refused) return failure(400, 10072, refused);
					worker.changedByApi = true;
				}
				return envelope({ schedules: worker.crons.map((cron) => ({ cron })) });
			}
		}

		if (rest === "/workers/domains") {
			if (call.method === "GET") {
				const { hostname, service, zone_id } = call.query;
				return envelope(
					[...this.domains.values()].filter(
						(domain) =>
							(!hostname || domain.hostname === hostname) &&
							(!service || domain.service === service) &&
							(!zone_id || domain.zone_id === zone_id),
					),
				);
			}
			if (call.method === "PUT") {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's own request body
				const body = call.body as { hostname: string; service: string; zone_id: string };
				if (!this.workers.has(body.service)) {
					return failure(404, 100116, "Worker not found");
				}
				const attached = this.attachDomain(body.hostname, body.service, body.zone_id);
				this.workers.get(body.service)!.changedByApi = true;
				return envelope(attached);
			}
		}
		if (segments[0] === "workers" && segments[1] === "domains" && segments[2]) {
			if (call.method === "DELETE") {
				this.domains.delete(segments[2]);
				return new Response(null, { status: 204 });
			}
		}

		if (rest === "/d1/database") {
			if (call.method === "GET") {
				const filter = call.query.name ?? "";
				return this.#page(
					call,
					[...this.databases]
						.filter(([, database]) => database.name.includes(filter))
						.map(([uuid, database]) => ({ uuid, name: database.name, version: "production" })),
				);
			}
			if (call.method === "POST") {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's own request body
				const { name } = call.body as { name: string };
				if ([...this.databases.values()].some((database) => database.name === name)) {
					return failure(400, 7502, `A database with the name ${name} already exists`);
				}
				return envelope({ uuid: this.createDatabase(name), name, version: "production" });
			}
		}
		if (segments[0] === "d1" && segments[1] === "database" && segments[2]) {
			const database = this.databases.get(segments[2]);
			if (!database) return failure(404, 7404, "The database was not found");
			if (segments[3] === "query" && call.method === "POST") return this.#query(database.db, call);
			if (call.method === "GET") {
				return envelope({ uuid: segments[2], name: database.name, version: "production" });
			}
			if (call.method === "DELETE") {
				database.db.close();
				this.databases.delete(segments[2]);
				return envelope(null);
			}
		}

		if (rest === "/r2/buckets" && call.method === "POST") {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's own request body
			const { name } = call.body as { name: string };
			if (this.buckets.has(name)) {
				return failure(409, 10004, "The bucket you tried to create already exists");
			}
			this.buckets.set(name, new Map());
			return envelope({ name });
		}
		if (segments[0] === "r2" && segments[1] === "buckets" && segments[2]) {
			const bucket = this.buckets.get(segments[2]);
			if (!bucket) return failure(404, 10006, "The specified bucket does not exist.");
			if (segments.length === 3) {
				if (call.method === "GET") return envelope({ name: segments[2] });
				if (call.method === "DELETE") {
					if (bucket.size > 0)
						return failure(409, 10008, "The bucket you tried to delete is not empty.");
					this.buckets.delete(segments[2]);
					return envelope({});
				}
			}
			if (segments[3] === "objects") {
				const key = segments.slice(4).join("/");
				if (!key && call.method === "GET") {
					const prefix = call.query.prefix ?? "";
					return envelope(
						[...bucket]
							.filter(([name]) => name.startsWith(prefix))
							.slice(0, Number(call.query.per_page ?? 100))
							.map(([name, bytes]) => ({ key: name, size: bytes.byteLength })),
					);
				}
				if (key && call.method === "PUT") {
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an upload's body is bytes
					bucket.set(key, call.body as Uint8Array);
					return envelope({ key });
				}
				if (key && call.method === "DELETE") {
					bucket.delete(key);
					return envelope({ key });
				}
			}
		}

		if (rest === "/storage/kv/namespaces") {
			if (call.method === "GET") {
				return this.#page(
					call,
					Array.from(this.namespaces, ([id, title]) => ({ id, title })),
				);
			}
			if (call.method === "POST") {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the provider's own request body
				const { title } = call.body as { title: string };
				if ([...this.namespaces.values()].includes(title)) {
					return failure(400, 10014, "a namespace with this account ID and title already exists");
				}
				const id = randomUUID().replaceAll("-", "");
				this.namespaces.set(id, title);
				return envelope({ id, title });
			}
		}
		if (segments[0] === "storage" && segments[2] === "namespaces" && segments[3]) {
			if (call.method === "DELETE") {
				this.namespaces.delete(segments[3]);
				return envelope({});
			}
		}

		return failure(404, 7003, `No route for ${route}`);
	}

	#page(call: RecordedCall, items: unknown[]): Response {
		const perPage = Number(call.query.per_page ?? 20);
		const page = Number(call.query.page ?? 1);
		const result = items.slice((page - 1) * perPage, page * perPage);
		return envelope(result, {
			info: { page, per_page: perPage, count: result.length, total_count: items.length },
		});
	}

	#query(db: DatabaseSync, call: RecordedCall): Response {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the D1 dialect's request body
		const { sql, params } = call.body as { sql: string; params: unknown[] };
		const values = params.map((value) => (Array.isArray(value) ? new Uint8Array(value) : value));
		try {
			const statement = db.prepare(sql);
			const reads = READ_PATTERN.test(sql) || RETURNING_PATTERN.test(sql);
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON values and bytes are what SQLite binds
			const bound = values as (string | number | null | Uint8Array)[];
			const rows = reads ? statement.all(...bound) : [];
			const written = reads ? { changes: 0, lastInsertRowid: 0 } : statement.run(...bound);
			return envelope([
				{
					success: true,
					results: rows.map((row) =>
						Object.fromEntries(
							Object.entries(row).map(([column, value]) => [
								column,
								value instanceof Uint8Array ? [...value] : value,
							]),
						),
					),
					meta: {
						changed_db: !reads,
						changes: Number(written.changes),
						last_row_id: Number(written.lastInsertRowid),
						duration: 0.1,
						rows_read: rows.length,
						rows_written: Number(written.changes),
						size_after: 4096,
					},
				},
			]);
		} catch (error) {
			return failure(
				400,
				7500,
				`${error instanceof Error ? error.message : String(error)}: SQLITE_ERROR`,
			);
		}
	}

	#setCrons(name: string, crons: string[]): string | undefined {
		const worker = this.workers.get(name)!;
		const others = [...this.workers].filter(
			([other, candidate]) => other !== name && candidate.crons.length > 0,
		).length;
		if (crons.length > 0 && others >= this.cronTriggerLimit) {
			return "You have exceeded the maximum number of Cron Triggers for this account.";
		}
		worker.crons = crons;
		return undefined;
	}

	attachDomain(hostname: string, service: string, zoneId: string): FakeDomain {
		const existing = [...this.domains.values()].find((domain) => domain.hostname === hostname);
		const domain = { id: existing?.id ?? randomUUID(), hostname, service, zone_id: zoneId };
		this.domains.set(domain.id, domain);
		return domain;
	}

	/** Stands in for the project's Wrangler: `deploy --config <path> [--secrets-file <path>]`. */
	readonly runWrangler = async ({ signal: _signal, ...run }: WranglerRun): Promise<string> => {
		const option = (name: string) => {
			const index = run.args.indexOf(name);
			return index === -1 ? undefined : run.args[index + 1];
		};
		const secretsPath = option("--secrets-file");
		const secrets: Record<string, string> = secretsPath
			? JSON.parse(readFileSync(secretsPath, "utf8"))
			: {};
		this.wranglerRuns.push({
			...run,
			...(secretsPath ? { secretsFileMode: statSync(secretsPath).mode & 0o777, secrets } : {}),
		});
		if (run.env.CLOUDFLARE_API_TOKEN !== this.token) {
			throw new Error("Authentication error [code: 10000]");
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the config the provider wrote
		const config = JSON.parse(readFileSync(option("--config")!, "utf8")) as Record<string, any>;
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture's manifest
		const manifest = JSON.parse(
			readFileSync(join(run.cwd, ".emdash", "migrations.json"), "utf8"),
		) as { emdashVersion: string };

		const name: string = config.name;
		const worker: FakeWorker = this.workers.get(name) ?? {
			bindings: [],
			secrets: new Set(),
			crons: [],
			versions: [],
			emdashVersion: manifest.emdashVersion,
		};
		const created = !this.workers.has(name);
		this.workers.set(name, worker);
		const refused = this.#setCrons(name, config.triggers?.crons ?? []);
		if (refused) {
			if (created) this.workers.delete(name);
			throw new Error(
				`✘ [ERROR] A request to the Cloudflare API failed.\n\n  ${refused} [code: 10072]`,
			);
		}
		worker.emdashVersion = manifest.emdashVersion;
		worker.bindings = [
			...(config.d1_databases ?? []).map((binding: any) => ({
				type: "d1",
				name: binding.binding,
				database_id: binding.database_id,
			})),
			...(config.r2_buckets ?? []).map((binding: any) => ({
				type: "r2_bucket",
				name: binding.binding,
				bucket_name: binding.bucket_name,
			})),
			...(config.kv_namespaces ?? []).map((binding: any) => ({
				type: "kv_namespace",
				name: binding.binding,
				namespace_id: binding.id,
			})),
		];
		for (const secret of Object.keys(secrets)) worker.secrets.add(secret);
		for (const route of config.routes ?? []) {
			if (route.custom_domain) this.attachDomain(route.pattern, name, this.zones[0]!.id);
		}
		const version = randomUUID();
		worker.versions.push(version);
		return `Uploaded ${name}\nCurrent Version ID: ${version}`;
	};

	/** A stand-in for `cf deploy --prebuilt`, reading the Build Output in its working directory. */
	readonly runCf = async ({ signal: _signal, ...run }: CfRun): Promise<string> => {
		const option = (name: string) => {
			const at = run.args.indexOf(name);
			return at === -1 ? undefined : run.args[at + 1];
		};
		const secretsPath = option("--secrets-file");
		const secrets: Record<string, string> = secretsPath
			? JSON.parse(readFileSync(secretsPath, "utf8"))
			: {};
		const record: (typeof this.cfRuns)[number] = {
			...run,
			...(secretsPath ? { secretsFileMode: statSync(secretsPath).mode & 0o777, secrets } : {}),
		};
		this.cfRuns.push(record);
		const fail = (message: string): never => {
			throw new Error(`┌ Error\n│ ${message}\n└`);
		};
		if (run.args[0] !== "deploy" || !run.args.includes("--prebuilt")) fail("not a prebuilt deploy");
		if (run.env.CLOUDFLARE_API_TOKEN !== this.token) fail("Authentication error [code: 10000]");
		if (run.env.CLOUDFLARE_ACCOUNT_ID !== this.accountId) fail("No account selected");

		const output = join(run.cwd, ".cloudflare", "output");
		if (!existsSync(output)) fail(`No Build Output in ${run.cwd}`);
		noSymlinks(output);
		JSON.parse(readFileSync(join(output, "v1", "config.json"), "utf8"));
		const workerDir = join(output, "v1", "workers", "default");
		if (!existsSync(join(workerDir, "bundle"))) fail("The Worker has no bundle");
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the config the provider wrote
		const config = JSON.parse(
			readFileSync(join(workerDir, "worker.config.json"), "utf8"),
		) as Record<string, any>;
		record.worker = config;
		const unknown = Object.keys(config).filter((field) => !WORKER_CONFIG_FIELDS.has(field));
		if (unknown.length > 0) {
			fail(`worker.config.json contains fields this reader doesn't support: ${unknown.join(", ")}`);
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture's manifest
		const manifest = JSON.parse(
			readFileSync(join(run.projectDir, ".emdash", "migrations.json"), "utf8"),
		) as { emdashVersion: string };

		const name: string = config.name;
		const existing = this.workers.get(name);
		if (existing && !run.args.includes("--force")) {
			if (existing.splitWith) fail("A non-interactive deploy requires explicit approval.");
			if (existing.changedByApi) fail(`${name} was last changed through the API.`);
		}
		const bindings: Record<string, unknown>[] = [];
		for (const [binding, entry] of Object.entries<Record<string, any>>(config.env ?? {})) {
			if (entry.type === "d1") {
				if (!entry.id) fail(`${binding} has no resource identifier`);
				if (!this.databases.has(entry.id)) fail(`The database ${entry.id} was not found`);
				bindings.push({ type: "d1", name: binding, database_id: entry.id });
			} else if (entry.type === "kv") {
				if (!entry.id) fail(`${binding} has no resource identifier`);
				bindings.push({ type: "kv_namespace", name: binding, namespace_id: entry.id });
			} else if (entry.type === "r2") {
				if (!this.buckets.has(entry.name)) fail(`The bucket ${entry.name} does not exist`);
				bindings.push({ type: "r2_bucket", name: binding, bucket_name: entry.name });
			} else if (entry.type === "durable-object") {
				bindings.push({
					type: "durable_object_namespace",
					name: binding,
					class_name: entry.exportName,
					script_name: entry.worker,
				});
			} else if (entry.type === "version-metadata") {
				bindings.push({ type: "version_metadata", name: binding });
			}
		}

		const worker: FakeWorker = existing ?? {
			bindings: [],
			secrets: new Set(),
			crons: [],
			versions: [],
			emdashVersion: manifest.emdashVersion,
		};
		const created = !existing;
		this.workers.set(name, worker);
		const crons = (config.triggers ?? [])
			.filter((trigger: { type: string }) => trigger.type === "scheduled")
			.map((trigger: { schedule: string }) => trigger.schedule);
		const refused = crons.length > 0 ? this.#setCrons(name, crons) : undefined;
		if (refused) {
			if (created) this.workers.delete(name);
			fail(`A request to the Cloudflare API failed. ${refused} [code: 10072]`);
		}
		worker.emdashVersion = manifest.emdashVersion;
		worker.bindings = bindings;
		worker.splitWith = undefined;
		worker.changedByApi = false;
		for (const secret of Object.keys(secrets)) worker.secrets.add(secret);
		for (const domain of config.domains ?? []) {
			this.attachDomain(
				typeof domain === "string" ? domain : domain.hostname,
				name,
				this.zones[0]!.id,
			);
		}
		const version = randomUUID();
		worker.versions.push(version);
		return `┌ Deployed ${name}\n│ Current Version ID: ${version}\n└`;
	};

	/** Answers a site's health route once its Worker is deployed and its domain attached. */
	readonly siteFetch: typeof globalThis.fetch = async (input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		const domain = [...this.domains.values()].find(
			(candidate) => candidate.hostname === url.hostname,
		);
		const worker = domain ? this.workers.get(domain.service) : undefined;
		if (!worker || url.pathname !== "/_emdash/api/health") {
			return Response.json({ success: false }, { status: 404 });
		}
		return Response.json({
			success: true,
			data: {
				product: "emdash",
				version: worker.emdashVersion,
				deploymentId: worker.versions.at(-1),
			},
		});
	};
}
