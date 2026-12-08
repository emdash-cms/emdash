import { afterEach, describe, expect, it, vi } from "vitest";

import { stripBasePath } from "../src/base-path.js";
import { isBlockedInPreview } from "../src/db/do-preview-routes.js";

describe("stripBasePath", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		["/", "/_emdash/api/settings", "/_emdash/api/settings"],
		["/cms/", "/cms/_emdash/api/settings", "/_emdash/api/settings"],
		["/cms/", "/cms__emdash/api/settings", "/cms__emdash/api/settings"],
		["/über/", "/%C3%BCber/_emdash/api/settings", "/_emdash/api/settings"],
		["/über/", "/%c3%bcber/_emdash/api/settings", "/_emdash/api/settings"],
		["/über/", "/%C3%BCber/_emdash/api/content/a%2Fb", "/_emdash/api/content/a%2Fb"],
		["/über/", "/%C3%BCber%2F_emdash/api/settings", "/%C3%BCber%2F_emdash/api/settings"],
		["/über/", "/%C3%BC%ZZber/_emdash/api/settings", "/%C3%BC%ZZber/_emdash/api/settings"],
		["/my blog/", "/my%20blog/_emdash/admin", "/_emdash/admin"],
		["/sites/über/", "/sites/%C3%BCber/_emdash/admin", "/_emdash/admin"],
	])("with base %s maps %s to %s", (base, pathname, expected) => {
		vi.stubEnv("BASE_URL", base);
		expect(stripBasePath(pathname)).toBe(expected);
	});

	it("blocks the admin in preview mode under a non-ASCII base", () => {
		vi.stubEnv("BASE_URL", "/über/");
		expect(isBlockedInPreview(new URL("https://example.com/über/_emdash/admin").pathname)).toBe(
			true,
		);
	});
});
