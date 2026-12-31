import { classifyHost, configuredOrigin, createGuardedFetch } from "../egress/index.js";
import { upstreamPath } from "../utils/api-path.js";
import { canonicalUrlsMatch, resolveExplicitCanonicalUrl } from "./canonical.js";
import { resolveEntryPublicUrl, type ResolveEntryPublicUrlInput } from "./public-url.js";

const endpoint = "https://api.indexnow.org/indexnow";
export const indexNowFetch = createGuardedFetch(configuredOrigin(endpoint));
const keyPattern = /^[a-f0-9]{32}$/;
const secondsPattern = /^\d+$/;

export interface IndexNowSite {
	enabled: boolean;
	staging: boolean;
	siteUrl: string | null;
	key: string;
}

export type Entry = Omit<ResolveEntryPublicUrlInput, "siteUrl"> & {
	noIndex?: boolean;
	canonical?: string | null;
};

export type Change =
	| { action: "publish" | "restore" | "update" | "manual"; current: Entry }
	| { action: "rename"; previous: Entry; current: Entry }
	| { action: "trash" | "unpublish"; previous: Entry };

export interface DeliveryState {
	origin: string;
	status: number;
	pending: string[];
	retryAt?: number;
}

export function publicSite(site: IndexNowSite): URL | null {
	if (!site.enabled || site.staging || !site.siteUrl || !keyPattern.test(site.key)) return null;
	const url = URL.parse(site.siteUrl);
	if (
		!url ||
		!["https:", "http:"].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		return null;
	const kind = classifyHost(url.hostname);
	return kind === "public-address" || (kind === "hostname" && url.hostname.includes("."))
		? url
		: null;
}

export function indexNowKeyResponse(site: IndexNowSite, path: string): Response | null {
	if (!publicSite(site) || path !== `/${site.key}.txt`) return null;
	return new Response(site.key, {
		headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
	});
}

function eligible(url: string, site: URL): boolean {
	const parsed = URL.parse(url);
	return (
		!!parsed &&
		parsed.origin === site.origin &&
		!parsed.username &&
		!parsed.password &&
		!parsed.search &&
		!parsed.hash
	);
}

export async function indexNowUrl(entry: Entry, site: URL) {
	const url = await resolveEntryPublicUrl({ ...entry, siteUrl: site.href });
	if (!url || !eligible(url, site)) return null;
	const canonical = entry.canonical
		? resolveExplicitCanonicalUrl(entry.canonical, site.href)
		: null;
	const allowed =
		!entry.noIndex &&
		(!entry.canonical || (!!canonical && canonicalUrlsMatch(canonical, url, entry)));
	return { url, allowed };
}

function retryTime(value: string | null, now: number): number {
	if (value && secondsPattern.test(value)) {
		const until = now + Number(value) * 1000;
		if (Number.isSafeInteger(until)) return until;
	}
	const date = value ? Date.parse(value) : NaN;
	return date > now ? date : now + 60_000;
}

export async function submitIndexNow(
	config: IndexNowSite,
	changes: readonly Change[],
	previous: DeliveryState | null,
	send: typeof indexNowFetch = indexNowFetch,
	now = Date.now(),
): Promise<DeliveryState | null> {
	const site = publicSite(config);
	if (!site) return null;
	const state = previous?.origin === site.origin ? previous : null;
	if (state?.status === 403 || state?.status === 422) return state;
	const queued = new Set(state?.pending.filter((url) => eligible(url, site)));
	const current = new Set<string>();
	for (const change of changes) {
		const next = "current" in change ? await indexNowUrl(change.current, site) : null;
		if ("current" in change) {
			if (!next) continue;
			if (!next.allowed) {
				queued.delete(next.url);
				current.delete(next.url);
			} else current.add(next.url);
		}
		if ("previous" in change) {
			const old = await indexNowUrl(change.previous, site);
			if (!old || old.url === next?.url) continue;
			if (old.allowed && next?.allowed !== false) current.add(old.url);
			else {
				queued.delete(old.url);
				current.delete(old.url);
			}
		}
	}
	// Only a new public submission can trigger delivery after a rate limit.
	if (!current.size) return state ? { ...state, pending: [...queued] } : null;
	for (const url of current) queued.add(url);
	const pending = [...queued];
	if (state?.retryAt && now < state.retryAt) return { ...state, pending };

	let offset = 0;
	const result: DeliveryState = { origin: site.origin, status: 0, pending: [] };
	try {
		while (offset < pending.length) {
			const urlList = pending.slice(offset, offset + 10_000);
			const response = await send(endpoint, {
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(5000),
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					host: site.host,
					key: config.key,
					keyLocation: new URL(String(upstreamPath`/${config.key}.txt`), site.origin).href,
					urlList,
				}),
			});
			result.status = response.status;
			if (response.status === 429)
				result.retryAt = retryTime(response.headers.get("Retry-After"), now);
			if (response.status !== 200 && response.status !== 202)
				return { ...result, pending: pending.slice(offset) };
			offset += urlList.length;
		}
	} catch {
		result.status = 0;
		result.pending = pending.slice(offset);
	}
	return result;
}
