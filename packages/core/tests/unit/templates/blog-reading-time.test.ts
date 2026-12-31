import { describe, expect, it, vi } from "vitest";

import { getReadingTime } from "../../../../../templates/blog/src/utils/reading-time";

function makeContent(text: string) {
	return [
		{
			_type: "block",
			children: [{ _type: "span", text }],
		},
	];
}

describe("blog template reading time", () => {
	it("keeps word-based reading time for English content", () => {
		expect(getReadingTime(makeContent("word ".repeat(200)))).toBe(1);
	});

	it("counts CJK content by character length", () => {
		expect(getReadingTime(makeContent("日".repeat(2000)))).toBe(4);
	});

	it("adds English words and CJK characters for mixed-language posts", () => {
		expect(getReadingTime(makeContent(`${"word ".repeat(100)}${"日".repeat(500)}`))).toBe(2);
	});

	describe("scripts written without spaces between words", () => {
		it("reads Thai by word, not by space-separated phrase", () => {
			// Each "ฉันกินข้าว" is three words. Split on spaces, the 100 phrases are 100
			// words and report 1 minute; as 300 words they take 2.
			expect(getReadingTime(makeContent("ฉันกินข้าว ".repeat(100)))).toBe(2);
			expect(getReadingTime(makeContent("ฉันกินข้าว".repeat(100)))).toBe(2);
		});

		it.each([
			["Lao", "ຂ້ອຍກິນເຂົ້າກັບປາ"],
			["Khmer", "ខ្ញុំញ៉ាំបាយជាមួយត្រី"],
			["Burmese", "ကျွန်တော်ထမင်းစားတယ်"],
		])("reads %s by word, not by space-separated phrase", (_script, phrase) => {
			// 200 phrases are 200 words, 1 minute, when split on spaces.
			expect(getReadingTime(makeContent(`${phrase} `.repeat(200)))).toBeGreaterThan(1);
		});

		it("adds Thai words, English words and CJK characters for mixed posts", () => {
			// 100 English words and 50 Thai phrases of three words are 250 words (1.25
			// minutes), plus 400 CJK characters (0.8): 3 minutes. Split on spaces the
			// Thai phrases are 50 words and the total is 1.55, or 2 minutes.
			const text = `${"word ".repeat(100)}${"ฉันกินข้าว ".repeat(50)}${"日".repeat(400)}`;
			expect(getReadingTime(makeContent(text))).toBe(3);
		});

		it("reuses one word segmenter across duplicated copies of the module", async () => {
			const segmenter = vi.spyOn(Intl, "Segmenter");
			try {
				vi.resetModules();
				const first = await import("../../../../../templates/blog/src/utils/reading-time");
				first.getReadingTime(makeContent("ฉันกินข้าว"));
				segmenter.mockClear();

				vi.resetModules();
				const second = await import("../../../../../templates/blog/src/utils/reading-time");
				second.getReadingTime(makeContent("ฉันกินข้าว"));
				expect(segmenter).not.toHaveBeenCalled();
			} finally {
				segmenter.mockRestore();
			}
		});

		it("leaves other text counted by whitespace, even next to Thai", () => {
			// 150 hyphenated words and one Thai phrase are 153 words, 1 minute. Segmenting
			// the hyphenated words too would make them 300, and 2 minutes.
			expect(getReadingTime(makeContent(`${"well-known ".repeat(150)}ฉันกินข้าว`))).toBe(1);
		});
	});
});
