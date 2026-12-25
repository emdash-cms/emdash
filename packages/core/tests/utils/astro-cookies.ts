/**
 * Astro's own cookie jar and session, which the `astro` package does not
 * export. Tests use them to see the `Set-Cookie` headers a route produces and
 * which session id Astro picks from a request.
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroCookies } from "astro";

const astroRoot = dirname(createRequire(import.meta.url).resolve("astro/package.json"));

async function loadAstroModule<T>(path: string): Promise<T> {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- module shape checked by the tests that use it
	return (await import(pathToFileURL(join(astroRoot, "dist", path)).href)) as T;
}

export type TestCookies = AstroCookies & { headers(): Iterable<string> };

export async function createAstroCookies(request: Request): Promise<TestCookies> {
	const { AstroCookies: Cookies } = await loadAstroModule<{
		AstroCookies: new (request: Request) => TestCookies;
	}>("core/cookies/cookies.js");
	return new Cookies(request);
}

export interface TestSession {
	get(key: string): Promise<unknown>;
	set(key: string, value: unknown): void;
	regenerate(): Promise<void>;
	readonly sessionID: string | undefined;
	/** Writes the session to storage, as Astro does at the end of a request. */
	persist(): Promise<void>;
}

/** An Astro session over `storage`, configured as Astro would be for `cookie`. */
export async function createAstroSession(options: {
	cookies: AstroCookies;
	cookie?: string | { name?: string; secure?: boolean };
	storage: Map<string, string>;
	runtimeMode?: "production" | "development";
}): Promise<TestSession> {
	const { AstroSession, PERSIST_SYMBOL } = await loadAstroModule<{
		AstroSession: new (init: Record<string, unknown>) => Omit<TestSession, "persist">;
		PERSIST_SYMBOL: symbol;
	}>("core/session/runtime.js");
	const { storage } = options;
	const session = new AstroSession({
		cookies: options.cookies,
		config: { driver: "test", cookie: options.cookie },
		runtimeMode: options.runtimeMode ?? "production",
		// unstorage parses stored JSON on read; the session layer expects that.
		mockStorage: {
			get: async (key: string) => {
				const value = storage.get(key);
				return value === undefined ? null : JSON.parse(value);
			},
			setItem: async (key: string, value: string) => void storage.set(key, value),
			removeItem: async (key: string) => void storage.delete(key),
		},
		logger: { error: () => {} },
	});
	return Object.assign(session, {
		persist: () => Reflect.get(session, PERSIST_SYMBOL).call(session) as Promise<void>,
	});
}

/** The `Cookie` request header for `cookies`. */
export function cookieHeader(cookies: Record<string, string>): string {
	return Object.entries(cookies)
		.map(([name, value]) => `${name}=${value}`)
		.join("; ");
}

/** Parsed `Set-Cookie` headers, keyed by cookie name. */
export function parseSetCookies(headers: Iterable<string>): Map<string, SetCookie> {
	const result = new Map<string, SetCookie>();
	for (const header of headers) {
		const [pair = "", ...attributes] = header.split("; ");
		const eq = pair.indexOf("=");
		const name = pair.slice(0, eq);
		const parsed: SetCookie = { value: pair.slice(eq + 1), attributes: {} };
		for (const attribute of attributes) {
			const [key = "", value = ""] = attribute.split("=");
			parsed.attributes[key.toLowerCase()] = value || true;
		}
		result.set(name, parsed);
	}
	return result;
}

export interface SetCookie {
	value: string;
	attributes: Record<string, string | true>;
}
