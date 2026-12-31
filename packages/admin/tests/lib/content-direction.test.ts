import { describe, expect, it } from "vitest";

import { contentDirection } from "../../src/lib/content-direction";

const direction = (overrides: Partial<Parameters<typeof contentDirection>[0]>) =>
	contentDirection({ locale: "en", implicit: false, title: "", adminLocale: "en", ...overrides });

describe("contentDirection", () => {
	it("follows the entry's locale, not the admin's or the title's words", () => {
		expect(direction({ locale: "en", adminLocale: "ar" })).toBe("ltr");
		expect(direction({ locale: "ar", title: "EmDash 1.9" })).toBe("rtl");
	});

	it("knows locales the admin has no translation for", () => {
		expect(direction({ locale: "ps" })).toBe("rtl");
		expect(direction({ locale: "ku-Arab" })).toBe("rtl");
		expect(direction({ locale: "ku" })).toBe("ltr");
	});

	it("follows the title where the site configures no content language", () => {
		const site = { locale: "en", implicit: true };
		expect(direction({ ...site, title: "«2026» مرحبا" })).toBe("rtl");
		expect(direction({ ...site, title: "Hello", adminLocale: "ar" })).toBe("ltr");
		expect(direction({ ...site, title: "2026", adminLocale: "ar" })).toBe("rtl");
	});
});
