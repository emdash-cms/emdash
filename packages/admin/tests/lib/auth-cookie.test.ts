import { afterEach, describe, expect, it } from "vitest";

import { clearAuthCookie, readAuthCookie, writeAuthCookie } from "../../src/lib/auth-cookie";

describe("auth cookies in the browser", () => {
	afterEach(() => {
		clearAuthCookie("emdash_test", "/");
	});

	it("reads a cookie under its unprefixed name, as set before the upgrade or over HTTP", () => {
		document.cookie = "emdash_test=old; Path=/";

		expect(readAuthCookie("emdash_test")).toBe("old");
	});

	it("reads back what it writes, value intact, until cleared", () => {
		writeAuthCookie("emdash_test", "a%3Db", { unprefixedPath: "/", maxAge: 60, sameSite: "Lax" });
		expect(readAuthCookie("emdash_test")).toBe("a%3Db");

		clearAuthCookie("emdash_test", "/");
		expect(readAuthCookie("emdash_test")).toBeUndefined();
	});
});
