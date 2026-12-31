import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import type {
	ContentActionCallbacks,
	Database,
	DatabaseDescriptor,
	DownloadResult,
	SandboxCommentModerateCallback,
	SandboxContentCreateCallback,
	SandboxEmailSendCallback,
	SandboxOptions,
	Storage,
	TaxonomyAccessWithWrite,
} from "emdash";
import {
	assertSiteWriteAllowed,
	createSandboxRouteError,
	dispatchPluginOperation,
	getSandboxRouteErrorDetails,
	resolvePluginEncryptionKeys,
	StorageSerializationError,
	type PluginMediaStorage,
	type PluginOperationArgs,
	type PluginOperationCaller,
	type PluginOperationContext,
	type PluginOperationHost,
} from "emdash/internal/plugins/host";
import type { PluginOperationName } from "emdash/internal/plugins/operations";
import type { Kysely } from "kysely";

export interface CloudflareHostEnv {
	DB?: D1Database;
	MEDIA?: R2Bucket;
	EMDASH_ENCRYPTION_KEY?: string;
}

export interface CloudflareHostCallbacks {
	contentCreate: () => SandboxContentCreateCallback | null;
	contentActions: () => ContentActionCallbacks | null;
	taxonomyWrite: () => TaxonomyAccessWithWrite | null;
	commentModerate: () => SandboxCommentModerateCallback | null;
	emailSend?: () => SandboxEmailSendCallback | null;
	httpFetch?: () => typeof globalThis.fetch | undefined;
	mediaStorage?: () => Pick<Storage, "download"> | null;
	cronReschedule?: () => void;
	now?: () => Date;
	/** Replaces the site write fence the host reads from the database. */
	beforeContentWrite?: SandboxOptions["beforeContentWrite"];
}

const CONTENT_WRITE_OPERATIONS = new Set<PluginOperationName>([
	"content/create",
	"content/update",
	"content/delete",
]);
const CONTENT_WRITE_ERROR_CODES = new Set([
	"CONFLICT",
	"DELETE_BLOCKED",
	"NOT_FOUND",
	"SAVE_REJECTED",
	"VALIDATION_ERROR",
]);
const CONTENT_ACTION_OPERATIONS = new Set<PluginOperationName>([
	"content/getVersioned",
	"content/publish",
	"content/unpublish",
	"content/schedule",
	"content/unschedule",
	"content/getTrashedVersioned",
	"content/restore",
]);
const CONTENT_ACTION_ERROR_CODE_REGEX = /^[A-Z][A-Z0-9_]*$/;

function r2MediaStorage(bucket: R2Bucket): PluginMediaStorage {
	return {
		download: async (key: string): Promise<DownloadResult> => {
			const object = await bucket.get(key);
			if (!object || !object.body) throw new Error(`File not found: ${key}`);
			return {
				// @ts-expect-error -- R2Object.body is typed as ReadableStream<any> but the runtime value is ReadableStream<Uint8Array>
				body: object.body,
				contentType: object.httpMetadata?.contentType || "application/octet-stream",
				size: object.size ?? 0,
			};
		},
		upload: async ({ key, body, contentType }) => {
			await bucket.put(key, body, { httpMetadata: { contentType } });
		},
		delete: async (key: string) => {
			await bucket.delete(key);
		},
	};
}

async function sendEmail(
	emailSend: (() => SandboxEmailSendCallback | null) | undefined,
	message: Parameters<SandboxEmailSendCallback>[0],
	pluginId: string,
): Promise<boolean> {
	const send = emailSend?.();
	if (send) {
		await send(message, pluginId);
		return true;
	}
	// The bridge can run in an isolate where the runtime has not started yet.
	const { withEmDashRuntime } = await import("emdash/middleware");
	let sent = false;
	await withEmDashRuntime(async () => {
		const started = emailSend?.();
		if (!started) return;
		await started(message, pluginId);
		sent = true;
	});
	return sent;
}

function batchDatabase(
	env: CloudflareHostEnv,
	database?: DatabaseDescriptor,
): D1Database | undefined {
	if (!database) return env.DB;
	if (database.entrypoint !== "@emdash-cms/cloudflare/db/d1") return undefined;
	const config = database.config;
	if (
		!config ||
		typeof config !== "object" ||
		!("binding" in config) ||
		typeof config.binding !== "string"
	)
		return undefined;
	const binding: unknown = Reflect.get(env, config.binding);
	if (
		!binding ||
		typeof binding !== "object" ||
		!("prepare" in binding) ||
		typeof binding.prepare !== "function" ||
		!("batch" in binding) ||
		typeof binding.batch !== "function"
	)
		return undefined;
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The configured D1 binding provides the native batch API.
	return binding as D1Database;
}

/** The operation host for a Worker with the configured database and an optional R2 media bucket. */
export function createCloudflareOperationContext(
	env: CloudflareHostEnv,
	plugin: PluginOperationCaller,
	callbacks: CloudflareHostCallbacks,
	db: Kysely<Database>,
	database?: DatabaseDescriptor,
): PluginOperationContext {
	const batchDb = batchDatabase(env, database);
	const siteStorage = env.MEDIA ? null : callbacks.mediaStorage?.();
	// Without a MEDIA binding, plugins may read media bytes through the site's
	// storage, but uploads and deletes need the binding.
	const mediaStorage: PluginMediaStorage | null = env.MEDIA
		? r2MediaStorage(env.MEDIA)
		: siteStorage
			? { download: (key) => siteStorage.download(key) }
			: null;
	const host: PluginOperationHost = {
		db,
		batch: batchDb
			? async (queries) => {
					await batchDb.batch(
						queries.map((query) => batchDb.prepare(query.sql).bind(...query.parameters)),
					);
				}
			: undefined,
		settingsEncryptionKeys: async () =>
			env.EMDASH_ENCRYPTION_KEY === undefined
				? undefined
				: resolvePluginEncryptionKeys({ EMDASH_ENCRYPTION_KEY: env.EMDASH_ENCRYPTION_KEY }),
		mediaStorage,
		missingMediaStorageMessage:
			'Media storage (R2) not configured. Add a MEDIA binding in cloudflare.config.ts (`MEDIA: bindings.r2({ name: "my-bucket" })`) or wrangler.jsonc.',
		httpFetch: callbacks.httpFetch,
		sendEmail: (message, pluginId) => sendEmail(callbacks.emailSend, message, pluginId),
		cronReschedule: () => callbacks.cronReschedule?.(),
		now: callbacks.now,
		beforeContentWrite: callbacks.beforeContentWrite ?? (() => assertSiteWriteAllowed(db)),
		contentCreate: callbacks.contentCreate,
		contentActions: callbacks.contentActions,
		taxonomyWrite: callbacks.taxonomyWrite,
		commentModerate: callbacks.commentModerate,
	};
	return { plugin, host };
}

function errorCode(error: unknown): unknown {
	return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * Run an operation and encode its failures the way Workers RPC callers
 * expect: errors that carry a code the plugin can act on come back as tagged
 * replies, because RPC keeps only an error's message.
 */
export async function runCloudflareOperation(
	name: PluginOperationName,
	args: PluginOperationArgs,
	context: PluginOperationContext,
): Promise<unknown> {
	try {
		return await dispatchPluginOperation(name, args, context);
	} catch (error) {
		const fenceError = getSandboxRouteErrorDetails(error);
		if (fenceError) throw createSandboxRouteError(fenceError.code);
		const code = errorCode(error);
		const message = error instanceof Error ? error.message : undefined;
		if (
			CONTENT_WRITE_OPERATIONS.has(name) &&
			typeof code === "string" &&
			CONTENT_WRITE_ERROR_CODES.has(code)
		) {
			return {
				__emdashContentCreateError: true,
				error: { code, message: message ?? "Content write failed" },
			};
		}
		if (
			CONTENT_ACTION_OPERATIONS.has(name) &&
			error instanceof Error &&
			typeof code === "string" &&
			CONTENT_ACTION_ERROR_CODE_REGEX.test(code)
		) {
			return { __emdashContentActionError: true, error: { code, message: error.message } };
		}
		if (name === "comments/setStatus") {
			const currentStatus =
				typeof error === "object" && error !== null && "currentStatus" in error
					? error.currentStatus
					: undefined;
			if (
				(code === "COMMENT_STATUS_CONFLICT" && typeof currentStatus === "string") ||
				code === "COMMENT_MODERATION_IN_PROGRESS" ||
				code === "COMMENT_STATUS_INVALID"
			) {
				return {
					__emdashCommentError: {
						code,
						message: message ?? "Comment moderation failed",
						...(typeof currentStatus === "string" ? { currentStatus } : {}),
					},
				};
			}
		}
		if (name === "storage/updateIf" && error instanceof StorageSerializationError) {
			return {
				__emdashStorageError: {
					name: "StorageSerializationError",
					code: "STORAGE_SERIALIZATION_FAILURE",
					retryable: true,
					...(error.sqlState === "40001" || error.sqlState === "40P01"
						? { sqlState: error.sqlState }
						: {}),
					message:
						"Storage write must be retried. Restart the transaction before retrying when using an explicit transaction.",
				},
			};
		}
		throw error;
	}
}
