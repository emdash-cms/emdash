// translation-scope.mjs -- which files a translation PR may change.

const TRANSLATION_CATALOG = /^packages\/admin\/src\/locales\/[^/]+\/messages\.po$/;
const CHANGESET = /^\.changeset\/[^/]+\.md$/;
const LOCALE_REGISTRATION = new Set([
	"packages/admin/src/locales/locales.ts",
	"packages/admin/src/locales/day-picker.ts",
]);

export function isTranslationCatalog(path) {
	return TRANSLATION_CATALOG.test(path);
}

function isTranslationFile(path) {
	return isTranslationCatalog(path) || CHANGESET.test(path) || LOCALE_REGISTRATION.has(path);
}

// The files that don't belong in a PR that changes a translation catalog, or an
// empty list when no catalog changed.
export function unexpectedTranslationFiles(paths) {
	if (!paths.some(isTranslationCatalog)) return [];
	return paths.filter((path) => !isTranslationFile(path));
}

// Whether a PR changes a translation catalog and nothing outside the translation
// scope. The pull request files API stops listing files past a limit, so a list
// shorter than the PR's changed file count can't show that a PR is translation-only.
export function isTranslationOnly(paths, changedFileCount) {
	if (paths.length !== changedFileCount) return false;
	return paths.some(isTranslationCatalog) && paths.every(isTranslationFile);
}
