import { ulid } from "ulidx";

import {
	assertPluginHttpHostAllowed,
	createHttpAccess,
	createMediaAccess,
	createUnrestrictedHttpAccess,
} from "../../context.js";
import { CronAccessImpl } from "../../cron.js";
import { PLUGIN_HTTP_MAX_REQUEST_BYTES, pluginHttpResponseToWire } from "../../http-wire.js";
import {
	parsePluginMediaMetadataPatch,
	readPluginMediaBytes,
	updatePluginMediaMetadata,
} from "../../media.js";
import {
	invocationIdOf,
	isRecord,
	optionalRecord,
	optionalString,
	requireEmailMessage,
	requireLogLevel,
	requireString,
} from "./args.js";
import type { PluginOperationArgs, PluginOperationHandler } from "./types.js";

const ALLOWED_MIME_PREFIXES = ["image/", "video/", "audio/", "application/pdf"];
const FILE_EXT_RE = /^\.[a-z0-9]{1,10}$/i;

function requireBytes(args: PluginOperationArgs, key: string): Uint8Array {
	const value = args[key];
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	throw new Error("media/upload: bytes must be a base64-encoded string or an array of bytes");
}

function isHeaderPairs(value: unknown): value is Array<[string, string]> {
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

/** The request options a plugin sent, as a `RequestInit` with a buffered body. */
function requestInit(value: unknown): RequestInit | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isRecord(value)) throw new Error("http/fetch: init must be an object");
	const init: RequestInit = {};
	if (value.method !== undefined) {
		if (typeof value.method !== "string")
			throw new Error("http/fetch: init.method must be a string");
		init.method = value.method;
	}
	if (value.redirect !== undefined) {
		const redirect = value.redirect;
		if (redirect !== "follow" && redirect !== "error" && redirect !== "manual") {
			throw new Error('http/fetch: init.redirect must be "follow", "error", or "manual"');
		}
		init.redirect = redirect;
	}
	if (value.headers !== undefined) {
		if (!isHeaderPairs(value.headers)) {
			throw new Error("http/fetch: init.headers must be an array of [name, value] pairs");
		}
		if (value.headers.length > 0) {
			const headers = new Headers();
			for (const [name, headerValue] of value.headers) headers.append(name, headerValue);
			init.headers = headers;
		}
	}
	if (value.body !== undefined) {
		const body = value.body;
		const bytes =
			body instanceof Uint8Array
				? body
				: body instanceof ArrayBuffer
					? new Uint8Array(body)
					: ArrayBuffer.isView(body)
						? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
						: null;
		if (!bytes) throw new Error("http/fetch: init.body must be bytes");
		if (bytes.byteLength > PLUGIN_HTTP_MAX_REQUEST_BYTES) {
			throw new Error(
				`Plugin HTTP request body exceeds the ${PLUGIN_HTTP_MAX_REQUEST_BYTES} byte limit`,
			);
		}
		init.body = new Uint8Array(bytes);
	}
	return init;
}

export const platformHandlers = {
	"media/get": (args, { host }) => createMediaAccess(host.db).get(requireString(args, "id")),
	"media/list": (args, { host }) =>
		createMediaAccess(host.db).list({
			limit: typeof args.limit === "number" ? args.limit : undefined,
			cursor: optionalString(args, "cursor"),
			mimeType: optionalString(args, "mimeType"),
		}),
	"media/readBytes": (args, { host }) => {
		const maxBytes = args.maxBytes;
		if (maxBytes !== undefined && typeof maxBytes !== "number") {
			throw new TypeError("media/readBytes: maxBytes must be a number");
		}
		return readPluginMediaBytes(
			host.db,
			host.mediaStorage ?? undefined,
			requireString(args, "id"),
			{
				maxBytes,
			},
		);
	},
	"media/updateMetadata": (args, { host }) =>
		updatePluginMediaMetadata(
			host.db,
			requireString(args, "id"),
			parsePluginMediaMetadataPatch(args.patch),
		),
	"media/upload": async (args, { host }) => {
		const filename = requireString(args, "filename");
		const contentType = requireString(args, "contentType");
		const bytes = requireBytes(args, "bytes");
		const storage = host.mediaStorage;
		if (!storage?.upload) throw new Error(host.missingMediaStorageMessage);
		if (!ALLOWED_MIME_PREFIXES.some((prefix) => contentType.startsWith(prefix))) {
			throw new Error(
				`Unsupported content type: ${contentType}. Allowed: image/*, video/*, audio/*, application/pdf`,
			);
		}
		const mediaId = ulid();
		const basename = filename.includes("/")
			? filename.slice(filename.lastIndexOf("/") + 1)
			: filename;
		const rawExt = basename.includes(".") ? basename.slice(basename.lastIndexOf(".")) : "";
		const storageKey = `${mediaId}${FILE_EXT_RE.test(rawExt) ? rawExt : ""}`;

		// The object goes first so a failed insert leaves no row without a file;
		// the object is removed again when the insert fails.
		await storage.upload({ key: storageKey, body: bytes, contentType });
		try {
			await host.db
				.insertInto("media")
				.values({
					id: mediaId,
					filename,
					mime_type: contentType,
					size: bytes.byteLength,
					storage_key: storageKey,
					status: "ready",
					created_at: new Date().toISOString(),
				})
				.execute();
		} catch (error) {
			try {
				await storage.delete?.(storageKey);
			} catch (cleanupError) {
				console.warn(
					`[plugin-bridge] media/upload: failed to remove ${storageKey} after the insert failed`,
					cleanupError,
				);
			}
			throw error;
		}
		return { mediaId, storageKey, url: `/_emdash/api/media/file/${storageKey}` };
	},
	"media/delete": async (args, { plugin, host }) => {
		const id = requireString(args, "id");
		const row = await host.db
			.selectFrom("media")
			.where("id", "=", id)
			.select(["storage_key", "mime_type"])
			.executeTakeFirst();
		if (!row) return false;
		const media = { storageKey: row.storage_key, mimeType: row.mime_type };
		const result = await host.db.deleteFrom("media").where("id", "=", id).executeTakeFirst();
		const storage = host.mediaStorage;
		if (storage?.delete && media.storageKey) {
			let storageDeleted = false;
			try {
				await storage.delete(media.storageKey);
				storageDeleted = true;
			} catch (error) {
				console.warn(`[plugin-bridge] Failed to delete storage object ${media.storageKey}:`, error);
			}
			if (storageDeleted) {
				// Loaded lazily to keep the image endpoint out of the Worker's startup modules.
				const { isRouteCachedMedia } = await import("../../../media/image-endpoint.js");
				if (isRouteCachedMedia(media.storageKey, media.mimeType)) {
					await host
						.contentActions()
						?.invalidateMedia?.(plugin.pluginId, media.storageKey, invocationIdOf(args, plugin));
				}
			}
		}
		return BigInt(result.numDeletedRows) > 0n;
	},

	"http/fetch": async (args, { plugin, host }) => {
		const url = requireString(args, "url");
		const unrestricted = plugin.capabilities.includes("network:request:unrestricted");
		if (!unrestricted) assertPluginHttpHostAllowed(plugin.pluginId, plugin.allowedHosts, url);
		const init = requestInit(args.init);
		const fetchImpl = host.httpFetch?.();
		const access = unrestricted
			? createUnrestrictedHttpAccess(plugin.pluginId, fetchImpl)
			: createHttpAccess(plugin.pluginId, [...plugin.allowedHosts], fetchImpl);
		const response = await access.fetch(url, init);
		return pluginHttpResponseToWire(response, url, response.redirected);
	},

	"email/send": async (args, { plugin, host }) => {
		const message = requireEmailMessage(args, "message");
		if (!(await host.sendEmail(message, plugin.pluginId))) {
			throw new Error("Email is not configured. No email provider is available.");
		}
	},

	"cron/schedule": (args, { plugin, host }) =>
		new CronAccessImpl(
			host.db,
			plugin.pluginId,
			host.cronReschedule ?? (() => undefined),
			host.now,
		).schedule(requireString(args, "name"), {
			schedule: requireString(args, "schedule"),
			data: optionalRecord(args, "data"),
		}),
	"cron/cancel": (args, { plugin, host }) =>
		new CronAccessImpl(host.db, plugin.pluginId, host.cronReschedule ?? (() => undefined)).cancel(
			requireString(args, "name"),
		),
	"cron/list": (_args, { plugin, host }) =>
		new CronAccessImpl(host.db, plugin.pluginId, host.cronReschedule ?? (() => undefined)).list(),

	log: (args, { plugin }) => {
		const level = requireLogLevel(args, "level");
		const msg = requireString(args, "msg");
		console[level](
			`[plugin:${plugin.pluginId}]`,
			plugin.secretRedactor.redact(msg),
			plugin.secretRedactor.redact(args.data ?? ""),
		);
	},
} satisfies Record<string, PluginOperationHandler>;
