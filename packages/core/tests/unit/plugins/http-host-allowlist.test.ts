import { describe, expect, it } from "vitest";

import { assertPluginHttpHostAllowed } from "../../../src/plugins/context.js";

function allows(allowedHosts: string[], url: string): boolean {
	try {
		assertPluginHttpHostAllowed("test-plugin", allowedHosts, url);
		return true;
	} catch {
		return false;
	}
}

describe("plugin HTTP host allowlist", () => {
	it.each([
		[["api.example.com"], "https://api.example.com/x"],
		[["API.Example.com"], "https://api.example.com/x"],
		[["api.example.com."], "https://api.example.com/x"],
		[["*.example.com"], "https://cdn.example.com/x"],
		[["*.example.com"], "https://example.com/x"],
		[["*"], "https://anything.example.org/x"],
		[["93.184.216.34"], "https://93.184.216.34/x"],
		[["[2606:2800:220:1::]"], "https://[2606:2800:220:1::]/x"],
	])("%j allows %s", (allowedHosts, url) => {
		expect(allows(allowedHosts, url)).toBe(true);
	});

	it.each([
		["*."],
		["*.."],
		["."],
		[""],
		["*.*"],
		["**"],
		["*example.com"],
		["https://example.org"],
		["example.org/path"],
		["example.org:443"],
		[" example.org"],
		["example..org"],
	])("a malformed entry %j allows no host", (entry) => {
		expect(allows([entry], "https://example.org/x")).toBe(false);
		expect(allows([entry], "https://other.example.net/x")).toBe(false);
	});

	it("still applies the valid entries next to a malformed one", () => {
		expect(allows(["*.", "api.example.com"], "https://api.example.com/x")).toBe(true);
		expect(allows(["*.", "api.example.com"], "https://other.example.net/x")).toBe(false);
	});
});
