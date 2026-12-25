import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	type AdminDateLocaleManifest,
	type AdminLocaleManifest,
	createAdminDateLocaleSsrPlugin,
	createAdminLocaleResolverPlugin,
	readAdminDateLocaleManifest,
	readAdminLocaleManifest,
	readAdminServerLocaleManifest,
	resolveAdminLocales,
} from "../../../../src/astro/integration/admin-locales.js";
import { resolveAdminDist } from "../../../../src/astro/integration/vite-config.js";

// Vite/Rollup type hook fields as `T | { handler: T }`; this plugin uses the plain form.
function unwrapHook<T>(hook: T | { handler: T } | null | undefined): T {
	if (hook == null) throw new Error("Hook is not defined");
	if (typeof hook === "object" && "handler" in hook) return hook.handler;
	return hook;
}

describe("readAdminLocaleManifest", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-admin-locales-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function writeManifest(contents: string) {
		writeFileSync(join(dir, "locales-manifest.json"), contents);
	}

	it("maps every catalog the installed admin package ships, including en", () => {
		const manifest = readAdminLocaleManifest(resolveAdminDist());
		expect(Object.keys(manifest)).toEqual(
			expect.arrayContaining(["en", "de", "sr-Latn", "es-419"]),
		);
	});

	it("throws when the manifest is missing", () => {
		expect(() => readAdminLocaleManifest(dir)).toThrow(
			/admin locale manifest .* could not be read/,
		);
	});

	it("throws when the manifest is not JSON", () => {
		writeManifest("not json");
		expect(() => readAdminLocaleManifest(dir)).toThrow(/could not be read/);
	});

	it.each([
		["a non-object", "[]"],
		["no locales map", "{}"],
		["non-string chunk names", JSON.stringify({ locales: { en: 1 } })],
		["no en catalog", JSON.stringify({ locales: { de: "messages-de.js" } })],
	])("throws when the manifest has %s", (_label, contents) => {
		writeManifest(contents);
		expect(() => readAdminLocaleManifest(dir)).toThrow(/admin locale manifest .* is invalid/);
	});

	it("throws when a listed chunk does not exist", () => {
		writeFileSync(join(dir, "messages-en.js"), "");
		writeManifest(JSON.stringify({ locales: { en: "messages-en.js", de: "messages-de.js" } }));
		expect(() => readAdminLocaleManifest(dir)).toThrow(
			'lists "messages-de.js" for "de", but that file does not exist',
		);
	});
});

describe("readAdminServerLocaleManifest", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-admin-server-locales-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("maps every server catalog the installed admin package ships, matching the full locale manifest", () => {
		const adminDist = resolveAdminDist();
		const fullManifest = readAdminLocaleManifest(adminDist);
		const serverManifest = readAdminServerLocaleManifest(adminDist);
		expect(serverManifest).toBeDefined();
		expect(Object.keys(serverManifest ?? {}).toSorted()).toEqual(
			Object.keys(fullManifest).toSorted(),
		);
	});

	it("returns undefined when an older manifest omits serverLocales", () => {
		writeFileSync(join(dir, "locales-manifest.json"), JSON.stringify({ locales: { en: "en.js" } }));
		expect(readAdminServerLocaleManifest(dir)).toBeUndefined();
	});

	it.each([
		[
			"non-string chunk names",
			JSON.stringify({ locales: { en: "en.js" }, serverLocales: { en: 1 } }),
		],
		[
			"no en catalog",
			JSON.stringify({ locales: { en: "en.js" }, serverLocales: { de: "s-de.js" } }),
		],
	])("throws when serverLocales has %s", (_label, contents) => {
		writeFileSync(join(dir, "locales-manifest.json"), contents);
		expect(() => readAdminServerLocaleManifest(dir)).toThrow(/admin locale manifest .* is invalid/);
	});

	it("throws when a listed server chunk does not exist", () => {
		writeFileSync(join(dir, "server-messages-en.js"), "");
		writeFileSync(
			join(dir, "locales-manifest.json"),
			JSON.stringify({
				locales: { en: "messages-en.js" },
				serverLocales: { en: "server-messages-en.js", de: "server-messages-de.js" },
			}),
		);
		expect(() => readAdminServerLocaleManifest(dir)).toThrow(
			'lists "server-messages-de.js" for "de", but that file does not exist',
		);
	});
});

describe("readAdminDateLocaleManifest", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-admin-date-locales-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("maps admin locale codes to their react-day-picker specifiers", () => {
		const dateLocales = readAdminDateLocaleManifest(resolveAdminDist());
		expect(dateLocales).toMatchObject({
			de: "react-day-picker/locale/de",
			fa: "react-day-picker/locale/fa-IR",
			"pt-PT": "react-day-picker/locale/pt",
			"es-419": "react-day-picker/locale/es",
		});
	});

	it("returns undefined when an older manifest omits dateLocales", () => {
		writeFileSync(join(dir, "locales-manifest.json"), JSON.stringify({ locales: { en: "en.js" } }));
		expect(readAdminDateLocaleManifest(dir)).toBeUndefined();
	});

	it("throws when dateLocales is malformed", () => {
		writeFileSync(
			join(dir, "locales-manifest.json"),
			JSON.stringify({ locales: { en: "en.js" }, dateLocales: { de: 123 } }),
		);
		expect(() => readAdminDateLocaleManifest(dir)).toThrow(/admin locale manifest .* is invalid/);
	});
});

describe("resolveAdminLocales", () => {
	const available = ["en", "de", "en-GB", "es-419", "sr-Latn", "pt-BR"];

	it("adds en when it is not listed", () => {
		expect(resolveAdminLocales(["de"], available)).toEqual(["en", "de"]);
	});

	it("resolves an empty list to en", () => {
		expect(resolveAdminLocales([], available)).toEqual(["en"]);
	});

	it("puts en first and drops duplicates", () => {
		expect(resolveAdminLocales(["de", "en", "de"], available)).toEqual(["en", "de"]);
	});

	it("matches codes regardless of case and whitespace, returning the admin's codes", () => {
		expect(resolveAdminLocales(["EN-gb", " sr-latn ", "es-419"], available)).toEqual([
			"en",
			"en-GB",
			"sr-Latn",
			"es-419",
		]);
	});

	it("names every unknown code and lists the available codes", () => {
		expect(() => resolveAdminLocales(["de", "xx", "!!!", "fr"], available)).toThrow(
			'Unknown admin locales in `admin.locales`: "xx", "!!!", "fr". ' +
				"Available locales: de, en, en-GB, es-419, pt-BR, sr-Latn.",
		);
	});

	it("rejects a value that is not an array", () => {
		expect(() => resolveAdminLocales("de", available)).toThrow("must be an array");
	});
});

describe("createAdminLocaleResolverPlugin", () => {
	const manifest: AdminLocaleManifest = {
		en: "messages-en.js",
		de: "messages-de.js",
		fr: "messages-fr.js",
		"sr-Latn": "messages-sr.js",
	};

	const serverManifest: AdminLocaleManifest = {
		en: "server-messages-en.js",
		de: "server-messages-de.js",
		fr: "server-messages-fr.js",
		"sr-Latn": "server-messages-sr.js",
	};

	function resolveWith(
		options: {
			adminDistPath: string;
			adminSourcePath?: string;
			locales: string[];
			serverManifest?: AdminLocaleManifest;
		},
		source: string,
		importer: string,
	) {
		const plugin = createAdminLocaleResolverPlugin({ ...options, manifest });
		const resolveId = unwrapHook(plugin.resolveId);
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the hook does not use its Rollup context.
		return resolveId.call({} as never, source, importer, { attributes: {}, isEntry: false });
	}

	describe("with the built admin package", () => {
		const adminDistPath = "/site/node_modules/@emdash-cms/admin/dist";
		const importer = `${adminDistPath}/loadMessages-abc.js`;
		const serverImporter = `${adminDistPath}/loadServerMessages-abc.js`;
		const options = { adminDistPath, locales: ["en", "de"], serverManifest };

		it("resolves an excluded catalog chunk to the en chunk", () => {
			expect(resolveWith(options, "./messages-fr.js", importer)).toBe(
				`${adminDistPath}/messages-en.js`,
			);
			expect(resolveWith(options, "./messages-sr.js", importer)).toBe(
				`${adminDistPath}/messages-en.js`,
			);
			expect(resolveWith(options, "./server-messages-fr.js", serverImporter)).toBe(
				`${adminDistPath}/server-messages-en.js`,
			);
		});

		it("leaves listed catalog chunks alone", () => {
			expect(resolveWith(options, "./messages-de.js", importer)).toBeUndefined();
			expect(resolveWith(options, "./messages-en.js", importer)).toBeUndefined();
			expect(resolveWith(options, "./server-messages-de.js", serverImporter)).toBeUndefined();
			expect(resolveWith(options, "./server-messages-en.js", serverImporter)).toBeUndefined();
		});

		it("leaves other imports alone", () => {
			expect(resolveWith(options, "./index.js", importer)).toBeUndefined();
			expect(resolveWith(options, "./messages-fr.js", "/site/src/pages/index.js")).toBeUndefined();
			expect(resolveWith(options, "react", importer)).toBeUndefined();
		});

		it("strips query and hash before matching hashed chunk imports", () => {
			expect(resolveWith(options, "./messages-fr.js?v=abc", importer)).toBe(
				`${adminDistPath}/messages-en.js`,
			);
			expect(resolveWith(options, "./messages-fr.js#polyfill", importer)).toBe(
				`${adminDistPath}/messages-en.js`,
			);
		});

		it("matches a Windows dist path against Vite's forward-slash importer", () => {
			const windowsOptions = {
				adminDistPath: "C:\\site\\node_modules\\@emdash-cms\\admin\\dist",
				locales: ["en"],
			};
			expect(
				resolveWith(
					windowsOptions,
					"./messages-fr.js",
					"C:/site/node_modules/@emdash-cms/admin/dist/loadMessages-abc.js",
				),
			).toBe("C:/site/node_modules/@emdash-cms/admin/dist/messages-en.js");
		});
	});

	describe("with the admin source in dev", () => {
		const adminDistPath = "/repo/packages/admin/dist";
		const adminSourcePath = "/repo/packages/admin/src";
		const importer = `${adminSourcePath}/locales/loadMessages.ts`;
		const options = { adminDistPath, adminSourcePath, locales: ["en", "de"] };

		it("resolves an excluded source catalog to the compiled en catalog", () => {
			expect(resolveWith(options, "./fr/messages.mjs", importer)).toBe(
				`${adminDistPath}/locales/en/messages.mjs`,
			);
			expect(resolveWith(options, "./sr-Latn/messages.mjs", importer)).toBe(
				`${adminDistPath}/locales/en/messages.mjs`,
			);
			expect(
				resolveWith(
					options,
					"./fr/server-messages.mjs",
					`${adminSourcePath}/locales/loadServerMessages.ts`,
				),
			).toBe(`${adminDistPath}/locales/en/server-messages.mjs`);
		});

		it("leaves listed source catalogs alone", () => {
			expect(resolveWith(options, "./de/messages.mjs", importer)).toBeUndefined();
			expect(resolveWith(options, "./en/messages.mjs", importer)).toBeUndefined();
			expect(
				resolveWith(
					options,
					"./de/server-messages.mjs",
					`${adminSourcePath}/locales/loadServerMessages.ts`,
				),
			).toBeUndefined();
		});

		it("strips query and hash before matching source catalog imports", () => {
			expect(resolveWith(options, "./fr/messages.mjs?import", importer)).toBe(
				`${adminDistPath}/locales/en/messages.mjs`,
			);
			expect(resolveWith(options, "./fr/messages.mjs#t=1", importer)).toBe(
				`${adminDistPath}/locales/en/messages.mjs`,
			);
		});
	});

	describe("date locale pruning", () => {
		const adminDistPath = "/site/node_modules/@emdash-cms/admin/dist";
		const importer = `${adminDistPath}/locales-abc.js`;
		const dateLocales: AdminDateLocaleManifest = {
			de: "react-day-picker/locale/de",
			fa: "react-day-picker/locale/fa-IR",
			fr: "react-day-picker/locale/fr",
		};

		it("stubs excluded date locales for admin importers and keeps allowed ones", () => {
			const plugin = createAdminLocaleResolverPlugin({
				adminDistPath,
				locales: ["en", "de"],
				manifest,
				dateLocales,
			});
			const resolveId = unwrapHook(plugin.resolveId);
			const resolve = (source: string, from = importer) =>
				// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the hook does not use its Rollup context.
				resolveId.call({} as never, source, from, { attributes: {}, isEntry: false });

			expect(resolve("react-day-picker/locale/fr")).toBe("\0emdash-empty-date-locale");
			expect(resolve("react-day-picker/locale/fa-IR")).toBe("\0emdash-empty-date-locale");
			expect(resolve("react-day-picker/locale/de")).toBeUndefined();
			expect(resolve("react-day-picker/locale/en-US")).toBeUndefined();
			expect(resolve("react-day-picker/locale/fr", "/site/src/pages/index.ts")).toBeUndefined();
		});
	});
});

describe("createAdminDateLocaleSsrPlugin", () => {
	const adminDistPath = "/site/node_modules/@emdash-cms/admin/dist";
	const importer = `${adminDistPath}/locales-abc.js`;

	it("stubs dynamic admin date locales on SSR via resolveOptions.ssr or server environment", () => {
		const plugin = createAdminDateLocaleSsrPlugin({ adminDistPath });
		const resolveId = unwrapHook(plugin.resolveId);
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal hook context for unit testing.
		const emptyCtx = {} as never;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Vite environment context.
		const serverCtx = { environment: { config: { consumer: "server" } } } as never;

		expect(
			resolveId.call(emptyCtx, "react-day-picker/locale/fr", importer, {
				attributes: {},
				isEntry: false,
				ssr: true,
			}),
		).toBe("\0emdash-empty-date-locale");

		expect(
			resolveId.call(serverCtx, "react-day-picker/locale/de", importer, {
				attributes: {},
				isEntry: false,
			}),
		).toBe("\0emdash-empty-date-locale");

		// Keeps en-US, client builds, and non-admin importers untouched.
		expect(
			resolveId.call(emptyCtx, "react-day-picker/locale/en-US", importer, {
				attributes: {},
				isEntry: false,
				ssr: true,
			}),
		).toBeUndefined();
		expect(
			resolveId.call(emptyCtx, "react-day-picker/locale/fr", importer, {
				attributes: {},
				isEntry: false,
				ssr: false,
			}),
		).toBeUndefined();
		expect(
			resolveId.call(emptyCtx, "react-day-picker/locale/fr", "/site/src/pages/index.ts", {
				attributes: {},
				isEntry: false,
				ssr: true,
			}),
		).toBeUndefined();
	});
});

describe("admin locale runtime config", () => {
	afterEach(async () => {
		vi.unstubAllGlobals();
		// oxlint-disable-next-line typescript/await-thenable -- vi.resetModules returns Promise<void>
		await vi.resetModules();
	});

	async function importLocaleConfig() {
		// oxlint-disable-next-line typescript/await-thenable -- vi.resetModules returns Promise<void>
		await vi.resetModules();
		return import("@emdash-cms/admin/locales/config");
	}

	it("applies no allowlist when loaded without the Vite define", async () => {
		const { SUPPORTED_LOCALE_CODES, resolveLocale } = await importLocaleConfig();
		expect(SUPPORTED_LOCALE_CODES.has("en")).toBe(true);
		expect(SUPPORTED_LOCALE_CODES.has("de")).toBe(true);
		expect(SUPPORTED_LOCALE_CODES.has("ja")).toBe(true);
		const request = new Request("https://example.com", { headers: { "accept-language": "fr" } });
		expect(resolveLocale(request)).toBe("fr");
	});

	it("applies no allowlist when the define is null", async () => {
		vi.stubGlobal("__EMDASH_ADMIN_LOCALES__", null);
		const { SUPPORTED_LOCALE_CODES } = await importLocaleConfig();
		expect(SUPPORTED_LOCALE_CODES.has("de")).toBe(true);
		expect(SUPPORTED_LOCALE_CODES.has("ja")).toBe(true);
	});

	it("offers only the allowlisted locales when the define is set", async () => {
		vi.stubGlobal("__EMDASH_ADMIN_LOCALES__", ["en", "de"]);
		const { SUPPORTED_LOCALES, resolveLocale } = await importLocaleConfig();
		expect(SUPPORTED_LOCALES.map((locale) => locale.code)).toEqual(["en", "de"]);
		const french = new Request("https://example.com", { headers: { "accept-language": "fr" } });
		expect(resolveLocale(french)).toBe("en");
		const german = new Request("https://example.com", { headers: { "accept-language": "de" } });
		expect(resolveLocale(german)).toBe("de");
	});
});
