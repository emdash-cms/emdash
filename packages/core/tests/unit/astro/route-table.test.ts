/**
 * The route table EmDash injects, per configuration.
 *
 * The snapshot shows the full table for the default build and, for every
 * other configuration, the routes it adds or removes relative to that
 * default. Adding a route, or changing which configuration it belongs to,
 * shows up as a snapshot diff.
 */

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { injectRoutes, type InjectRoutesOptions } from "../../../src/astro/integration/routes.js";

const ROUTES_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../src/astro/routes");
const ARTIFACT_SEGMENT = /_([^_/]+)_/g;
const COMPILED_EXTENSION = /\.mjs$/;

/**
 * Route files that no configuration injects, and why. Every other file
 * under src/astro/routes must be injected by at least one configuration
 * below.
 */
const NOT_INJECTED: Record<string, string> = {
	"PluginRegistry.tsx": "admin shell component imported by admin.astro",
	"api/import/wordpress/rewrite-url-helpers.ts": "helper module for rewrite-urls.ts",
};
/** Handlers dispatched by `api/admin/transfer/[...path].ts`. */
const TRANSFER_DISPATCHED = "api/admin/transfer/";

const AUTH_PROVIDER = {
	routes: [
		{ pattern: "/_emdash/api/auth/example/login", entrypoint: "@example/auth/routes/login" },
		{ pattern: "/_emdash/api/auth/example/callback", entrypoint: "@example/auth/routes/callback" },
	],
};

const DEFAULT_BUILD: InjectRoutesOptions = { command: "build" };

const CONFIGURATIONS: Record<string, InjectRoutesOptions> = {
	"astro dev": { command: "dev" },
	"astro dev on the Cloudflare adapter": { command: "dev", cloudflareDevScheduler: true },
	"astro preview": { command: "preview" },
	"external auth": { command: "build", externalAuth: true },
	"external auth under astro dev": { command: "dev", externalAuth: true },
	"auth provider": { command: "build", authProviders: [AUTH_PROVIDER] },
	marketplace: { command: "build", marketplace: true },
	"mcp disabled": { command: "build", mcp: false },
};

/** Maps an injected entrypoint back to its file under src/astro/routes. */
function sourceRoute(entrypoint: string): string {
	const normalized = entrypoint.replaceAll("\\", "/");
	const marker = "astro/routes/";
	const index = normalized.lastIndexOf(marker);
	if (index === -1) return entrypoint;
	const rel = normalized.slice(index + marker.length);
	if (rel.endsWith(".astro")) return rel;
	const base = rel.replace(COMPILED_EXTENSION, "").replace(ARTIFACT_SEGMENT, "[$1]");
	return existsSync(join(ROUTES_DIR, `${base}.ts`)) ? `${base}.ts` : `${base}.tsx`;
}

function routeTable(options: InjectRoutesOptions): string[] {
	const lines: string[] = [];
	injectRoutes(
		(route) => lines.push(`${route.pattern}  ${sourceRoute(route.entrypoint)}`),
		options,
	);
	return lines;
}

function difference(from: string[], to: string[]): string[] {
	const fromSet = new Set(from);
	const toSet = new Set(to);
	return [
		...to.filter((line) => !fromSet.has(line)).map((line) => `+ ${line}`),
		...from.filter((line) => !toSet.has(line)).map((line) => `- ${line}`),
	];
}

function routeFiles(): string[] {
	return readdirSync(ROUTES_DIR, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(ROUTES_DIR, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
		.toSorted();
}

describe("injected route table", () => {
	const defaultTable = routeTable(DEFAULT_BUILD);

	it("matches the snapshot for the default build", () => {
		expect(defaultTable.join("\n")).toMatchSnapshot();
	});

	it.each(Object.entries(CONFIGURATIONS))("matches the snapshot for %s", (_name, options) => {
		expect(difference(defaultTable, routeTable(options)).join("\n")).toMatchSnapshot();
	});

	it("injects every route file under some configuration or lists why it is not", () => {
		const injected = new Set<string>();
		for (const options of [DEFAULT_BUILD, ...Object.values(CONFIGURATIONS)]) {
			for (const line of routeTable(options)) injected.add(line.split("  ")[1]!);
		}

		const unaccounted = routeFiles().filter(
			(file) =>
				!injected.has(file) &&
				!(file in NOT_INJECTED) &&
				!(file.startsWith(TRANSFER_DISPATCHED) && file !== "api/admin/transfer/[...path].ts"),
		);
		expect(unaccounted).toEqual([]);

		const listedButInjected = Object.keys(NOT_INJECTED).filter((file) => injected.has(file));
		expect(listedButInjected).toEqual([]);
	});

	it("points every injected route at a file that exists", () => {
		for (const options of [DEFAULT_BUILD, ...Object.values(CONFIGURATIONS)]) {
			for (const line of routeTable(options)) {
				const file = line.split("  ")[1]!;
				if (file.startsWith("@example/")) continue;
				expect(existsSync(join(ROUTES_DIR, file)), line).toBe(true);
			}
		}
	});
});
