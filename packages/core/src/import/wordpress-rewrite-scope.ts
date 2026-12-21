import { z } from "zod";

import { resolveSecretsCached } from "#config/secrets.js";
import { generatePreviewToken, verifyPreviewToken } from "#preview/tokens.js";
import type { EmDashHandlers } from "#types";

const scope = z.object({
	actorId: z.string(),
	entries: z.array(z.tuple([z.string(), z.number().int().positive()])),
});

const creation = z.object({
	item: z.object({ id: z.string(), version: z.number().int().positive().optional() }),
});

export function recordCreatedEntry(
	entries: Map<string, number>,
	collection: string,
	data: unknown,
) {
	const parsed = creation.safeParse(data);
	if (!parsed.success) return undefined;
	const { id, version } = parsed.data.item;
	if (version !== undefined) entries.set(`${collection}:${id}`, version);
	return id;
}

async function rewriteSecret(db: EmDashHandlers["db"]) {
	const { previewSecret } = await resolveSecretsCached(db);
	return `emdash:wordpress-rewrite:v1:${previewSecret}`;
}

// The browser carries chunks between requests. Translation and menu maps also
// contain pre-existing entries, so only successful creates can grant hydration.
export async function signCreatedEntries(
	db: EmDashHandlers["db"],
	actorId: string,
	entries: ReadonlyMap<string, number>,
) {
	if (!entries.size) return [];
	const token = await generatePreviewToken({
		contentId: JSON.stringify({ actorId, entries: [...entries] }),
		expiresIn: "1d",
		secret: await rewriteSecret(db),
	});
	return [token];
}

export async function verifyCreatedEntries(
	db: EmDashHandlers["db"],
	actorId: string,
	tokens: string[],
) {
	const entries = new Map<string, number>();
	if (!tokens.length) return entries;
	const secret = await rewriteSecret(db);
	for (const token of tokens) {
		const result = await verifyPreviewToken({ token, secret });
		if (!result.valid) {
			if (result.error === "expired") continue;
			return null;
		}
		// Older signed chunks have only IDs. They can still localize URLs.
		if (!result.payload.cid.startsWith("{")) continue;
		const grant = scope.safeParse(JSON.parse(result.payload.cid));
		if (!grant.success || grant.data.actorId !== actorId) return null;
		for (const [key, version] of grant.data.entries) entries.set(key, version);
	}
	return entries;
}
