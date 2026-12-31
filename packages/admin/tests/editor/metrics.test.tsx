import { describe, it, expect } from "vitest";

import { getReadingTime } from "../../../../templates/blog/src/utils/reading-time";
import { calculateReadingTime, countWords } from "../../src/components/PortableTextEditor";

const words = (n: number) => "word ".repeat(n).trim();

describe("Editor Metrics", () => {
	describe("calculateReadingTime", () => {
		it("returns 0 minutes for empty document", () => {
			expect(calculateReadingTime("")).toBe(0);
		});

		it("returns 1 minute for less than 200 words", () => {
			expect(calculateReadingTime(words(1))).toBe(1);
			expect(calculateReadingTime(words(100))).toBe(1);
			expect(calculateReadingTime(words(199))).toBe(1);
		});

		it("returns 1 minute for exactly 200 words", () => {
			expect(calculateReadingTime(words(200))).toBe(1);
		});

		it("returns 2 minutes for 201-400 words", () => {
			expect(calculateReadingTime(words(201))).toBe(2);
			expect(calculateReadingTime(words(300))).toBe(2);
			expect(calculateReadingTime(words(400))).toBe(2);
		});

		it("returns correct reading time for larger documents", () => {
			expect(calculateReadingTime(words(1000))).toBe(5);
			expect(calculateReadingTime(words(1001))).toBe(6);
			expect(calculateReadingTime(words(2000))).toBe(10);
		});

		it("always rounds up (ceil)", () => {
			// 201 / 200 = 1.005, ceil = 2
			expect(calculateReadingTime(words(201))).toBe(2);
			// 401 / 200 = 2.005, ceil = 3
			expect(calculateReadingTime(words(401))).toBe(3);
		});

		it("counts CJK content by character, matching the published reading time", () => {
			// Without the CJK rate, a spaceless paragraph counts as one word and
			// collapses to "1 min read". 2000 / 500 = 4 minutes, the same result
			// as the published reading-time util's CJK test.
			expect(calculateReadingTime("日".repeat(2000))).toBe(4);
			expect(calculateReadingTime("中".repeat(1000))).toBe(2);
			expect(calculateReadingTime("한".repeat(2000))).toBe(4);
		});

		it("adds word-based and CJK reading time for mixed content", () => {
			// 200 words (1 min) + 500 CJK characters (1 min) = 2 minutes
			expect(calculateReadingTime(`${words(200)} ${"日".repeat(500)}`)).toBe(2);
		});

		it("reads Thai by word, not by space-separated phrase", () => {
			// Each "ฉันกินข้าว" is three words. Split on spaces, the 100 phrases are 100
			// words and report 1 minute; as 300 words they take 2.
			expect(calculateReadingTime("ฉันกินข้าว ".repeat(100))).toBe(2);
			expect(calculateReadingTime("ฉันกินข้าว".repeat(100))).toBe(2);
		});
	});

	describe("countWords", () => {
		it("counts space-separated words for word-based scripts", () => {
			expect(countWords("")).toBe(0);
			expect(countWords("hello world")).toBe(2);
		});

		it("counts CJK characters individually", () => {
			expect(countWords("日本語")).toBe(3);
			expect(countWords("中文测试")).toBe(4);
		});

		it("combines word-based and CJK counts", () => {
			expect(countWords("hello 日本")).toBe(3);
		});

		it("segments Thai, which is written without spaces between words", () => {
			expect(countWords("ฉันกินข้าว")).toBe(3);
			expect(countWords("ฉันกินข้าวกับปลา")).toBe(5);
			// Spaces separate phrases in Thai, not words.
			expect(countWords("ฉันกินข้าว ขอบคุณมาก")).toBe(5);
		});

		it.each([
			["Lao", "ຂ້ອຍກິນເຂົ້າກັບປາ"],
			["Khmer", "ខ្ញុំញ៉ាំបាយជាមួយត្រី"],
			["Burmese", "ကျွန်တော်ထမင်းစားတယ်"],
		])("segments %s, which is written without spaces between words", (_script, text) => {
			expect(countWords(text)).toBeGreaterThan(1);
		});

		it("counts a Thai sentence the same inside a mixed English and CJK paragraph", () => {
			expect(countWords("hello ฉันกินข้าว 日本")).toBe(1 + 3 + 2);
		});

		it("leaves other text counted by whitespace, even next to Thai", () => {
			// Hyphenated words, e-mail addresses and URLs stay one word each, as they do
			// without any Thai in the document.
			const english = "a well-known e-mail at https://example.com/a-b";
			expect(countWords(english)).toBe(5);
			expect(countWords(`${english} ฉันกินข้าว`)).toBe(5 + 3);
		});

		it("counts punctuation around Thai as part of no word", () => {
			expect(countWords("(ฉันกินข้าว)")).toBe(3);
		});
	});

	describe("published reading time", () => {
		const samples = [
			["English", "a well-known e-mail at https://example.com/a-b "],
			["CJK", "日本語のテキストと中文测试 한국어 "],
			["Thai", "ฉันกินข้าวกับปลา ขอบคุณมาก "],
			["Lao", "ຂ້ອຍກິນເຂົ້າກັບປາ "],
			["Khmer", "ខ្ញុំញ៉ាំបាយជាមួយត្រី "],
			["Burmese", "ကျွန်တော်ထမင်းစားတယ်။ "],
			["mixed", "word ฉันกินข้าว (well-known) 日本 https://example.com/ฉัน "],
		];

		// The blog template renders the reading time on the published site, so the
		// footer has to give the same number for the same text. Repeating a sample
		// moves the total across minute boundaries, so a count that differs by even
		// one word per repeat shows up as a different number of minutes.
		it.each(samples)("matches the blog template for %s text", (_script, sample) => {
			for (let repeats = 1; repeats <= 150; repeats++) {
				const text = sample.repeat(repeats);
				const content = [{ _type: "block", children: [{ _type: "span", text }] }];
				expect(calculateReadingTime(text), `${repeats} repeats`).toBe(getReadingTime(content));
			}
		});
	});
});
