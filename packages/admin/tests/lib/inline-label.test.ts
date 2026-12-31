import { describe, expect, it } from "vitest";

import { inlineLabel } from "../../src/lib/inline-label";

describe("inlineLabel", () => {
	it.each([
		["Blog Posts", "blog posts"],
		["Étiquettes", "étiquettes"],
		["SDG", "SDG"],
		["Sustainable Development Goals (SDGs)", "sustainable development goals (SDGs)"],
		["GitHub Repos", "GitHub repos"],
		["A Q&A", "a Q&A"],
	])("writes %s as %s inside a sentence", (label, inline) => {
		expect(inlineLabel(label, "en")).toBe(inline);
	});

	it("keeps German nouns as written", () => {
		expect(inlineLabel("Kategorien", "de")).toBe("Kategorien");
		expect(inlineLabel("Kategorien", "de-AT")).toBe("Kategorien");
	});
});
