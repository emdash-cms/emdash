import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	isTranslationCatalog,
	isTranslationOnly,
	unexpectedTranslationFiles,
} from "./translation-scope.mjs";

describe("translation scope", () => {
	it("recognizes translation catalogs", () => {
		assert.equal(isTranslationCatalog("packages/admin/src/locales/pt-BR/messages.po"), true);
		assert.equal(isTranslationCatalog("packages/admin/src/locales/locales.ts"), false);
		assert.equal(isTranslationCatalog("packages/admin/src/locales/de/nested/messages.po"), false);
	});

	it("accepts catalogs with locale registration and a changeset", () => {
		assert.deepEqual(
			unexpectedTranslationFiles([
				"packages/admin/src/locales/pt-PT/messages.po",
				"packages/admin/src/locales/locales.ts",
				"packages/admin/src/locales/day-picker.ts",
				".changeset/european-portuguese-admin-locale.md",
			]),
			[],
		);
	});

	it("lists other files changed alongside a catalog", () => {
		assert.deepEqual(
			unexpectedTranslationFiles([
				"packages/admin/src/locales/pt-PT/messages.po",
				"packages/admin/src/components/settings/GeneralSettings.tsx",
				"packages/admin/tests/lib/locales.test.ts",
				".changeset/nested/not-a-changeset.md",
			]),
			[
				"packages/admin/src/components/settings/GeneralSettings.tsx",
				"packages/admin/tests/lib/locales.test.ts",
				".changeset/nested/not-a-changeset.md",
			],
		);
	});

	it("does not apply when no catalog changed", () => {
		assert.deepEqual(
			unexpectedTranslationFiles(["packages/admin/src/components/Editor.tsx", ".changeset/a.md"]),
			[],
		);
	});

	it("treats catalogs with locale registration and a changeset as translation-only", () => {
		const paths = [
			"packages/admin/src/locales/pt-PT/messages.po",
			"packages/admin/src/locales/locales.ts",
			"packages/admin/src/locales/day-picker.ts",
			".changeset/european-portuguese-admin-locale.md",
		];
		assert.equal(isTranslationOnly(paths, paths.length), true);
	});

	it("does not treat a catalog with other changes as translation-only", () => {
		const paths = [
			"packages/admin/src/locales/de/messages.po",
			"packages/admin/src/components/Editor.tsx",
		];
		assert.equal(isTranslationOnly(paths, paths.length), false);
	});

	it("does not treat a PR without a catalog as translation-only", () => {
		const paths = ["packages/admin/src/locales/locales.ts", ".changeset/a.md"];
		assert.equal(isTranslationOnly(paths, paths.length), false);
	});

	it("does not treat a truncated file list as translation-only", () => {
		const listed = ["packages/admin/src/locales/de/messages.po"];
		assert.equal(isTranslationOnly(listed, 3001), false);
	});
});
