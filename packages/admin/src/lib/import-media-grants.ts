export function createRewriteBatchId(): string | undefined {
	const crypto = globalThis.crypto;
	if (crypto?.randomUUID) return crypto.randomUUID();
	if (!crypto?.getRandomValues) return undefined;

	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
	return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

/**
 * Keeps media rewrite grants for operator-selected split-import batches.
 * Grants live only in memory for the page's lifetime and are keyed by batch ID.
 */
export class MediaImportGrantStore {
	private readonly grantsByBatch = new Map<string, Set<string>>();

	add(batchId: string | undefined, grants: readonly string[] | undefined): string[] {
		if (!batchId) return [];
		let batchGrants = this.grantsByBatch.get(batchId);
		if (!batchGrants) {
			batchGrants = new Set<string>();
			this.grantsByBatch.set(batchId, batchGrants);
		}
		for (const grant of grants ?? []) batchGrants.add(grant);
		return [...batchGrants];
	}

	replace(batchId: string | undefined, grants: readonly string[] | undefined): string[] {
		if (!batchId) return [];
		const batchGrants = new Set(grants ?? []);
		this.grantsByBatch.set(batchId, batchGrants);
		return [...batchGrants];
	}

	replaceConsumed(
		batchId: string | undefined,
		consumed: readonly string[],
		replacements: readonly string[],
	): string[] {
		if (!batchId) return [];
		const batchGrants = this.grantsByBatch.get(batchId) ?? new Set<string>();
		for (const token of consumed) batchGrants.delete(token);
		for (const token of replacements) batchGrants.add(token);
		this.grantsByBatch.set(batchId, batchGrants);
		return [...batchGrants];
	}

	get(batchId: string | undefined): string[] {
		if (!batchId) return [];
		return [...(this.grantsByBatch.get(batchId) ?? [])];
	}
}
