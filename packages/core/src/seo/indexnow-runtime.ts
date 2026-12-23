import type { Kysely } from "kysely";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

import { after } from "../after.js";
import { getBasePath } from "../api/public-url.js";
import { ContentRepository } from "../database/repositories/content.js";
import { OptionsRepository } from "../database/repositories/options.js";
import { SeoRepository } from "../database/repositories/seo.js";
import type { Database } from "../database/types.js";
import { getRequestContext, runWithContext } from "../request-context.js";
import { invalidateSiteSettingsCache } from "../settings/index.js";
import {
	indexNowUrl,
	indexNowFetch,
	indexNowKeyResponse,
	publicSite,
	submitIndexNow,
	type Change,
	type Entry,
	type DeliveryState,
	type IndexNowSite,
} from "./indexnow.js";

type Db = Kysely<Database>;
const configName = "site:indexnow";
const statusName = "emdash:indexnow_status";
const lockName = "emdash:indexnow_lock";
type Status = DeliveryState & { submittedAt?: number; generation: string; keyVersion: string };
type Config = Pick<IndexNowSite, "enabled" | "key"> & { generation: string; keyVersion: string };

async function readSite(db: Db) {
	const values = await new OptionsRepository(db).getMany<Config | string | boolean>([
		configName,
		"site:url",
		"site:staging",
	]);
	const raw = values.get(configName);
	const config = typeof raw === "object" ? raw : undefined;
	const url = values.get("site:url");
	return {
		enabled: config?.enabled === true,
		key: config?.key ?? "",
		generation: config?.generation ?? "",
		keyVersion: config?.keyVersion ?? "",
		staging: values.get("site:staging") === true,
		siteUrl: typeof url === "string" ? url : null,
	};
}

export async function keyResponse(db: Db, path: string) {
	return indexNowKeyResponse(await readSite(db), path);
}

export async function configureIndexNow(db: Db, action: "enable" | "disable" | "rotate") {
	const options = new OptionsRepository(db);
	const previous = await options.getVersioned<Config>(configName);
	if (action === "rotate" && !previous?.value.enabled) return false;
	if (action === "enable" && previous?.value.enabled) return true;
	const result = await options.compareAndSet(configName, previous?.revision ?? null, {
		enabled: action !== "disable",
		key: action === "disable" ? "" : crypto.randomUUID().replaceAll("-", ""),
		generation: action === "rotate" ? previous?.value.generation : crypto.randomUUID(),
		keyVersion: crypto.randomUUID(),
	});
	if (result.applied) invalidateSiteSettingsCache();
	return result.applied;
}

async function readStatus(db: Db, site: Awaited<ReturnType<typeof readSite>>) {
	const state = await new OptionsRepository(db).get<Status>(statusName);
	if (!state || state.generation !== site.generation || state.origin !== publicSite(site)?.origin)
		return null;
	// The host's rate limit survives a key change. Only key errors pause this particular key.
	if (state.keyVersion !== site.keyVersion && (state.status === 403 || state.status === 422))
		return null;
	return state;
}

export async function indexNowInfo(db: Db) {
	const site = await readSite(db);
	const state = site.enabled ? await readStatus(db, site) : null;
	const reason = !site.enabled
		? "disabled"
		: site.staging
			? "staging"
			: !site.siteUrl
				? "missing"
				: !publicSite(site)
					? "invalid"
					: state?.status === 403 || state?.status === 422
						? "paused"
						: null;
	return {
		enabled: site.enabled,
		reason,
		status: state?.status,
		submittedAt: state?.submittedAt,
		retryAt: state?.retryAt,
	};
}

async function snapshot(
	db: Db,
	collection: string,
	id: string,
	bySlug = false,
): Promise<Entry | null> {
	const repo = new ContentRepository(db);
	const item = bySlug
		? await repo.findByIdOrSlug(collection, id)
		: await repo.findById(collection, id);
	if (item?.status !== "published") return null;
	const col = await db
		.selectFrom("_emdash_collections")
		.select(["routable", "url_pattern", "has_seo"])
		.where("slug", "=", collection)
		.executeTakeFirst();
	if (!col?.routable) return null;
	const seo = col.has_seo ? await new SeoRepository(db).get(collection, item.id) : null;
	return {
		collection,
		id: item.id,
		slug: item.slug,
		status: item.status,
		locale: item.locale ?? "en",
		publishedAt: item.publishedAt,
		urlPattern: col.url_pattern,
		routable: true,
		basePath: getBasePath(),
		trailingSlash: virtualConfig?.trailingSlash,
		canonical: seo?.canonical,
		noIndex: seo?.noIndex,
	};
}

export async function beforeIndexNow(db: Db, collection: string, id: string, bySlug = false) {
	try {
		if (!publicSite(await readSite(db))) return null;
		return await snapshot(db, collection, id, bySlug);
	} catch {
		console.warn("[indexnow] Could not read previous URL");
		return null;
	}
}

export interface Notification {
	collection: string;
	id: string;
	previous?: Entry | null;
	remove?: boolean;
}

async function claimDelivery(options: OptionsRepository) {
	// D1 has no transaction spanning a remote request. An expired lease can be reclaimed after a crash.
	for (let attempt = 0; attempt < 60; attempt++) {
		const lock = await options.getVersioned<number>(lockName);
		if (!lock || lock.value <= Date.now()) {
			const claim = await options.compareAndSet(
				lockName,
				lock?.revision ?? null,
				Date.now() + 30000,
			);
			if (claim.applied) return claim.revision;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return null;
}

async function deliver(db: Db, changes: Notification[]) {
	const options = new OptionsRepository(db);
	const revision = await claimDelivery(options);
	if (!revision) {
		console.warn("[indexnow] Timed out waiting for another submission");
		return;
	}
	try {
		const site = await readSite(db);
		if (!publicSite(site)) return;
		const state = await readStatus(db, site);
		if (state?.status === 403 || state?.status === 422) return;
		const events: Change[] = [];
		for (const { collection, id, previous, remove } of changes) {
			if (remove) {
				if (previous && previous.id === id) events.push({ action: "unpublish", previous });
				continue;
			}
			const current = await snapshot(db, collection, id);
			if (!current) continue;
			events.push(
				previous && previous.id === id
					? { action: "rename", current, previous }
					: { action: "publish", current },
			);
		}
		const latest = await readSite(db);
		if (
			!publicSite(latest) ||
			latest.keyVersion !== site.keyVersion ||
			latest.siteUrl !== site.siteUrl ||
			(await options.getVersioned(lockName))?.revision !== revision
		)
			return;
		let sent = false;
		const result = await submitIndexNow(site, events, state, (url, init) => {
			sent = true;
			return indexNowFetch(url, init);
		});
		if (!result || result === state) return;

		if (sent && result.status !== 200 && result.status !== 202)
			console.warn("[indexnow] Submission failed", result.status);
		if ((await options.getVersioned(lockName))?.revision === revision) {
			await options.set(statusName, {
				...result,
				generation: site.generation,
				keyVersion: site.keyVersion,
				submittedAt: sent ? Date.now() : state?.submittedAt,
			});
		}
	} finally {
		await options.compareAndDelete(lockName, revision);
	}
}

function defer(db: Db, changes: Notification[]) {
	after(async () => {
		try {
			if (publicSite(await readSite(db))) await deliver(db, changes);
		} catch {
			console.warn("[indexnow] Could not deliver notifications");
		}
	});
}

export function notifyIndexNow(db: Db, change: Notification) {
	const batch = getRequestContext()?.indexNowBatch;
	if (batch) batch.push(change);
	else defer(db, [change]);
}

export async function batchIndexNow<T>(db: Db, fn: () => Promise<T>) {
	const parent = getRequestContext();
	if (parent?.indexNowBatch) return fn();
	const batch: Notification[] = [];
	const context = { ...parent, editMode: parent?.editMode ?? false, indexNowBatch: batch };
	try {
		return await runWithContext(context, fn);
	} finally {
		Reflect.deleteProperty(context, "indexNowBatch");
		if (batch.length) defer(db, batch);
	}
}

export async function canSubmitIndexNow(db: Db, collection: string, id: string) {
	const site = publicSite(await readSite(db));
	const entry = await snapshot(db, collection, id);
	return !!site && !!entry && (await indexNowUrl(entry, site))?.allowed === true;
}
