/**
 * Bridge Handler
 *
 * Handles bridge calls from sandboxed plugin workers.
 * Used in two contexts:
 * - Dev mode: as a miniflare outboundService function (Request -> Response)
 * - Production: called from the backing service HTTP handler
 *
 * Each handler is scoped to a specific plugin with its capabilities. It reads
 * the operation name and arguments from the HTTP request and runs the
 * operation through core's shared plugin operation dispatcher, which also
 * serves the Cloudflare bridge. This file holds only the HTTP encoding and
 * the Node.js host.
 */

import { Buffer } from "node:buffer";

import {
	createPluginSecretRedactor,
	createSandboxRouteErrorEnvelope,
	normalizePluginCapabilities,
	PLUGIN_HTTP_MAX_REQUEST_BYTES,
	StorageSerializationError,
} from "emdash";
import type {
	ContentActionCallbacks,
	Database,
	I18nConfig,
	PluginSecretRedactor,
	SandboxCommentModerateCallback,
	SandboxContentCreateCallback,
	SandboxEmailSendCallback,
	SettingField,
	SiteInfo,
	TaxonomyAccessWithWrite,
} from "emdash";
import { dispatchPluginOperation, type PluginOperationContext } from "emdash/internal/plugins/host";
import {
	isPluginOperation,
	requirePluginOperationCapability,
} from "emdash/internal/plugins/operations";
import type { Kysely } from "kysely";

const CONTENT_CREATE_ERROR_CODES = new Set([
	"CONFLICT",
	"DELETE_BLOCKED",
	"NOT_FOUND",
	"SAVE_REJECTED",
	"VALIDATION_ERROR",
]);

function contentCreateErrorDetails(error: unknown): { code: string; message: string } | null {
	if (!(error instanceof Error) || !isRecord(error)) return null;
	const code = error.code;
	return typeof code === "string" && CONTENT_CREATE_ERROR_CODES.has(code)
		? { code, message: error.message }
		: null;
}

const CONTENT_ACTION_ERROR_CODE_REGEX = /^[A-Z][A-Z0-9_]*$/;
const CONTENT_ACTION_METHODS = new Set([
	"content/getVersioned",
	"content/publish",
	"content/unpublish",
	"content/schedule",
	"content/unschedule",
	"content/getTrashedVersioned",
	"content/restore",
]);

/** Minimal storage interface for sandboxed media operations. */
export interface BridgeStorage {
	upload(options: { key: string; body: Uint8Array; contentType: string }): Promise<unknown>;
	download(key: string): Promise<{
		body: ReadableStream<Uint8Array>;
		contentType: string;
		size: number;
	}>;
	delete(key: string): Promise<unknown>;
}

/** Per-collection storage config (matches manifest.storage entries) */
export interface BridgeStorageCollectionConfig {
	indexes?: Array<string | string[]>;
	uniqueIndexes?: Array<string | string[]>;
}

export interface BridgeHandlerOptions {
	pluginId: string;
	version: string;
	capabilities: string[];
	allowedHosts: string[];
	/** Storage collection names declared by the plugin */
	storageCollections: string[];
	/** Full storage config (with indexes) for proper query/count delegation */
	storageConfig?: Record<string, BridgeStorageCollectionConfig>;
	settingsSchema?: Record<string, SettingField>;
	secretRedactor?: PluginSecretRedactor;
	i18nConfig?: I18nConfig | null;
	siteInfo?: SiteInfo;
	basePath?: string;
	db: Kysely<Database>;
	/**
	 * Called immediately before a content write; it throws to refuse the
	 * write. When it returns a function, that function is called once the
	 * write has succeeded.
	 */
	beforeContentWrite?: () => Promise<void | (() => Promise<void>)>;
	contentCreate?: SandboxContentCreateCallback;
	contentCreateProvider?: () => SandboxContentCreateCallback | null;
	taxonomyWrite?: TaxonomyAccessWithWrite;
	contentActions?: () => ContentActionCallbacks | null;
	emailSend: () => SandboxEmailSendCallback | null;
	commentModerate?: () => SandboxCommentModerateCallback | null;
	cronReschedule?: () => void;
	now?: () => Date;
	httpFetch?: typeof globalThis.fetch;
	/** Storage for media uploads. Optional; media/upload throws if not provided. */
	storage?: BridgeStorage | null;
}

function bridgeJsonReplacer(_key: string, value: unknown): unknown {
	if (value instanceof Uint8Array) {
		return { __emdashBytes: Buffer.from(value).toString("base64") };
	}
	if (value && typeof value === "object" && !Array.isArray(value)) {
		const keys = Object.keys(value);
		if (keys.length === 1 && (keys[0] === "__emdashBytes" || keys[0] === "__emdashEscapedObject")) {
			return { __emdashEscapedObject: Object.entries(value) };
		}
	}
	return value;
}

function operationContext(opts: BridgeHandlerOptions): PluginOperationContext {
	return {
		plugin: {
			pluginId: opts.pluginId,
			capabilities: opts.capabilities,
			allowedHosts: opts.allowedHosts,
			storageCollections: opts.storageCollections,
			storageConfig: opts.storageConfig,
			settingsSchema: opts.settingsSchema,
			secretRedactor: opts.secretRedactor ?? createPluginSecretRedactor(),
			i18nConfig: opts.i18nConfig,
			siteInfo: opts.siteInfo,
			basePath: opts.basePath,
		},
		host: {
			db: opts.db,
			mediaStorage: opts.storage ?? null,
			missingMediaStorageMessage:
				"Media storage is not configured. Cannot upload files without a storage adapter.",
			httpFetch: () => opts.httpFetch,
			sendEmail: async (message, pluginId) => {
				const send = opts.emailSend();
				if (!send) return false;
				await send(message, pluginId);
				return true;
			},
			cronReschedule: opts.cronReschedule,
			now: opts.now,
			beforeContentWrite: opts.beforeContentWrite,
			contentCreate: () => opts.contentCreateProvider?.() ?? opts.contentCreate ?? null,
			contentActions: () => opts.contentActions?.() ?? null,
			taxonomyWrite: () => opts.taxonomyWrite ?? null,
			commentModerate: () => opts.commentModerate?.() ?? null,
		},
	};
}

/**
 * Create a bridge handler function scoped to a specific plugin.
 * Returns an async function that takes a Request and returns a Response.
 */
export function createBridgeHandler(
	opts: BridgeHandlerOptions,
): (request: Request) => Promise<Response> {
	const context = operationContext({
		...opts,
		capabilities: normalizePluginCapabilities(opts.capabilities),
	});
	return async (request: Request): Promise<Response> => {
		let method = "";
		try {
			const url = new URL(request.url);
			method = url.pathname.slice(1);

			let body: Record<string, unknown> = {};
			if (request.method === "POST") {
				const text = await request.text();
				if (text) {
					const parsed: unknown = JSON.parse(text);
					if (!isRecord(parsed)) {
						throw new Error("Bridge request body must be a JSON object");
					}
					body = parsed;
				}
			}

			const result = await dispatch(context, method, body);
			return new Response(JSON.stringify({ result }, bridgeJsonReplacer), {
				headers: { "Content-Type": "application/json" },
			});
		} catch (error) {
			if (typeof error === "object" && error !== null && "code" in error) {
				const code = error.code;
				const currentStatus = "currentStatus" in error ? error.currentStatus : undefined;
				if (
					(code === "COMMENT_STATUS_CONFLICT" && typeof currentStatus === "string") ||
					code === "COMMENT_MODERATION_IN_PROGRESS" ||
					code === "COMMENT_STATUS_INVALID"
				) {
					return Response.json(
						{
							error: {
								code,
								message: error instanceof Error ? error.message : "Comment moderation failed",
								...(typeof currentStatus === "string" ? { currentStatus } : {}),
							},
						},
						{ status: 409 },
					);
				}
			}
			const sandboxRouteError = createSandboxRouteErrorEnvelope(error);
			if (sandboxRouteError) {
				return Response.json(
					{ error: sandboxRouteError.error },
					{ status: sandboxRouteError.error.status },
				);
			}
			if (error instanceof StorageSerializationError) {
				return Response.json(
					{
						error: {
							name: "StorageSerializationError",
							code: "STORAGE_SERIALIZATION_FAILURE",
							retryable: true,
							...(error.sqlState === "40001" || error.sqlState === "40P01"
								? { sqlState: error.sqlState }
								: {}),
							message:
								"Storage write must be retried. Restart the transaction before retrying when using an explicit transaction.",
						},
					},
					{ status: 503 },
				);
			}
			const contentCreateError = CONTENT_ACTION_METHODS.has(method)
				? null
				: contentCreateErrorDetails(error);
			if (contentCreateError) {
				const status =
					contentCreateError.code === "NOT_FOUND"
						? 404
						: contentCreateError.code === "CONFLICT"
							? 409
							: 400;
				return Response.json(
					{ error: { name: contentCreateError.code, ...contentCreateError } },
					{ status },
				);
			}
			if (
				CONTENT_ACTION_METHODS.has(method) &&
				error instanceof Error &&
				"code" in error &&
				typeof error.code === "string" &&
				CONTENT_ACTION_ERROR_CODE_REGEX.test(error.code)
			) {
				return Response.json({
					result: {
						__emdashContentActionError: true,
						error: { code: error.code, message: error.message },
					},
				});
			}
			const message = error instanceof Error ? error.message : "Internal error";
			return new Response(JSON.stringify({ error: message }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			});
		}
	};
}

// ── Dispatch ─────────────────────────────────────────────────────────────

async function dispatch(
	context: PluginOperationContext,
	method: string,
	body: Record<string, unknown>,
): Promise<unknown> {
	// All outbound fetch() from sandboxed plugins is routed to the backing
	// service via workerd's globalOutbound config. A plugin that calls plain
	// fetch() instead of ctx.http.fetch() lands here with an unknown method:
	// plugins reach the network only through the http/fetch operation.
	if (!isPluginOperation(method)) throw new Error(`Unknown bridge method: ${method}`);
	// Checked before decoding arguments, so a refused call is reported as such.
	requirePluginOperationCapability(method, context.plugin.capabilities);

	switch (method) {
		case "media/upload": {
			const { encoding: _encoding, ...args } = body;
			return dispatchPluginOperation(method, { ...args, bytes: decodeMediaBytes(body) }, context);
		}
		case "http/fetch":
			return dispatchPluginOperation(
				method,
				{ ...body, init: unmarshalRequestInit(parseMarshaledRequestInit(body.init)) },
				context,
			);
		case "media/readBytes": {
			const result = await dispatchPluginOperation(method, body, context);
			if (!isRecord(result) || !(result.bytes instanceof Uint8Array)) return result;
			return {
				...result,
				bytes: Buffer.from(result.bytes).toString("base64"),
				encoding: "base64",
			};
		}
		case "storage/getMany": {
			// [id, data] pairs rather than a plain object, so special property
			// names like "__proto__" survive transport. The wrapper rebuilds a Map.
			const result = await dispatchPluginOperation(method, body, context);
			return result instanceof Map ? [...result.entries()] : result;
		}
		default: {
			const result = await dispatchPluginOperation(method, body, context);
			return result === undefined ? null : result;
		}
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNumberArray(value: unknown): value is number[] {
	return Array.isArray(value) && value.every((v) => typeof v === "number");
}

function decodeMediaBytes(body: Record<string, unknown>): Uint8Array {
	const bytes = body.bytes;
	if (typeof bytes !== "string" && !isNumberArray(bytes)) {
		throw new Error("Parameter bytes must be a string or array of numbers");
	}
	if (body.encoding === "base64" && typeof bytes === "string") {
		const binary = atob(bytes);
		const byteArray = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) byteArray[i] = binary.charCodeAt(i);
		return byteArray;
	}
	if (Array.isArray(bytes)) return new Uint8Array(bytes);
	throw new Error("media/upload: bytes must be a base64-encoded string or an array of bytes");
}

// ── HTTP request encoding ────────────────────────────────────────────────

const BASE64_BODY_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/** Marshaled RequestInit shape sent over the bridge from the wrapper. */
interface MarshaledRequestInit {
	method?: string;
	redirect?: RequestRedirect;
	/** List of [name, value] pairs to preserve multi-value headers */
	headers?: Array<[string, string]>;
	bodyType?: "base64";
	body?: string;
}

function isMarshaledHeaders(value: unknown): value is Array<[string, string]> {
	return (
		Array.isArray(value) &&
		value.every(
			(entry) =>
				Array.isArray(entry) &&
				entry.length === 2 &&
				typeof entry[0] === "string" &&
				typeof entry[1] === "string",
		)
	);
}

function parseMarshaledRequestInit(value: unknown): MarshaledRequestInit | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) {
		throw new Error("http/fetch: init must be an object");
	}
	const out: MarshaledRequestInit = {};
	if (value.method !== undefined) {
		if (typeof value.method !== "string")
			throw new Error("http/fetch: init.method must be a string");
		out.method = value.method;
	}
	if (value.redirect !== undefined) {
		const r = value.redirect;
		if (r !== "follow" && r !== "error" && r !== "manual") {
			throw new Error('http/fetch: init.redirect must be "follow", "error", or "manual"');
		}
		out.redirect = r;
	}
	if (value.headers !== undefined) {
		if (!isMarshaledHeaders(value.headers)) {
			throw new Error("http/fetch: init.headers must be an array of [name, value] pairs");
		}
		out.headers = value.headers;
	}
	if (value.bodyType !== undefined) {
		if (value.bodyType !== "base64") {
			throw new Error('http/fetch: init.bodyType must be "base64"');
		}
		out.bodyType = value.bodyType;
	}
	if (value.body !== undefined) {
		if (typeof value.body !== "string") {
			throw new Error("http/fetch: base64 body must be a string");
		}
		out.body = value.body;
	}
	if ((out.bodyType === undefined) !== (out.body === undefined)) {
		throw new Error("http/fetch: init.bodyType and init.body must be present together");
	}
	return out;
}

/** Reverse the wrapper's marshalRequestInit() into the operation's request options. */
function unmarshalRequestInit(marshaled: MarshaledRequestInit | undefined) {
	if (!marshaled) return undefined;
	const init: {
		method?: string;
		redirect?: RequestRedirect;
		headers?: Array<[string, string]>;
		body?: Uint8Array;
	} = {};
	if (marshaled.method) init.method = marshaled.method;
	if (marshaled.redirect) init.redirect = marshaled.redirect;
	if (marshaled.headers) init.headers = marshaled.headers;
	if (marshaled.bodyType === "base64" && marshaled.body !== undefined) {
		if (marshaled.body.length % 4 !== 0 || !BASE64_BODY_PATTERN.test(marshaled.body)) {
			throw new Error("http/fetch: body is not valid base64");
		}
		const padding = marshaled.body.endsWith("==") ? 2 : marshaled.body.endsWith("=") ? 1 : 0;
		const decodedLength = (marshaled.body.length / 4) * 3 - padding;
		if (decodedLength > PLUGIN_HTTP_MAX_REQUEST_BYTES) {
			throw new Error(
				`Plugin HTTP request body exceeds the ${PLUGIN_HTTP_MAX_REQUEST_BYTES} byte limit`,
			);
		}
		init.body = new Uint8Array(Buffer.from(marshaled.body, "base64"));
	}
	return init;
}
