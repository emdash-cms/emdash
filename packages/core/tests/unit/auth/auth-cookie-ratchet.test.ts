import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Cookies that carry or stand for authentication are set, read and cleared
 * through `src/auth/auth-cookie.ts`, which gives them the `__Host-` prefix on
 * HTTPS. Every other direct cookie write is listed here by file and source
 * line, with its reason, so a new or changed direct write fails this test.
 *
 * Not caught: writes built from a variable header name, a cookie jar under
 * another name than `cookies`, a call whose header name is on a later line,
 * code after a block comment on the same line, and writes through a helper
 * defined outside `packages/*\/src`.
 */
const ALLOWED: Record<string, { reason: string; sites: string[] }> = {
	"packages/core/src/auth/auth-cookie.ts": {
		reason: "the auth cookie helper",
		sites: [
			"cookies.set(authCookieName(cookie, secure), value, {",
			"cookies.delete(withHostPrefix(cookie.name), {",
			'cookies.delete(cookie.name, { path: cookie.unprefixedPath ?? "/" });',
			"cookies.set(name, legacy, {",
			'cookies.delete(carryOver.from, { path: "/" });',
		],
	},
	"packages/core/src/astro/routes/api/import/wordpress-plugin/callback.ts": {
		reason:
			"WordPress import state and credentials: read by the import wizard's script, so a `__Host-` name would widen them from `/_emdash/` to every page",
		sites: [
			'cookies.delete(STATE_COOKIE, { path: "/_emdash/" });',
			'cookies.set("emdash_wp_auth", encodedAuth, {',
		],
	},
	"packages/admin/src/components/WordPressImport.tsx": {
		reason: "the import wizard's side of the WordPress import cookies",
		sites: [
			'document.cookie = "emdash_wp_auth=; path=/_emdash/; max-age=0";',
			"document.cookie = `emdash_wp_auth_state=${state}; path=/_emdash/; max-age=600; samesite=lax${secure}`;",
		],
	},
	"packages/cloudflare/src/db/d1.ts": {
		reason: "D1 read-replica bookmark: a read-consistency position, not a credential",
		sites: ["opts.cookies.set(cookieName, newBookmark, {"],
	},
	"packages/cloudflare/src/db/do-sql.ts": {
		reason: "Durable Object SQL bookmark: a read-consistency position, not a credential",
		sites: ["opts.cookies.set(cookieName, newBookmark, {"],
	},
	"packages/core/src/visual-editing/toolbar.ts": {
		reason: "edit-mode preference; edit mode also needs a signed-in editor",
		sites: [
			'document.cookie = "emdash-edit-mode=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT";',
			'document.cookie = "emdash-edit-mode=true;path=/;samesite=lax";',
			'document.cookie = "emdash-edit-mode=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT";',
		],
	},
	"packages/cloudflare/src/db/playground-toolbar.ts": {
		reason: "edit-mode preference in the playground toolbar",
		sites: [
			'document.cookie = "emdash-edit-mode=true;path=/;samesite=lax";',
			'document.cookie = "emdash-edit-mode=;path=/;expires=Thu, 01 Jan 1970 00:00:00 GMT";',
		],
	},
	"packages/admin/src/locales/useLocale.ts": {
		reason: "admin language preference",
		sites: [
			"document.cookie = `emdash-locale=${code}; Path=/_emdash; SameSite=Lax; Max-Age=31536000${secure}`;",
		],
	},
	"packages/admin/src/lib/co-editing/transport-health.ts": {
		reason: "co-editing transport health, a connection preference",
		sites: [
			"document.cookie = `${TRANSPORT_COOKIE}=${params.toString()}; Path=${adminBase()}; SameSite=Lax${secure}`;",
		],
	},
};

const COOKIE_WRITES = [
	/\bcookies\.(?:set|delete)\(/,
	/\.(?:set|append|setHeader)\(\s*["'`]set-cookie["'`]/i,
	/["'`]set-cookie["'`]\s*:/i,
	/\[\s*["'`]set-cookie["'`]\s*,/i,
	/\bdocument\.cookie\s*=/,
	/\bcookieStore\.(?:set|delete)\(/,
];

/** Comment lines only, so a `/*` inside a string never hides code after it. */
const COMMENT_LINE = /^(?:\/\/|\/\*|\*)/;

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

function cookieWriteSites(): Record<string, string[]> {
	const sites: Record<string, string[]> = {};
	for (const file of sourceFiles(join(repoRoot, "packages"))) {
		const lines = readFileSync(file, "utf-8")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => !COMMENT_LINE.test(line))
			.filter((line) => COOKIE_WRITES.some((pattern) => pattern.test(line)));
		if (lines.length > 0) sites[relative(repoRoot, file)] = lines;
	}
	return sites;
}

describe("auth cookies go through the auth cookie helper", () => {
	it("writes cookies directly only where allowed", () => {
		const expected = Object.fromEntries(
			Object.entries(ALLOWED).map(([file, { sites }]) => [file, sites]),
		);
		expect(cookieWriteSites()).toEqual(expected);
	});
});
