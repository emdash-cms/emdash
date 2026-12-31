import { FleetProviderError } from "@emdash-cms/fleet";
import type { Storage } from "emdash";

import type { CloudflareApi } from "./api.js";

const API_BASE = "https://api.cloudflare.com/client/v4";

export interface R2RestStorageOptions {
	api: CloudflareApi;
	token: string;
	accountId: string;
	bucket: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unsupported(operation: string): never {
	throw new Error(
		`The fleet's R2 connection writes a seed's media and doesn't support ${operation}.`,
	);
}

/**
 * Core's `Storage` over the R2 API's object endpoints, for writing a seed's
 * media into a bucket no Worker is bound to yet.
 */
export function r2RestStorage(options: R2RestStorageOptions): Storage {
	const { api } = options;
	const bucketPath = `/accounts/${encodeURIComponent(options.accountId)}/r2/buckets/${encodeURIComponent(options.bucket)}`;
	const objectPath = (key: string) => {
		const segments = key.split("/");
		// A URL resolves these segments, which would point the request outside the bucket.
		if (segments.some((segment) => segment === "." || segment === "..")) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`The object ${key} in the R2 bucket ${options.bucket} has a "." or ".." path segment, so the provider can't name it in an API request. Delete that object in the Cloudflare dashboard, then run the command again.`,
			);
		}
		return `${bucketPath}/objects/${segments.map(encodeURIComponent).join("/")}`;
	};

	return {
		async upload({ key, body, contentType }) {
			const bytes =
				body instanceof ReadableStream
					? new Uint8Array(await new Response(body).arrayBuffer())
					: new Uint8Array(body);
			const path = objectPath(key);
			let response: Response;
			try {
				response = await api.fetch(`${API_BASE}${path}`, {
					method: "PUT",
					headers: {
						authorization: `Bearer ${options.token}`,
						"content-type": contentType,
					},
					body: bytes,
					redirect: "error",
				});
			} catch (error) {
				throw api.unanswered({ method: "PUT", path }, error);
			}
			const refused = api.takeRefusal();
			await response.body?.cancel();
			if (refused) throw refused;
			if (!response.ok) {
				throw new FleetProviderError(
					"PLATFORM_ERROR",
					api.redact(`Cloudflare API PUT ${path} failed with HTTP ${response.status}`),
				);
			}
			return { key, url: `/${key}`, size: bytes.byteLength };
		},
		async delete(key) {
			await api.request({ method: "DELETE", path: objectPath(key) });
		},
		async exists(key) {
			const { result } = await api.request({
				method: "GET",
				path: `${bucketPath}/objects`,
				query: { prefix: key, per_page: 10 },
			});
			return Array.isArray(result) && result.some((item) => isRecord(item) && item.key === key);
		},
		async list(listOptions) {
			const { result, info } = await api.request({
				method: "GET",
				path: `${bucketPath}/objects`,
				query: {
					prefix: listOptions?.prefix,
					per_page: listOptions?.limit ?? 100,
					cursor: listOptions?.cursor,
				},
			});
			const files = (Array.isArray(result) ? result.filter(isRecord) : []).flatMap((item) =>
				typeof item.key === "string"
					? [
							{
								key: item.key,
								size: typeof item.size === "number" ? item.size : 0,
								lastModified: new Date(
									typeof item.last_modified === "string" ? item.last_modified : 0,
								),
							},
						]
					: [],
			);
			const cursor = typeof info?.cursor === "string" && info.cursor ? info.cursor : undefined;
			return { files, ...(cursor ? { nextCursor: cursor } : {}) };
		},
		download: () => unsupported("downloads"),
		getSignedUploadUrl: () => unsupported("signed uploads"),
		getPublicUrl: (key) => `/${key}`,
	};
}
