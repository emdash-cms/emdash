import { resolveSecretsCached } from "#config/secrets.js";
import { generatePreviewToken, verifyPreviewToken } from "#preview/tokens.js";
import type { EmDashHandlers } from "#types";

async function rewriteSecret(db: EmDashHandlers["db"]) {
	const { previewSecret } = await resolveSecretsCached(db);
	return `emdash:wordpress-rewrite:v1:${previewSecret}`;
}

// The browser carries chunks between requests. Only successful creates may authorize
// a rewrite, since translation and menu maps can also contain pre-existing entries.
export async function signCreatedEntries(db: EmDashHandlers["db"], entries: string[]) {
	if (!entries.length) return [];
	const token = await generatePreviewToken({
		contentId: entries.join(","),
		expiresIn: "1d",
		secret: await rewriteSecret(db),
	});
	return [token];
}

export async function verifyCreatedEntries(db: EmDashHandlers["db"], tokens: string[]) {
	const entries = new Set<string>();
	if (!tokens.length) return entries;
	const secret = await rewriteSecret(db);
	for (const token of tokens) {
		const result = await verifyPreviewToken({ token, secret });
		if (!result.valid) return null;
		for (const entry of result.payload.cid.split(",")) entries.add(entry);
	}
	return entries;
}
