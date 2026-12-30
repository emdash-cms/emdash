/**
 * MarketplaceClient — HTTP client for the EmDash Plugin Marketplace
 *
 * Used by the install/update/proxy endpoints in EmDash core to communicate
 * with the marketplace Worker. The marketplace is a distribution channel,
 * not a runtime dependency — bundles are copied to site-local R2 at install time.
 */

import { createGzipDecoder, unpackTar } from "modern-tar";

import { configuredOrigin, hostFetch } from "../egress/host-fetch.js";
import { tryPath, upstreamPath, type ApiPath } from "../utils/api-path.js";
import { BodyTooLargeError, readBodyWithLimit } from "../utils/read-limited.js";
import { pluginManifestSchema, reconcileManifestAccess } from "./manifest-schema.js";
import type { PluginManifest } from "./types.js";

// ── Module-level regex patterns ───────────────────────────────────

const TRAILING_SLASHES = /\/+$/;
const LEADING_DOT_SLASH = /^\.\//;
const LEADING_PACKAGE = /^package\//;

// ── Types ──────────────────────────────────────────────────────────

export interface MarketplacePluginSummary {
	id: string;
	name: string;
	description: string | null;
	author: {
		name: string;
		verified: boolean;
		avatarUrl: string | null;
	};
	capabilities: string[];
	keywords: string[];
	installCount: number;
	hasIcon: boolean;
	iconUrl: string;
	latestVersion?: {
		version: string;
		audit?: {
			verdict: string;
			riskScore: number;
		};
		imageAudit?: {
			verdict: string;
		};
	};
	createdAt: string;
	updatedAt: string;
}

export interface MarketplaceVersionSummary {
	version: string;
	minEmDashVersion: string | null;
	bundleSize: number;
	checksum: string;
	changelog: string | null;
	capabilities: string[];
	status: string;
	auditVerdict: string | null;
	imageAuditVerdict: string | null;
	publishedAt: string;
}

export interface MarketplacePluginDetail extends MarketplacePluginSummary {
	repositoryUrl: string | null;
	homepageUrl: string | null;
	license: string | null;
	latestVersion?: {
		version: string;
		minEmDashVersion: string | null;
		bundleSize: number;
		checksum: string;
		changelog: string | null;
		readme: string | null;
		hasIcon: boolean;
		screenshotCount: number;
		screenshotUrls: string[];
		capabilities: string[];
		status: string;
		audit?: {
			verdict: string;
			riskScore: number;
		};
		imageAudit?: {
			verdict: string;
		};
		publishedAt: string;
	};
}

export interface MarketplaceSearchOpts {
	category?: string;
	capability?: string;
	sort?: "installs" | "updated" | "created" | "name";
	cursor?: string;
	limit?: number;
}

export interface MarketplaceSearchResult {
	items: MarketplacePluginSummary[];
	nextCursor?: string;
}

// ── Theme types ───────────────────────────────────────────────────

export interface MarketplaceThemeSummary {
	id: string;
	name: string;
	description: string | null;
	author: {
		name: string;
		verified: boolean;
		avatarUrl: string | null;
	};
	keywords: string[];
	previewUrl: string;
	demoUrl: string | null;
	hasThumbnail: boolean;
	thumbnailUrl: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface MarketplaceThemeDetail extends MarketplaceThemeSummary {
	author: {
		id: string;
		name: string;
		verified: boolean;
		avatarUrl: string | null;
	};
	repositoryUrl: string | null;
	homepageUrl: string | null;
	license: string | null;
	screenshotCount: number;
	screenshotUrls: string[];
}

export interface MarketplaceThemeSearchOpts {
	keyword?: string;
	sort?: "name" | "created" | "updated";
	cursor?: string;
	limit?: number;
}

export interface MarketplaceThemeSearchResult {
	items: MarketplaceThemeSummary[];
	nextCursor?: string;
}

export interface PluginBundle {
	manifest: PluginManifest;
	backendCode: string;
	adminCode?: string;
	checksum: string;
}

// ── Interface ──────────────────────────────────────────────────────

export interface MarketplaceClient {
	/** Search the marketplace catalog */
	search(query?: string, opts?: MarketplaceSearchOpts): Promise<MarketplaceSearchResult>;

	/** Get full plugin detail */
	getPlugin(id: string): Promise<MarketplacePluginDetail>;

	/** Get version history for a plugin */
	getVersions(id: string): Promise<MarketplaceVersionSummary[]>;

	/** Download and extract a plugin bundle */
	downloadBundle(id: string, version: string): Promise<PluginBundle>;

	/** Fire-and-forget install stat (never throws) */
	reportInstall(id: string, version: string): Promise<void>;

	/** Search theme listings */
	searchThemes(
		query?: string,
		opts?: MarketplaceThemeSearchOpts,
	): Promise<MarketplaceThemeSearchResult>;

	/** Get full theme detail */
	getTheme(id: string): Promise<MarketplaceThemeDetail>;
}

// ── Errors ─────────────────────────────────────────────────────────

export class MarketplaceError extends Error {
	constructor(
		message: string,
		public readonly status?: number,
		public readonly code?: string,
	) {
		super(message);
		this.name = "MarketplaceError";
	}
}

/**
 * A marketplace API path for an ID, or a not-found error when the ID cannot be a path
 * segment, which is how the marketplace answers for an ID it does not have.
 */
function marketplacePath(build: () => ApiPath): string {
	const path = tryPath(build);
	if (path === undefined)
		throw new MarketplaceError("Marketplace item not found", 404, "NOT_FOUND");
	return path;
}

export class MarketplaceUnavailableError extends MarketplaceError {
	constructor(cause?: unknown) {
		super("Plugin marketplace is unavailable", undefined, "MARKETPLACE_UNAVAILABLE");
		if (cause) this.cause = cause;
	}
}

const MAX_REDIRECTS = 5;

/**
 * Fetches a marketplace URL, following redirects only while they stay on
 * that URL's origin. Throws a `MarketplaceError` coded
 * `${codePrefix}_REDIRECT_UNTRUSTED` or `${codePrefix}_TOO_MANY_REDIRECTS`.
 * `init` is sent with every hop.
 */
export async function fetchWithinOrigin(
	url: string,
	label: string,
	codePrefix: string,
	init?: RequestInit,
): Promise<Response> {
	const origin = new URL(url).origin;
	const policy = configuredOrigin(origin);
	let currentUrl = url;
	let response = await hostFetch(currentUrl, policy, {
		...init,
		redirect: "manual",
		timeoutMs: null,
	});

	for (let i = 0; i < MAX_REDIRECTS; i++) {
		if (response.status < 300 || response.status >= 400) break;

		const location = response.headers.get("location");
		if (!location) break;

		const target = new URL(location, currentUrl);
		if (target.origin !== origin) {
			throw new MarketplaceError(
				`${label} redirected to untrusted host: ${target.origin}`,
				response.status,
				`${codePrefix}_REDIRECT_UNTRUSTED`,
			);
		}
		currentUrl = target.href;
		response = await hostFetch(currentUrl, policy, {
			...init,
			redirect: "manual",
			timeoutMs: null,
		});
	}

	if (response.status >= 300 && response.status < 400) {
		throw new MarketplaceError(
			`${label} exceeded maximum redirects (${MAX_REDIRECTS})`,
			response.status,
			`${codePrefix}_TOO_MANY_REDIRECTS`,
		);
	}
	return response;
}

/**
 * Image types the marketplace image proxies relay. SVG is excluded because it
 * is a document format that can carry scripts, not a plain raster image.
 */
const PROXIED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * Builds the response that relays a marketplace image to the browser, or
 * returns `null` when the marketplace did not answer with an allowed image.
 */
export async function proxiedImageResponse(upstream: Response): Promise<Response | null> {
	const rawType = upstream.headers.get("Content-Type") ?? "";
	const contentType = rawType.split(";", 1)[0].trim().toLowerCase();
	if (!upstream.ok || !PROXIED_IMAGE_TYPES.has(contentType)) {
		await upstream.body?.cancel();
		return null;
	}

	return new Response(upstream.body, {
		headers: {
			"Content-Type": contentType,
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Disposition": "attachment",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		},
	});
}

// ── Implementation ─────────────────────────────────────────────────

class MarketplaceClientImpl implements MarketplaceClient {
	private readonly baseUrl: string;
	private readonly siteOrigin: string | undefined;

	constructor(baseUrl: string, siteOrigin?: string) {
		// Strip trailing slash
		this.baseUrl = baseUrl.replace(TRAILING_SLASHES, "");
		this.siteOrigin = siteOrigin;
	}

	async search(query?: string, opts?: MarketplaceSearchOpts): Promise<MarketplaceSearchResult> {
		const params = new URLSearchParams();
		if (query) params.set("q", query);
		if (opts?.category) params.set("category", opts.category);
		if (opts?.capability) params.set("capability", opts.capability);
		if (opts?.sort) params.set("sort", opts.sort);
		if (opts?.cursor) params.set("cursor", opts.cursor);
		if (opts?.limit) params.set("limit", String(opts.limit));

		const qs = params.toString();
		const url = `${this.baseUrl}/api/v1/plugins${qs ? `?${qs}` : ""}`;
		const data = await this.fetchJson<MarketplaceSearchResult>(url);
		return data;
	}

	async getPlugin(id: string): Promise<MarketplacePluginDetail> {
		const url = `${this.baseUrl}${marketplacePath(() => upstreamPath`/api/v1/plugins/${id}`)}`;
		return this.fetchJson<MarketplacePluginDetail>(url);
	}

	async getVersions(id: string): Promise<MarketplaceVersionSummary[]> {
		const url = `${this.baseUrl}${marketplacePath(() => upstreamPath`/api/v1/plugins/${id}/versions`)}`;
		const data = await this.fetchJson<{ items: MarketplaceVersionSummary[] }>(url);
		return data.items;
	}

	async downloadBundle(id: string, version: string): Promise<PluginBundle> {
		const bundleUrl = `${this.baseUrl}${marketplacePath(() => upstreamPath`/api/v1/plugins/${id}/versions/${version}/bundle`)}`;

		let response: Response;
		try {
			response = await fetchWithinOrigin(bundleUrl, "Bundle download", "BUNDLE");
		} catch (err) {
			if (err instanceof MarketplaceError) throw err;
			throw new MarketplaceUnavailableError(err);
		}

		if (!response.ok) {
			throw new MarketplaceError(
				`Failed to download bundle: ${response.status} ${response.statusText}`,
				response.status,
				"BUNDLE_DOWNLOAD_FAILED",
			);
		}

		let tarballBytes: Uint8Array;
		try {
			tarballBytes = await readBodyWithLimit(response, MAX_BUNDLE_DOWNLOAD_BYTES);
		} catch (err) {
			if (!(err instanceof BodyTooLargeError)) throw err;
			throw new MarketplaceError(
				`Bundle download exceeds limit (${MAX_BUNDLE_DOWNLOAD_BYTES} bytes)`,
				undefined,
				"INVALID_BUNDLE",
			);
		}
		try {
			return await extractBundle(tarballBytes);
		} catch (err) {
			if (err instanceof MarketplaceError) throw err;
			throw new MarketplaceError(
				"Failed to extract plugin bundle",
				undefined,
				"BUNDLE_EXTRACT_FAILED",
			);
		}
	}

	async reportInstall(id: string, version: string): Promise<void> {
		// Generate a stable site hash from the site origin (best-effort, non-identifying)
		const siteHash = await generateSiteHash(this.siteOrigin);
		try {
			const url = `${this.baseUrl}${marketplacePath(() => upstreamPath`/api/v1/plugins/${id}/installs`)}`;
			await hostFetch(url, configuredOrigin(this.baseUrl), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ siteHash, version }),
				// workerd rejects `redirect: "error"`, which the catch below would swallow.
				redirect: "manual",
			});
		} catch {
			// Fire-and-forget — never throw
		}
	}

	async searchThemes(
		query?: string,
		opts?: MarketplaceThemeSearchOpts,
	): Promise<MarketplaceThemeSearchResult> {
		const params = new URLSearchParams();
		if (query) params.set("q", query);
		if (opts?.keyword) params.set("keyword", opts.keyword);
		if (opts?.sort) params.set("sort", opts.sort);
		if (opts?.cursor) params.set("cursor", opts.cursor);
		if (opts?.limit) params.set("limit", String(opts.limit));

		const qs = params.toString();
		const url = `${this.baseUrl}/api/v1/themes${qs ? `?${qs}` : ""}`;
		return this.fetchJson<MarketplaceThemeSearchResult>(url);
	}

	async getTheme(id: string): Promise<MarketplaceThemeDetail> {
		const url = `${this.baseUrl}${marketplacePath(() => upstreamPath`/api/v1/themes/${id}`)}`;
		return this.fetchJson<MarketplaceThemeDetail>(url);
	}

	private async fetchJson<T>(url: string): Promise<T> {
		let response: Response;
		try {
			response = await fetchWithinOrigin(url, "Marketplace request", "MARKETPLACE", {
				headers: { Accept: "application/json" },
			});
		} catch (err) {
			if (err instanceof MarketplaceError) throw err;
			throw new MarketplaceUnavailableError(err);
		}

		if (!response.ok) {
			let errorMessage = `Marketplace request failed: ${response.status}`;
			try {
				const body: { error?: string } = await response.json();
				if (body.error) errorMessage = body.error;
			} catch {
				// use default message
			}
			throw new MarketplaceError(errorMessage, response.status);
		}

		const data: T = await response.json();
		return data;
	}
}

// ── Bundle extraction ──────────────────────────────────────────────

/**
 * Extract manifest + code files from a tarball.
 *
 * The tarball is a gzipped tar archive containing:
 * - manifest.json
 * - backend.js
 * - admin.js (optional)
 *
 * We use a minimal tar parser since we only need to read a few small files.
 */
/**
 * Exported so the experimental registry install handler can reuse the
 * same parse / validate / hash primitive. Despite the file name, this
 * function predates the marketplace-vs-registry split and is generic
 * over plugin bundle tarballs regardless of distribution channel.
 */
// Aligns with RFC 0001 §"Bundle size limits" (256 KiB decompressed,
// 20 files). Matches `MAX_BUNDLE_SIZE` in @emdash-cms/plugin-cli. We
// don't import that constant to keep this runtime module independent
// of the authoring CLI; the two values must stay in sync.
//
// Tar adds per-file headers (~512 bytes each) plus directory entries,
// so the entry count cap is set comfortably above RFC's 20-file limit.
// Going over either is a strong signal the bundle isn't a legitimate
// sandboxed plugin.
const MAX_DECOMPRESSED_BUNDLE_BYTES = 256 * 1024;
/** Gzip can slightly enlarge incompressible input, so allow headroom over the decompressed cap. */
const MAX_BUNDLE_DOWNLOAD_BYTES = 2 * MAX_DECOMPRESSED_BUNDLE_BYTES;
const MAX_BUNDLE_TAR_ENTRIES = 32;

export async function extractBundle(tarballBytes: Uint8Array): Promise<PluginBundle> {
	// Decompress fully into memory first, then parse the tar.
	// Passing a pipeThrough() stream directly to unpackTar causes a backpressure
	// deadlock in workerd: the tar decoder's body-stream pull() needs more
	// decompressed data, but the upstream pipe is stalled waiting for the
	// decoder's writable side to drain — a circular dependency.
	const decompressedStream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(tarballBytes);
			controller.close();
		},
	}).pipeThrough(createGzipDecoder());

	// Collect decompressed bytes with a hard cap. A gzip-bomb -- a small
	// tarball that decompresses to gigabytes -- otherwise exhausts
	// worker / Node memory before we know to reject it. The cap matches
	// RFC 0001's publish-time bundle size limit (MAX_DECOMPRESSED_BUNDLE_BYTES);
	// anything past that isn't a legitimate sandboxed plugin.
	const reader = decompressedStream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > MAX_DECOMPRESSED_BUNDLE_BYTES) {
			try {
				await reader.cancel();
			} catch {
				// nothing to do
			}
			throw new MarketplaceError(
				`Bundle decompressed size exceeds limit (${MAX_DECOMPRESSED_BUNDLE_BYTES} bytes)`,
				undefined,
				"INVALID_BUNDLE",
			);
		}
		chunks.push(value);
	}
	const decompressedBytes = new Uint8Array(total);
	{
		let offset = 0;
		for (const chunk of chunks) {
			decompressedBytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
	}

	const decompressed = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(decompressedBytes);
			controller.close();
		},
	});

	const entries = await unpackTar(decompressed);
	if (entries.length > MAX_BUNDLE_TAR_ENTRIES) {
		throw new MarketplaceError(
			`Bundle has too many tar entries (${entries.length} > ${MAX_BUNDLE_TAR_ENTRIES})`,
			undefined,
			"INVALID_BUNDLE",
		);
	}

	const decoder = new TextDecoder();
	const files = new Map<string, string>();
	const seenPaths = new Set<string>();
	for (const entry of entries) {
		if (entry.data && entry.header.type === "file") {
			// Strip leading ./ prefix that tar tools commonly add
			const name = entry.header.name.replace(LEADING_DOT_SLASH, "");
			// Other bundle readers strip a leading `package/` (the npm pack
			// layout), so `package/backend.js` would be read as `backend.js`
			// there and a different file would be loaded here.
			const normalizedName = name.replace(LEADING_PACKAGE, "");
			if (seenPaths.has(normalizedName)) {
				throw new MarketplaceError(
					`Invalid bundle: duplicate or ambiguous path ${normalizedName}`,
					undefined,
					"INVALID_BUNDLE",
				);
			}
			seenPaths.add(normalizedName);
			files.set(name, decoder.decode(entry.data));
		}
	}

	const manifestJson = files.get("manifest.json");
	const backendCode = files.get("backend.js");

	if (!manifestJson) {
		throw new MarketplaceError(
			"Invalid bundle: missing manifest.json",
			undefined,
			"INVALID_BUNDLE",
		);
	}
	if (!backendCode) {
		throw new MarketplaceError("Invalid bundle: missing backend.js", undefined, "INVALID_BUNDLE");
	}

	let manifest: PluginManifest;
	try {
		const parsed: unknown = JSON.parse(manifestJson);
		const result = pluginManifestSchema.safeParse(parsed);
		if (!result.success) {
			throw new MarketplaceError(
				"Invalid bundle: manifest.json failed validation",
				undefined,
				"INVALID_BUNDLE",
			);
		}
		manifest = reconcileManifestAccess(result.data);
	} catch (err) {
		if (err instanceof MarketplaceError) throw err;
		throw new MarketplaceError(
			"Invalid bundle: malformed manifest.json",
			undefined,
			"INVALID_BUNDLE",
		);
	}

	// Compute SHA-256 checksum of the tarball for verification
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- Uint8Array is a valid BufferSource at runtime; TS lib mismatch
	const hashBuffer = await crypto.subtle.digest("SHA-256", tarballBytes as unknown as BufferSource);
	const hashArray = new Uint8Array(hashBuffer);
	const checksum = Array.from(hashArray, (b) => b.toString(16).padStart(2, "0")).join("");

	return {
		manifest,
		backendCode,
		adminCode: files.get("admin.js"),
		checksum,
	};
}

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Generate a stable non-identifying site hash from the site origin.
 * The same origin always produces the same hash, so the marketplace
 * installs table deduplicates correctly per (plugin_id, site_hash).
 */
async function generateSiteHash(siteOrigin?: string): Promise<string> {
	const seed = siteOrigin ? `emdash-site:${siteOrigin}` : `emdash-anonymous`;
	try {
		const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
		const arr = new Uint8Array(hash);
		return Array.from(arr.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
	} catch {
		// Fallback for environments without crypto.subtle: FNV-1a hash encoded as hex.
		// Deterministic, uniform distribution, no origin leakage.
		let h = 0x811c9dc5;
		for (let i = 0; i < seed.length; i++) {
			h ^= seed.charCodeAt(i);
			h = Math.imul(h, 0x01000193);
		}
		const h2 = h ^ (h >>> 16);
		return (h >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
	}
}

// ── Factory ────────────────────────────────────────────────────────

/**
 * Create a MarketplaceClient for the given marketplace URL.
 *
 * @param baseUrl - The marketplace API base URL (e.g. "https://marketplace.emdashcms.com")
 * @param siteOrigin - The origin of the EmDash site (e.g. "https://myblog.example.com").
 *   Used to generate a stable, non-identifying site hash for install deduplication.
 */
export function createMarketplaceClient(baseUrl: string, siteOrigin?: string): MarketplaceClient {
	return new MarketplaceClientImpl(baseUrl, siteOrigin);
}
