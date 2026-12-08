import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Cookies that carry or stand for authentication are set, read and cleared
 * through `src/auth/auth-cookie.ts`, which gives them the `__Host-` prefix on
 * HTTPS. Anything else that writes a cookie directly is listed here with its
 * reason and its number of writes, so a new direct write fails this test.
 */
const ALLOWED: Record<string, { writes: number; reason: string }> = {
	"packages/core/src/auth/auth-cookie.ts": {
		writes: 5,
		reason: "the auth cookie helper",
	},
	"packages/admin/src/lib/auth-cookie.ts": {
		writes: 3,
		reason: "the browser side of the auth cookie helper",
	},
	"packages/cloudflare/src/db/d1.ts": {
		writes: 1,
		reason: "D1 read-replica bookmark: a read-consistency position, not a credential",
	},
	"packages/cloudflare/src/db/do-sql.ts": {
		writes: 1,
		reason: "Durable Object SQL bookmark: a read-consistency position, not a credential",
	},
	"packages/core/src/visual-editing/toolbar.ts": {
		writes: 3,
		reason: "edit-mode preference; edit mode also needs a signed-in editor",
	},
	"packages/cloudflare/src/db/playground-toolbar.ts": {
		writes: 2,
		reason: "edit-mode preference in the playground toolbar",
	},
	"packages/admin/src/locales/useLocale.ts": {
		writes: 1,
		reason: "admin language preference",
	},
	"packages/admin/src/lib/co-editing/transport-health.ts": {
		writes: 1,
		reason: "co-editing transport health, a connection preference",
	},
};

const COOKIE_WRITES = [
	/\bcookies\.(?:set|delete)\(/g,
	/\.(?:set|append)\(\s*["'`]set-cookie["'`]/gi,
	/["'`]set-cookie["'`]\s*:/gi,
	/\bdocument\.cookie\s*=/g,
];

const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
const SOURCE = /\.(?:ts|tsx|mts|js|mjs|astro)$/;

function sourceFiles(dir: string, inSrc = false): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		if (entry.name === "node_modules" || entry.name === "dist") return [];
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(path, inSrc || entry.name === "src");
		return inSrc && SOURCE.test(entry.name) ? [path] : [];
	});
}

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const LINE_COMMENT = /^\s*\/\/.*$/gm;

function cookieWrites(): Map<string, number> {
	const counts = new Map<string, number>();
	for (const file of sourceFiles(join(repoRoot, "packages"))) {
		const source = readFileSync(file, "utf-8").replace(BLOCK_COMMENT, "").replace(LINE_COMMENT, "");
		const writes = COOKIE_WRITES.reduce(
			(total, pattern) => total + (source.match(pattern)?.length ?? 0),
			0,
		);
		if (writes > 0) counts.set(relative(repoRoot, file), writes);
	}
	return counts;
}

describe("auth cookies go through the auth cookie helper", () => {
	it("writes cookies directly only where allowed", () => {
		const expected = Object.fromEntries(
			Object.entries(ALLOWED).map(([file, { writes }]) => [file, writes]),
		);
		expect(Object.fromEntries(cookieWrites())).toEqual(expected);
	});
});
