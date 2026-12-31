import type { PortableTextBlock } from "emdash";

const WORDS_PER_MINUTE = 200;
const CJK_CHARACTERS_PER_MINUTE = 500;
const WHITESPACE_REGEX = /\s+/;
const CJK_CHARACTER_REGEX =
	/\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}/gu;
const UNSPACED_SCRIPT_REGEX = /\p{Script=Thai}|\p{Script=Lao}|\p{Script=Khmer}|\p{Script=Myanmar}/u;

type PortableTextSpan = {
	_type: string;
	text?: string;
};

type PortableTextTextBlock = PortableTextBlock & {
	_type: "block";
	children: PortableTextSpan[];
};

function isTextBlock(block: PortableTextBlock): block is PortableTextTextBlock {
	return block._type === "block" && Array.isArray(block.children);
}

const WORD_SEGMENTER_KEY = Symbol.for("emdash:template-blog:word-segmenter");
const g = globalThis as Record<symbol, unknown>;

// Thai, Lao, Khmer and Myanmar put spaces between phrases, if at all, not
// between words, so finding the words takes a dictionary, which Intl.Segmenter has.
function countSegmentedWords(text: string): number {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern
	const wordSegmenter = (g[WORD_SEGMENTER_KEY] ??= new Intl.Segmenter(undefined, {
		granularity: "word",
	})) as Intl.Segmenter;
	let words = 0;
	for (const { isWordLike } of wordSegmenter.segment(text)) {
		if (isWordLike) words++;
	}
	return words;
}

function countWords(text: string): number {
	const chunks = text.split(WHITESPACE_REGEX).filter(Boolean);
	if (!UNSPACED_SCRIPT_REGEX.test(text)) return chunks.length;
	// Only the chunks written in those scripts are segmented: hyphenated words,
	// e-mail addresses and URLs next to them keep counting as one word each.
	const unspaced = chunks.filter((chunk) => UNSPACED_SCRIPT_REGEX.test(chunk));
	return chunks.length - unspaced.length + countSegmentedWords(unspaced.join(" "));
}

function countCjkCharacters(text: string): number {
	return text.match(CJK_CHARACTER_REGEX)?.length ?? 0;
}

/**
 * Extract plain text from Portable Text blocks
 */
export function extractText(blocks: PortableTextBlock[] | undefined): string {
	if (!blocks || !Array.isArray(blocks)) return "";

	return blocks
		.filter(isTextBlock)
		.map((block) =>
			block.children
				.filter((child) => child._type === "span" && typeof child.text === "string")
				.map((span) => span.text)
				.join(""),
		)
		.join(" ");
}

/**
 * Calculate reading time in minutes from Portable Text content
 */
export function getReadingTime(content: PortableTextBlock[] | undefined): number {
	const text = extractText(content);
	const cjkCharacterCount = countCjkCharacters(text);
	const wordCount = countWords(text.replace(CJK_CHARACTER_REGEX, " "));
	const minutes = Math.ceil(
		wordCount / WORDS_PER_MINUTE + cjkCharacterCount / CJK_CHARACTERS_PER_MINUTE,
	);
	return Math.max(1, minutes);
}

/**
 * Format reading time for display
 */
export function formatReadingTime(minutes: number): string {
	return `${minutes} min read`;
}
