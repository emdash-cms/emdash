import { I18n } from "@lingui/core";
import { describe, expect, test, vi } from "vitest";

import { loadMessages } from "../../src/locales/loadMessages.js";
import {
	loadServerMessages,
	loadVisualEditingToolbarLabels,
	translateAdminShellStrings,
	translateVisualEditingToolbarLabels,
} from "../../src/locales/server.js";

describe("translateAdminShellStrings", () => {
	test("defaults to EmDash in English when siteName is omitted or blank", () => {
		expect(translateAdminShellStrings("en", {})).toEqual({
			pageTitle: "EmDash Admin",
			loading: "Loading EmDash...",
			loadFailed: "Could not load EmDash. Reload the page to try again.",
			reload: "Reload",
		});
		expect(translateAdminShellStrings("en", {}, "   ")).toEqual({
			pageTitle: "EmDash Admin",
			loading: "Loading EmDash...",
			loadFailed: "Could not load EmDash. Reload the page to try again.",
			reload: "Reload",
		});
	});

	test("interpolates a trimmed custom siteName", () => {
		expect(translateAdminShellStrings("en", {}, "  Acme  ")).toEqual({
			pageTitle: "Acme Admin",
			loading: "Loading Acme...",
			loadFailed: "Could not load Acme. Reload the page to try again.",
			reload: "Reload",
		});
	});

	test("resolves compiled Lingui messages in LTR and RTL locales", () => {
		expect(
			translateAdminShellStrings(
				"es-419",
				{
					"adminShell.pageTitle": ["Administración de ", ["siteName"]],
					"adminShell.loading": ["Cargando ", ["siteName"], "..."],
					"adminShell.loadFailed": ["No se pudo cargar ", ["siteName"], "."],
					"adminShell.reload": "Recargar",
				},
				"Gaucho en Red",
			),
		).toEqual({
			pageTitle: "Administración de Gaucho en Red",
			loading: "Cargando Gaucho en Red...",
			loadFailed: "No se pudo cargar Gaucho en Red.",
			reload: "Recargar",
		});

		expect(
			translateAdminShellStrings("ar", {
				"adminShell.pageTitle": ["لوحة تحكم ", ["siteName"]],
				"adminShell.loading": ["جارٍ تحميل ", ["siteName"], "..."],
				"adminShell.loadFailed": ["تعذر تحميل ", ["siteName"], "."],
				"adminShell.reload": "إعادة التحميل",
			}),
		).toEqual({
			pageTitle: "لوحة تحكم EmDash",
			loading: "جارٍ تحميل EmDash...",
			loadFailed: "تعذر تحميل EmDash.",
			reload: "إعادة التحميل",
		});
	});

	test("falls back to the English source when catalog entries are missing", () => {
		expect(translateAdminShellStrings("fr", {}, "Mon Site")).toEqual({
			pageTitle: "Mon Site Admin",
			loading: "Loading Mon Site...",
			loadFailed: "Could not load Mon Site. Reload the page to try again.",
			reload: "Reload",
		});
	});

	test("interpolates fallback strings without Lingui's runtime message compiler", () => {
		// Production builds omit Lingui's runtime ICU compiler; fallback defaults
		// must already be compiled so `{siteName}` interpolates with no warning.
		const compilerSpy = vi
			.spyOn(I18n.prototype, "setMessagesCompiler")
			.mockImplementation(function (this: I18n) {
				return this;
			});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			expect(translateAdminShellStrings("fr", {}, "Mon Site")).toEqual({
				pageTitle: "Mon Site Admin",
				loading: "Loading Mon Site...",
				loadFailed: "Could not load Mon Site. Reload the page to try again.",
				reload: "Reload",
			});
			expect(
				translateAdminShellStrings("es-419", {
					"adminShell.pageTitle": "",
					"adminShell.loading": [],
					"adminShell.loadFailed": "",
					"adminShell.reload": "",
				}),
			).toEqual({
				pageTitle: "EmDash Admin",
				loading: "Loading EmDash...",
				loadFailed: "Could not load EmDash. Reload the page to try again.",
				reload: "Reload",
			});
			expect(warnSpy).not.toHaveBeenCalled();
		} finally {
			warnSpy.mockRestore();
			compilerSpy.mockRestore();
		}
	});
});

describe("loadServerMessages", () => {
	test("loads a strict subset of the full catalog containing admin shell and toolbar strings", async () => {
		const [serverDe, fullDe] = await Promise.all([loadServerMessages("de"), loadMessages("de")]);
		const serverKeys = Object.keys(serverDe);
		const fullKeys = Object.keys(fullDe);

		expect(serverKeys.length).toBeGreaterThan(0);
		expect(serverKeys.length).toBeLessThan(fullKeys.length);
		expect(serverDe["adminShell.pageTitle"]).toBeDefined();
		expect(serverDe["adminShell.pageTitle"]).toEqual(fullDe["adminShell.pageTitle"]);
		expect(serverDe["visualEditing.publish"]).toBeDefined();
		expect(serverDe["visualEditing.publish"]).toEqual(fullDe["visualEditing.publish"]);
		for (const key of serverKeys) {
			expect(serverDe[key]).toEqual(fullDe[key]);
		}
	});

	test("falls back to English for unknown locales", async () => {
		const [fallback, english] = await Promise.all([
			loadServerMessages("xx-XX"),
			loadServerMessages("en"),
		]);
		expect(fallback).toEqual(english);
	});

	test("loadVisualEditingToolbarLabels matches the full catalog output for German including plurals", async () => {
		const [serverDe, fullDe, deLabels, enLabels] = await Promise.all([
			loadServerMessages("de"),
			loadMessages("de"),
			loadVisualEditingToolbarLabels(
				new Request("https://example.com/", { headers: { "accept-language": "de" } }),
			),
			loadVisualEditingToolbarLabels(
				new Request("https://example.com/", { headers: { "accept-language": "en" } }),
			),
		]);
		expect(deLabels.publish).toBeTruthy();
		expect(deLabels.publish).not.toBe(enLabels.publish);
		expect(deLabels.showMoreReplies.forms.other).toBeTruthy();
		expect(deLabels).toEqual(translateVisualEditingToolbarLabels(fullDe, "de"));
		expect(translateAdminShellStrings("de", serverDe, "Acme")).toEqual(
			translateAdminShellStrings("de", fullDe, "Acme"),
		);
		expect(serverDe["visualEditing.showMoreReplies"]).toBeDefined();
		expect(serverDe["visualEditing.showMoreReplies"]).toEqual(
			fullDe["visualEditing.showMoreReplies"],
		);
	});
});
