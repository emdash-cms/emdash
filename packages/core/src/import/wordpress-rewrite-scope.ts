import { z } from "zod";

import { resolveSecretsCached } from "#config/secrets.js";
import { generatePreviewToken, verifyPreviewToken } from "#preview/tokens.js";
import type { EmDashHandlers } from "#types";
import { SQL_BATCH_SIZE } from "#utils/chunks.js";

const scope = z.object({
	actorId: z.string(),
	rewriteBatchId: z.string().uuid(),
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
	rewriteBatchId: string,
) {
	if (!entries.size) return [];
	const secret = await rewriteSecret(db);
	const tokens: string[] = [];
	const values = [...entries];
	for (let offset = 0; offset < values.length; offset += SQL_BATCH_SIZE) {
		const chunk = values.slice(offset, offset + SQL_BATCH_SIZE);
		tokens.push(
			await generatePreviewToken({
				contentId: JSON.stringify({ actorId, rewriteBatchId, entries: chunk }),
				expiresIn: "1d",
				secret,
			}),
		);
	}
	return tokens;
}

export async function readCreatedEntries(
	db: EmDashHandlers["db"],
	actorId: string,
	tokens: string[],
	expectedBatchId: string | undefined,
) {
	const entries = new Map<string, number>();
	let rejected = 0;
	if (!tokens.length) return { entries, rejected };
	const secret = await rewriteSecret(db);
	for (const token of tokens) {
		const result = await verifyPreviewToken({ token, secret });
		if (!result.valid) {
			rejected++;
			continue;
		}
		try {
			const grant = scope.safeParse(JSON.parse(result.payload.cid));
			if (
				!grant.success ||
				grant.data.actorId !== actorId ||
				expectedBatchId === undefined ||
				grant.data.rewriteBatchId !== expectedBatchId
			) {
				rejected++;
				continue;
			}
			for (const [key, version] of grant.data.entries) entries.set(key, version);
		} catch {
			rejected++;
		}
	}
	return { entries, rejected };
}
