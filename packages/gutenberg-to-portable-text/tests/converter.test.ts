/**
 * Tests for the main Gutenberg to Portable Text converter
 */

import { describe, it, expect } from "vitest";

import { gutenbergToPortableText, htmlToPortableText, parseGutenbergBlocks } from "../src/index.js";
import type {
	PortableTextTextBlock,
	PortableTextImageBlock,
	PortableTextGalleryBlock,
	PortableTextTableBlock,
	PortableTextButtonsBlock,
	PortableTextCoverBlock,
} from "../src/types.js";

const HTML_TAG_PATTERN = /<[^>]+>/g;
const knownProviders = [
	["youtube.com", "youtube"],
	["youtu.be", "youtube"],
	["vimeo.com", "vimeo"],
	["twitter.com", "twitter"],
	["x.com", "twitter"],
	["instagram.com", "instagram"],
	["facebook.com", "facebook"],
	["tiktok.com", "tiktok"],
	["spotify.com", "spotify"],
	["soundcloud.com", "soundcloud"],
	["codepen.io", "codepen"],
	["gist.github.com", "gist"],
] as const;

describe("gutenbergToPortableText", () => {
	describe("empty content", () => {
		it("returns empty array for empty string", () => {
			expect(gutenbergToPortableText("")).toEqual([]);
		});

		it("returns empty array for whitespace", () => {
			expect(gutenbergToPortableText("   \n\t  ")).toEqual([]);
		});

		it("returns empty array for null-ish values", () => {
			expect(gutenbergToPortableText(null as unknown as string)).toEqual([]);
			expect(gutenbergToPortableText(undefined as unknown as string)).toEqual([]);
		});
	});

	describe("basic HTML content", () => {
		it("converts simple HTML to a paragraph block", () => {
			const content = "<p>Hello world</p>";
			const result = gutenbergToPortableText(content);
			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "normal",
			});
			const block = result[0] as PortableTextTextBlock;
			expect(block.children[0]?.text).toBe("Hello world");
		});

		it("converts mixed blocks and text", () => {
			const content = `<p>Intro text</p>weird middle text<p>More text</p>`;
			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(3);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "normal",
			});
			expect(result[1]).toMatchObject({
				_type: "block",
				style: "normal",
			});
			expect(result[2]).toMatchObject({
				_type: "block",
				style: "normal",
			});

			const block1 = result[0] as PortableTextTextBlock;
			const block2 = result[1] as PortableTextTextBlock;
			const block3 = result[2] as PortableTextTextBlock;

			expect(block1.children[0]?.text).toBe("Intro text");
			expect(block2.children[0]?.text).toBe("weird middle text");
			expect(block3.children[0]?.text).toBe("More text");
		});

		it("handles trailing text content", () => {
			const content = `<p>Paragraph text</p>Trailing text`;
			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(2);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "normal",
			});
			expect(result[1]).toMatchObject({
				_type: "block",
				style: "normal",
			});

			const block1 = result[0] as PortableTextTextBlock;
			const block2 = result[1] as PortableTextTextBlock;

			expect(block1.children[0]?.text).toBe("Paragraph text");
			expect(block2.children[0]?.text).toBe("Trailing text");
		});
	});

	describe("paragraph blocks", () => {
		it("converts simple paragraph", () => {
			const content = `<!-- wp:paragraph -->
<p>Hello world</p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "normal",
			});
			const block = result[0] as PortableTextTextBlock;
			expect(block.children[0]?.text).toBe("Hello world");
		});

		it("converts paragraph with inline formatting", () => {
			const content = `<!-- wp:paragraph -->
<p>Hello <strong>bold</strong> and <em>italic</em> world</p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);
			const block = result[0] as PortableTextTextBlock;

			expect(block.children.length).toBeGreaterThan(1);
			const boldSpan = block.children.find((c) => c.marks?.includes("strong"));
			const italicSpan = block.children.find((c) => c.marks?.includes("em"));
			expect(boldSpan?.text).toBe("bold");
			expect(italicSpan?.text).toBe("italic");
		});

		it("converts paragraph with link", () => {
			const content = `<!-- wp:paragraph -->
<p>Visit <a href="https://example.com">our site</a></p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);
			const block = result[0] as PortableTextTextBlock;

			expect(block.markDefs).toHaveLength(1);
			expect(block.markDefs?.[0]).toMatchObject({
				_type: "link",
				href: "https://example.com",
			});
		});

		it("skips empty paragraphs", () => {
			const content = `<!-- wp:paragraph -->
<p></p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);
			expect(result).toHaveLength(0);
		});

		it("handles multiple paragraphs", () => {
			const content = `<!-- wp:paragraph -->
<p>First paragraph</p>
<!-- /wp:paragraph -->

<!-- wp:paragraph -->
<p>Second paragraph</p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);
			expect(result).toHaveLength(2);
		});

		it("converts a paragraph with formatting nested thousands of levels deep", () => {
			const content = `<!-- wp:paragraph -->
<p>${"<strong>".repeat(20_000)}deep</p>
<!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);
			const block = result[0] as PortableTextTextBlock;

			expect(block.children).toMatchObject([{ text: "deep", marks: ["strong"] }]);
		});
	});

	describe("heading blocks", () => {
		it("converts h1", () => {
			const content = `<!-- wp:heading {"level":1} -->
<h1>Main Title</h1>
<!-- /wp:heading -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "h1",
			});
		});

		it("converts h2 (default level)", () => {
			const content = `<!-- wp:heading -->
<h2>Subtitle</h2>
<!-- /wp:heading -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "h2",
			});
		});

		it("converts h3-h6", () => {
			for (let level = 3; level <= 6; level++) {
				const content = `<!-- wp:heading {"level":${level}} -->
<h${level}>Heading ${level}</h${level}>
<!-- /wp:heading -->`;

				const result = gutenbergToPortableText(content);
				expect(result[0]).toMatchObject({
					_type: "block",
					style: `h${level}`,
				});
			}
		});

		it("preserves formatting in headings", () => {
			const content = `<!-- wp:heading {"level":2} -->
<h2>Title with <strong>bold</strong></h2>
<!-- /wp:heading -->`;

			const result = gutenbergToPortableText(content);
			const block = result[0] as PortableTextTextBlock;
			const boldSpan = block.children.find((c) => c.marks?.includes("strong"));
			expect(boldSpan?.text).toBe("bold");
		});
	});

	describe("list blocks", () => {
		it("converts unordered list", () => {
			const content = `<!-- wp:list -->
<ul>
<li>Item one</li>
<li>Item two</li>
<li>Item three</li>
</ul>
<!-- /wp:list -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(3);
			result.forEach((block) => {
				expect(block).toMatchObject({
					_type: "block",
					listItem: "bullet",
					level: 1,
				});
			});
		});

		it("converts ordered list", () => {
			const content = `<!-- wp:list {"ordered":true} -->
<ol>
<li>First</li>
<li>Second</li>
</ol>
<!-- /wp:list -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(2);
			result.forEach((block) => {
				expect(block).toMatchObject({
					_type: "block",
					listItem: "number",
					level: 1,
				});
			});
		});

		it("preserves formatting in list items", () => {
			const content = `<!-- wp:list -->
<ul>
<li>Item with <strong>bold</strong></li>
</ul>
<!-- /wp:list -->`;

			const result = gutenbergToPortableText(content);
			const block = result[0] as PortableTextTextBlock;
			const boldSpan = block.children.find((c) => c.marks?.includes("strong"));
			expect(boldSpan?.text).toBe("bold");
		});

		it("handles nested lists", () => {
			const content = `<!-- wp:list -->
<ul>
<li>Parent item
<ul>
<li>Nested item</li>
</ul>
</li>
</ul>
<!-- /wp:list -->`;

			const result = gutenbergToPortableText(content);

			const level1 = result.filter((b) => (b as PortableTextTextBlock).level === 1);
			const level2 = result.filter((b) => (b as PortableTextTextBlock).level === 2);

			expect(level1.length).toBeGreaterThanOrEqual(1);
			expect(level2.length).toBeGreaterThanOrEqual(1);
		});
	});

	describe("quote blocks", () => {
		it("converts simple quote", () => {
			const content = `<!-- wp:quote -->
<blockquote class="wp-block-quote"><p>To be or not to be</p></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "block",
				style: "blockquote",
			});
		});

		it("handles quote with citation", () => {
			const content = `<!-- wp:quote {"citation":"Shakespeare"} -->
<blockquote class="wp-block-quote"><p>To be or not to be</p></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			// Should have quote block + citation block
			expect(result.length).toBeGreaterThanOrEqual(1);
			expect(result[0]).toMatchObject({
				_type: "block",
				style: "blockquote",
			});
		});

		it("handles multi-paragraph quote", () => {
			const content = `<!-- wp:quote -->
<blockquote class="wp-block-quote">
<p>First paragraph of quote</p>
<p>Second paragraph of quote</p>
</blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			const quoteBlocks = result.filter((b) => (b as PortableTextTextBlock).style === "blockquote");
			expect(quoteBlocks).toHaveLength(2);
		});

		it.each(["<p", "<p>a"])(
			"converts repeated unclosed quote paragraphs %s within a second",
			(opening) => {
				const content = `<!-- wp:quote --><blockquote>survives${opening.repeat(30000)}</blockquote><!-- /wp:quote -->`;
				const start = performance.now();
				const result = gutenbergToPortableText(content);
				expect(performance.now() - start).toBeLessThan(1000);
				expect(result).toHaveLength(1);
				expect(
					(result[0] as PortableTextTextBlock).children.map((child) => child.text).join(""),
				).toContain("survives");
			},
		);

		it("converts nested paragraphs and an HTML citation", () => {
			const content = `<!-- wp:quote -->
<blockquote class="wp-block-quote"><!-- wp:paragraph -->
<p>Quoted text.</p>
<!-- /wp:paragraph --><cite>Jane Doe</cite></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(2);
			expect(result.map((block) => (block as PortableTextTextBlock).style)).toEqual([
				"blockquote",
				"normal",
			]);
			expect(
				(result[0] as PortableTextTextBlock).children.map((child) => child.text).join(""),
			).toBe("Quoted text.");
			expect(
				(result[1] as PortableTextTextBlock).children.map((child) => child.text).join(""),
			).toBe("— Jane Doe");
		});

		it("preserves nested paragraph order, marks, and mark definitions", () => {
			const content = `<!-- wp:quote -->
<blockquote><!-- wp:paragraph -->
<p>First <strong>bold</strong>, <em>italic</em>, and <a href="https://example.com">linked</a>.</p>
<!-- /wp:paragraph --><!-- wp:paragraph -->
<p>Second paragraph.</p>
<!-- /wp:paragraph --></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);
			const quoteBlocks = result.filter(
				(block) => (block as PortableTextTextBlock).style === "blockquote",
			) as PortableTextTextBlock[];

			expect(quoteBlocks).toHaveLength(2);
			expect(
				quoteBlocks.map((block) => block.children.map((child) => child.text).join("")),
			).toEqual(["First bold, italic, and linked.", "Second paragraph."]);
			expect(quoteBlocks[0]?.children.find((child) => child.text === "bold")?.marks).toContain(
				"strong",
			);
			expect(quoteBlocks[0]?.children.find((child) => child.text === "italic")?.marks).toContain(
				"em",
			);
			expect(quoteBlocks[0]?.markDefs).toMatchObject([
				{ _type: "link", href: "https://example.com" },
			]);
			const linkMark = quoteBlocks[0]?.markDefs?.[0]?._key;
			expect(quoteBlocks[0]?.children.find((child) => child.text === "linked")?.marks).toContain(
				linkMark,
			);
		});

		it("does not add an empty wrapper when nested quotes have no citation", () => {
			const content = `<!-- wp:quote -->
<blockquote><!-- wp:paragraph -->
<p>Only quoted text.</p>
<!-- /wp:paragraph --></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({ _type: "block", style: "blockquote" });
			expect(
				(result[0] as PortableTextTextBlock).children.map((child) => child.text).join(""),
			).toBe("Only quoted text.");
		});

		it("preserves formatting and links in HTML citations", () => {
			const result = gutenbergToPortableText(`<!-- wp:quote -->
<blockquote><!-- wp:paragraph --><p>Quoted text.</p><!-- /wp:paragraph --><cite><em>Jane</em> <a href="https://example.com">Doe</a></cite></blockquote>
<!-- /wp:quote -->`);

			expect(result).toHaveLength(2);
			const citation = result[1] as PortableTextTextBlock;
			expect(citation.style).toBe("normal");
			expect(citation.children.map((child) => child.text).join("")).toBe("— Jane Doe");
			expect(citation.children.find((child) => child.text === "Jane")?.marks).toContain("em");
			expect(citation.markDefs).toMatchObject([{ _type: "link", href: "https://example.com" }]);
			expect(citation.children.find((child) => child.text === "Doe")?.marks).toContain(
				citation.markDefs?.[0]?._key,
			);
		});

		it("preserves non-text inner blocks in quotes", () => {
			const result = gutenbergToPortableText(`<!-- wp:quote -->
<blockquote><!-- wp:paragraph --><p>Quoted text.</p><!-- /wp:paragraph -->
<!-- wp:image --><figure><img src="https://example.com/photo.jpg" alt="A photo" /></figure><!-- /wp:image -->
</blockquote><!-- /wp:quote -->`);

			expect(result).toHaveLength(2);
			expect(result[0]).toMatchObject({
				style: "blockquote",
				children: [{ text: "Quoted text." }],
			});
			expect(result[1]).toMatchObject({
				_type: "image",
				alt: "A photo",
				asset: { url: "https://example.com/photo.jpg" },
			});
		});

		it("prefers attribute citations over HTML citations", () => {
			const content = `<!-- wp:quote {"citation":"Attribute Author"} -->
<blockquote><!-- wp:paragraph -->
<p>Quoted text.</p>
<!-- /wp:paragraph --><cite>HTML Author</cite></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);
			const citationTexts = result
				.filter((block) => (block as PortableTextTextBlock).style === "normal")
				.flatMap((block) => (block as PortableTextTextBlock).children.map((child) => child.text));

			expect(result).toHaveLength(2);
			expect(citationTexts.join("")).toBe("— Attribute Author");
			expect(result[0]).toMatchObject({
				style: "blockquote",
				children: [{ text: "Quoted text." }],
			});
		});

		it("preserves the body before a citation in legacy inline quotes", () => {
			const content = `<!-- wp:quote -->
<blockquote><p>Legacy quoted text.</p><cite>Legacy Author</cite></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(2);
			expect(
				result.map((block) =>
					(block as PortableTextTextBlock).children.map((child) => child.text).join(""),
				),
			).toEqual(["Legacy quoted text.", "— Legacy Author"]);
		});

		it.each([
			["", "<cite>Jane</cite>", "Jane"],
			[' {"citation":"Attribute Author"}', "<cite>Jane</cite>", "Attribute Author"],
			["", "", undefined],
		])(
			"preserves inline cite titles with quote attributes %s and attribution %s",
			(attrs, attribution, author) => {
				const result = gutenbergToPortableText(`<!-- wp:quote${attrs} -->
<blockquote><p>Read <cite>Hamlet</cite> today.</p>${attribution}</blockquote>
<!-- /wp:quote -->`);

				expect(result).toHaveLength(author ? 2 : 1);
				expect(
					(result[0] as PortableTextTextBlock).children.map((child) => child.text).join(""),
				).toBe("Read Hamlet today.");
				if (author) {
					expect(
						(result[1] as PortableTextTextBlock).children.map((child) => child.text).join(""),
					).toBe(`— ${author}`);
				}
			},
		);

		it("does not duplicate citations in paragraph-less legacy quotes", () => {
			const content = `<!-- wp:quote -->
<blockquote>Legacy quoted text.<cite>Legacy Author</cite></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(2);
			expect(
				result.map((block) =>
					(block as PortableTextTextBlock).children.map((child) => child.text).join(""),
				),
			).toEqual(["Legacy quoted text.", "— Legacy Author"]);
		});

		it("keeps consecutive nested quote blocks separate", () => {
			const content = `<!-- wp:quote -->
<blockquote><!-- wp:paragraph --><p>First quote.</p><!-- /wp:paragraph --><cite>First Author</cite></blockquote>
<!-- /wp:quote --><!-- wp:quote -->
<blockquote><!-- wp:paragraph --><p>Second quote.</p><!-- /wp:paragraph --><cite>Second Author</cite></blockquote>
<!-- /wp:quote --><!-- wp:quote -->
<blockquote><!-- wp:paragraph --><p>Third quote.</p><!-- /wp:paragraph --><cite>Third Author</cite></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(6);
			expect(
				result.map((block) =>
					(block as PortableTextTextBlock).children.map((child) => child.text).join(""),
				),
			).toEqual([
				"First quote.",
				"— First Author",
				"Second quote.",
				"— Second Author",
				"Third quote.",
				"— Third Author",
			]);
		});
	});

	describe("image blocks", () => {
		it("converts image with URL in attrs", () => {
			const content = `<!-- wp:image {"id":123,"sizeSlug":"large","url":"https://example.com/photo.jpg"} -->
<figure class="wp-block-image size-large"><img src="https://example.com/photo.jpg" alt="A photo" class="wp-image-123"/></figure>
<!-- /wp:image -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "image",
				alt: "A photo",
			});
			const img = result[0] as PortableTextImageBlock;
			expect(img.asset.url).toBe("https://example.com/photo.jpg");
		});

		it("extracts image from HTML when not in attrs", () => {
			const content = `<!-- wp:image {"id":123} -->
<figure class="wp-block-image"><img src="https://example.com/photo.jpg" alt="Photo"/></figure>
<!-- /wp:image -->`;

			const result = gutenbergToPortableText(content);
			const img = result[0] as PortableTextImageBlock;

			expect(img.asset.url).toBe("https://example.com/photo.jpg");
			expect(img.alt).toBe("Photo");
		});

		it("extracts caption from figcaption", () => {
			const content = `<!-- wp:image {"id":123} -->
<figure class="wp-block-image"><img src="photo.jpg"/><figcaption>My caption</figcaption></figure>
<!-- /wp:image -->`;

			const result = gutenbergToPortableText(content);
			const img = result[0] as PortableTextImageBlock;

			expect(img.caption).toBe("My caption");
		});

		it("uses media map when provided", () => {
			const content = `<!-- wp:image {"id":123} -->
<figure><img src="photo.jpg"/></figure>
<!-- /wp:image -->`;

			const mediaMap = new Map([[123, "emdash-media-abc"]]);
			const result = gutenbergToPortableText(content, { mediaMap });
			const img = result[0] as PortableTextImageBlock;

			expect(img.asset._ref).toBe("emdash-media-abc");
		});

		it("handles alignment", () => {
			const content = `<!-- wp:image {"id":123,"align":"center"} -->
<figure class="wp-block-image aligncenter"><img src="photo.jpg"/></figure>
<!-- /wp:image -->`;

			const result = gutenbergToPortableText(content);
			const img = result[0] as PortableTextImageBlock;

			expect(img.alignment).toBe("center");
		});
	});

	describe("code blocks", () => {
		it("converts code block", () => {
			const content = `<!-- wp:code -->
<pre class="wp-block-code"><code>const x = 1;</code></pre>
<!-- /wp:code -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "code",
				code: "const x = 1;",
			});
		});

		it("preserves language attribute", () => {
			const content = `<!-- wp:code {"language":"javascript"} -->
<pre class="wp-block-code"><code>const x = 1;</code></pre>
<!-- /wp:code -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "code",
				language: "javascript",
			});
		});

		it("decodes HTML entities in code", () => {
			const content = `<!-- wp:code -->
<pre class="wp-block-code"><code>&lt;div&gt;Hello&lt;/div&gt;</code></pre>
<!-- /wp:code -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "code",
				code: "<div>Hello</div>",
			});
		});

		it("handles multiline code", () => {
			const content = `<!-- wp:code -->
<pre class="wp-block-code"><code>function hello() {
  return "world";
}</code></pre>
<!-- /wp:code -->`;

			const result = gutenbergToPortableText(content);

			expect((result[0] as { code: string }).code).toContain("\n");
		});
	});

	describe("embed blocks", () => {
		it("converts YouTube embed", () => {
			const content = `<!-- wp:embed {"url":"https://www.youtube.com/watch?v=abc123","type":"video","providerNameSlug":"youtube"} -->
<figure class="wp-block-embed is-type-video is-provider-youtube">
<div class="wp-block-embed__wrapper">
https://www.youtube.com/watch?v=abc123
</div>
</figure>
<!-- /wp:embed -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "embed",
				url: "https://www.youtube.com/watch?v=abc123",
				provider: "youtube",
			});
		});

		it("converts Twitter embed", () => {
			const content = `<!-- wp:embed {"url":"https://twitter.com/user/status/123","type":"rich","providerNameSlug":"twitter"} -->
<figure class="wp-block-embed is-provider-twitter">
<div class="wp-block-embed__wrapper">
https://twitter.com/user/status/123
</div>
</figure>
<!-- /wp:embed -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "embed",
				provider: "twitter",
			});
		});

		it.each(knownProviders)(
			"detects provider from URL when not specified for %s",
			(domain, provider) => {
				const content = `<!-- wp:embed {"url":"https://${domain}/123456"} -->
<figure class="wp-block-embed">
<div class="wp-block-embed__wrapper">
https://${domain}/123456
</div>
</figure>
<!-- /wp:embed -->`;

				const result = gutenbergToPortableText(content);

				expect(result[0]).toMatchObject({
					_type: "embed",
					provider,
				});
			},
		);

		it("converts audio embeds", () => {
			const content = `<!-- wp:audio {"src":"https://example.com/audio.mp3"} -->
<audio controls src="https://example.com/audio.mp3"></audio>
<!-- /wp:audio -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "embed",
				url: "https://example.com/audio.mp3",
				provider: "audio",
			});
		});

		it("converts video embeds", () => {
			const content = `<!-- wp:video {"src":"https://example.com/video.mp4"} -->
<video controls src="https://example.com/video.mp4"></video>
<!-- /wp:video -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "embed",
				url: "https://example.com/video.mp4",
				provider: "video",
			});
		});

		it("infers video source from <video> tag when URL not in attrs", () => {
			const content = `<!-- wp:video -->
<video controls src="https://example.com/video.mp4"></video>
<!-- /wp:video -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "embed",
				url: "https://example.com/video.mp4",
				provider: "video",
			});
		});

		it("infers audio source from <audio> tag when URL not in attrs", () => {
			const content = `<!-- wp:audio -->
<audio controls src="https://example.com/audio.mp3"></audio>
<!-- /wp:audio -->`;

			const result = gutenbergToPortableText(content);
			expect(result[0]).toMatchObject({
				_type: "embed",
				url: "https://example.com/audio.mp3",
				provider: "audio",
			});
		});
	});

	describe("separator/spacer blocks", () => {
		it("converts separator to break", () => {
			const content = `<!-- wp:separator -->
<hr class="wp-block-separator"/>
<!-- /wp:separator -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "break",
				style: "lineBreak",
			});
		});

		it("converts spacer to break", () => {
			const content = `<!-- wp:spacer {"height":"50px"} -->
<div style="height:50px" aria-hidden="true" class="wp-block-spacer"></div>
<!-- /wp:spacer -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "break",
			});
		});
	});

	describe("columns blocks", () => {
		it("converts columns with content", () => {
			const content = `<!-- wp:columns -->
<div class="wp-block-columns">
<!-- wp:column -->
<div class="wp-block-column">
<!-- wp:paragraph -->
<p>Column 1</p>
<!-- /wp:paragraph -->
</div>
<!-- /wp:column -->

<!-- wp:column -->
<div class="wp-block-column">
<!-- wp:paragraph -->
<p>Column 2</p>
<!-- /wp:paragraph -->
</div>
<!-- /wp:column -->
</div>
<!-- /wp:columns -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "columns",
			});
			const cols = result[0] as { columns: Array<{ content: unknown[] }> };
			expect(cols.columns).toHaveLength(2);
			expect(cols.columns[0]?.content.length).toBeGreaterThan(0);
		});
	});

	describe("table blocks", () => {
		it("converts table with header and body", () => {
			const content = `<!-- wp:table -->
<table>
<thead><tr><th>Name</th><th>Age</th><th>Country</th></tr></thead>
<tbody>
<tr><td>James</td><td>83</td><td>UK</td></tr>
<tr><td>Bob</td><td>92</td><td>Canada</td></tr>
</tbody>
</table>
<!-- /wp:table -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "table",
				hasHeaderRow: true,
			});

			const tbl = result[0] as PortableTextTableBlock;
			expect(tbl.rows).toHaveLength(3);

			const headerCells = tbl.rows[0]!.cells;
			expect(headerCells).toHaveLength(3);
			expect(headerCells.every((c) => c.isHeader === true)).toBe(true);
			expect(headerCells[0]!.content[0]!.text).toBe("Name");
			expect(headerCells[1]!.content[0]!.text).toBe("Age");
			expect(headerCells[2]!.content[0]!.text).toBe("Country");

			const firstBodyRow = tbl.rows[1]!.cells;
			expect(firstBodyRow[0]!.content[0]!.text).toBe("James");
			expect(firstBodyRow[1]!.content[0]!.text).toBe("83");
			expect(firstBodyRow[2]!.content[0]!.text).toBe("UK");
		});

		it("converts table with no header", () => {
			const content = `<!-- wp:table -->
<table>
<tbody>
<tr><td>One</td><td>Two</td></tr>
<tr><td>Three</td><td>Four</td></tr>
</tbody>
</table>
<!-- /wp:table -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "table",
				hasHeaderRow: false,
			});

			const tbl = result[0] as PortableTextTableBlock;
			expect(tbl.rows).toHaveLength(2);
			expect(tbl.rows[0]!.cells[0]!.content[0]!.text).toBe("One");
			expect(tbl.rows[1]!.cells[0]!.content[0]!.text).toBe("Three");
			expect(tbl.rows[0]!.cells.every((c) => c.isHeader !== true)).toBe(true);
			expect(tbl.rows[1]!.cells.every((c) => c.isHeader !== true)).toBe(true);
		});
	});

	describe("button blocks", () => {
		it("converts button with default style (no className)", () => {
			const content = `<!-- wp:button {"url":"https://example.com"} -->
<div class="wp-block-button"><a href="https://example.com">Click me</a></div>
<!-- /wp:button -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "button",
				text: "Click me",
				url: "https://example.com",
				style: "default",
			});
		});

		it("converts button with outline style", () => {
			const content = `<!-- wp:button {"url":"https://example.com","className":"is-style-outline"} -->
<div class="wp-block-button is-style-outline"><a href="https://example.com">Outline</a></div>
<!-- /wp:button -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "button",
				text: "Outline",
				style: "outline",
			});
		});

		it("falls back to default style for unrecognised className", () => {
			const content = `<!-- wp:button {"url":"https://example.com","className":"is-style-prolific-potato"} -->
<div class="wp-block-button is-style-prolific-potato"><a href="https://example.com">Boop</a></div>
<!-- /wp:button -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "button",
				text: "Boop",
				style: "default",
			});
		});

		it("converts button with fill style", () => {
			const content = `<!-- wp:button {"url":"https://example.com","className":"is-style-fill"} -->
<div class="wp-block-button is-style-fill"><a href="https://example.com">Fill</a></div>
<!-- /wp:button -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "button",
				text: "Fill",
				style: "fill",
			});
		});

		it("reads the link from the markup when the url attribute is missing", () => {
			const content = `<!-- wp:button -->
<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" data-href="https://wrong.example/" href="https://example.com/?a=1&amp;b=2&#038;c=3">Go</a></div>
<!-- /wp:button -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "button",
				text: "Go",
				url: "https://example.com/?a=1&b=2&c=3",
			});
		});
	});

	describe("buttons block", () => {
		it("reads links from the markup and drops unsafe ones", () => {
			const content = `<!-- wp:buttons -->
<div class="wp-block-buttons">
<!-- wp:button -->
<div class="wp-block-button"><a class="wp-block-button__link" href="https://example.com/one">First</a></div>
<!-- /wp:button -->
<!-- wp:button {"url":"javascript:alert(1)"} -->
<div class="wp-block-button"><a href="javascript:alert(1)">Second</a></div>
<!-- /wp:button -->
</div>
<!-- /wp:buttons -->`;

			const block = gutenbergToPortableText(content)[0] as PortableTextButtonsBlock;

			expect(block.buttons.map((b) => b.url)).toEqual(["https://example.com/one", ""]);
		});

		it("converts a buttons container", () => {
			const content = `<!-- wp:buttons -->
<div class="wp-block-buttons">
<!-- wp:button {"url":"https://example.com/one"} -->
<div class="wp-block-button"><a href="https://example.com/one">First</a></div>
<!-- /wp:button -->
<!-- wp:button {"url":"https://example.com/two"} -->
<div class="wp-block-button"><a href="https://example.com/two">Second</a></div>
<!-- /wp:button -->
</div>
<!-- /wp:buttons -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);

			const block = result[0] as PortableTextButtonsBlock;
			expect(block._type).toBe("buttons");
			expect(block.buttons[0]).toMatchObject({ text: "First", url: "https://example.com/one" });
			expect(block.buttons[1]).toMatchObject({ text: "Second", url: "https://example.com/two" });
		});

		it("converts buttons with horizontal layout", () => {
			const content = `<!-- wp:buttons {"layout":{"type":"flex"}} -->
<div class="wp-block-buttons is-layout-flex">
<!-- wp:button {"url":"https://example.com/a"} -->
<div class="wp-block-button"><a href="https://example.com/a">A</a></div>
<!-- /wp:button -->
<!-- wp:button {"url":"https://example.com/b"} -->
<div class="wp-block-button"><a href="https://example.com/b">B</a></div>
<!-- /wp:button -->
</div>
<!-- /wp:buttons -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "buttons", layout: "horizontal" });
		});

		it("converts buttons with mixed styles (outline/fill)", () => {
			const content = `<!-- wp:buttons -->
<div class="wp-block-buttons">
<!-- wp:button {"url":"https://example.com/outline","className":"is-style-outline"} -->
<div class="wp-block-button is-style-outline"><a href="https://example.com/outline">Outline</a></div>
<!-- /wp:button -->
<!-- wp:button {"url":"https://example.com/fill","className":"is-style-fill"} -->
<div class="wp-block-button is-style-fill"><a href="https://example.com/fill">Fill</a></div>
<!-- /wp:button -->
</div>
<!-- /wp:buttons -->`;

			const result = gutenbergToPortableText(content);

			const block = result[0] as PortableTextButtonsBlock;
			expect(block.buttons[0]).toMatchObject({ style: "outline" });
			expect(block.buttons[1]).toMatchObject({ style: "fill" });
		});
	});

	describe("gallery blocks", () => {
		it("converts gallery with inner image blocks", () => {
			const content = `<!-- wp:gallery {"columns":3} -->
<figure class="wp-block-gallery">
<!-- wp:image {"id":1,"url":"https://example.com/photo1.jpg"} -->
<figure class="wp-block-image"><img src="https://example.com/photo1.jpg" alt="Photo 1"></figure>
<!-- /wp:image -->
<!-- wp:image {"id":2,"url":"https://example.com/photo2.jpg"} -->
<figure class="wp-block-image"><img src="https://example.com/photo2.jpg" alt="Photo 2"></figure>
<!-- /wp:image -->
<!-- wp:image {"id":3,"url":"https://example.com/photo3.jpg"} -->
<figure class="wp-block-image"><img src="https://example.com/photo3.jpg" alt="Photo 3"><figcaption>Third photo</figcaption></figure>
<!-- /wp:image -->
</figure>
<!-- /wp:gallery -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "gallery",
				columns: 3,
			});

			const gallery = result[0] as PortableTextGalleryBlock;
			expect(gallery.images).toHaveLength(3);
			expect(gallery.images[0]).toMatchObject({
				_type: "image",
				alt: "Photo 1",
				asset: { url: "https://example.com/photo1.jpg" },
			});
			expect(gallery.images[1]).toMatchObject({
				_type: "image",
				alt: "Photo 2",
				asset: { url: "https://example.com/photo2.jpg" },
			});
			expect(gallery.images[2]).toMatchObject({
				_type: "image",
				alt: "Photo 3",
				caption: "Third photo",
				asset: { url: "https://example.com/photo3.jpg" },
			});
		});
	});

	describe("cover blocks", () => {
		it("converts a cover block", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","id":42} -->
<div class="wp-block-cover">
<!-- wp:paragraph -->
<p>Overlay text</p>
<!-- /wp:paragraph -->
</div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				_type: "cover",
				backgroundImage: "https://example.com/bg.jpg",
			});

			const cover = result[0] as PortableTextCoverBlock;
			expect(cover.content).toHaveLength(1);
			expect(cover.content[0]).toMatchObject({ _type: "block", style: "normal" });
		});

		it.each(["left", "center", "right"] as const)(
			"maps contentPosition %s to equivalent alignment",
			(position) => {
				const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","contentPosition":"${position}"} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

				const result = gutenbergToPortableText(content);

				expect(result[0]).toMatchObject({ _type: "cover", alignment: position });
			},
		);

		it("defaults minHeight unit to px when no unit is given", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","minHeight":400} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", minHeight: "400px" });
		});

		it("combines minHeight with explicit unit", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","minHeight":50,"minHeightUnit":"vh"} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", minHeight: "50vh" });
		});

		it("handles zero minHeighjt", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","minHeight":0} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", minHeight: "0px" });
		});

		it("converts dimRatio to overlayOpacity", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","dimRatio":60} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", overlayOpacity: 0.6 });
		});

		it("uses customOverlayColor over overlayColor when both are present", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","overlayColor":"primary","customOverlayColor":"#ff0000"} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", overlayColor: "#ff0000" });
		});

		it("falls back to overlayColor when no customOverlayColor", () => {
			const content = `<!-- wp:cover {"url":"https://example.com/bg.jpg","overlayColor":"primary"} -->
<div class="wp-block-cover"></div>
<!-- /wp:cover -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({ _type: "cover", overlayColor: "primary" });
		});
	});

	describe("group blocks", () => {
		it("flattens group block content", () => {
			const content = `<!-- wp:group -->
<div class="wp-block-group">
<!-- wp:paragraph -->
<p>Paragraph in group</p>
<!-- /wp:paragraph -->
<!-- wp:heading -->
<h2>Heading in group</h2>
<!-- /wp:heading -->
</div>
<!-- /wp:group -->`;

			const result = gutenbergToPortableText(content);

			// Group should be flattened - we get the inner blocks directly
			expect(result.some((b) => (b as PortableTextTextBlock).style === "normal")).toBe(true);
			expect(result.some((b) => (b as PortableTextTextBlock).style === "h2")).toBe(true);
		});
	});

	describe("unknown blocks", () => {
		it("creates htmlBlock fallback for unknown blocks", () => {
			const content = `<!-- wp:my-plugin/custom-block {"foo":"bar"} -->
<div class="custom-block">Custom content</div>
<!-- /wp:my-plugin/custom-block -->`;

			const result = gutenbergToPortableText(content);

			expect(result[0]).toMatchObject({
				_type: "htmlBlock",
				originalBlockName: "my-plugin/custom-block",
			});
			expect((result[0] as { html: string }).html).toContain("Custom content");
		});

		it("preserves original attrs in fallback", () => {
			const content = `<!-- wp:unknown/block {"setting":true,"count":5} -->
<div>Content</div>
<!-- /wp:unknown/block -->`;

			const result = gutenbergToPortableText(content);

			expect((result[0] as { originalAttrs: Record<string, unknown> }).originalAttrs).toMatchObject(
				{
					setting: true,
					count: 5,
				},
			);
		});

		it("keeps a placeholder for a self-closing dynamic block", () => {
			const content = `<!-- wp:paragraph --><p>Before</p><!-- /wp:paragraph -->
<!-- wp:acme/testimonial {"author":"Kunde","note":"a--b <i> \\u0022q\\u0022"} /-->
<!-- wp:paragraph --><p>After</p><!-- /wp:paragraph -->`;

			const result = gutenbergToPortableText(content);

			expect(result).toHaveLength(3);
			expect(result[1]).toMatchObject({
				_type: "htmlBlock",
				html: '<!-- wp:acme/testimonial {"author":"Kunde","note":"a\\u002d\\u002db \\u003ci\\u003e \\u0022q\\u0022"} /-->',
				originalBlockName: "acme/testimonial",
				originalAttrs: { author: "Kunde", note: 'a--b <i> "q"' },
			});
		});

		it("names core blocks the way WordPress serializes them", () => {
			const result = gutenbergToPortableText("<!-- wp:latest-posts /-->");

			expect(result).toEqual([
				expect.objectContaining({
					_type: "htmlBlock",
					html: "<!-- wp:latest-posts /-->",
					originalBlockName: "core/latest-posts",
				}),
			]);
		});
	});

	describe("custom transformers", () => {
		it("uses custom transformer when provided", () => {
			const content = `<!-- wp:my-plugin/testimonial {"rating":5} -->
<div class="testimonial">Great product!</div>
<!-- /wp:my-plugin/testimonial -->`;

			const result = gutenbergToPortableText(content, {
				customTransformers: {
					"my-plugin/testimonial": (block, _opts, ctx) => [
						{
							_type: "testimonial" as const,
							_key: ctx.generateKey(),
							text: block.innerHTML.replace(HTML_TAG_PATTERN, "").trim(),
							rating: block.attrs.rating as number,
						} as unknown as import("../src/types.js").PortableTextBlock,
					],
				},
			});

			expect(result[0]).toMatchObject({
				_type: "testimonial",
				text: "Great product!",
				rating: 5,
			});
		});
	});

	describe("mixed content", () => {
		it("handles complex document with multiple block types", () => {
			const content = `<!-- wp:heading {"level":1} -->
<h1>Welcome</h1>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>This is the <strong>introduction</strong>.</p>
<!-- /wp:paragraph -->

<!-- wp:image {"id":1} -->
<figure><img src="hero.jpg" alt="Hero"/></figure>
<!-- /wp:image -->

<!-- wp:list -->
<ul>
<li>Feature one</li>
<li>Feature two</li>
</ul>
<!-- /wp:list -->

<!-- wp:quote -->
<blockquote><p>A quote</p></blockquote>
<!-- /wp:quote -->`;

			const result = gutenbergToPortableText(content);

			// h1 + p + image + 2 list items + quote = 6 blocks
			expect(result.length).toBeGreaterThanOrEqual(5);

			const types = result.map((b) => b._type);
			expect(types).toContain("block");
			expect(types).toContain("image");
		});
	});
});

describe("htmlToPortableText", () => {
	it("converts simple HTML paragraphs", () => {
		const html = "<p>Hello world</p>";
		const result = htmlToPortableText(html);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			_type: "block",
			style: "normal",
		});
	});

	it("converts headings", () => {
		const html = "<h1>Title</h1><h2>Subtitle</h2>";
		const result = htmlToPortableText(html);

		expect(result).toHaveLength(2);
		expect(result[0]).toMatchObject({ style: "h1" });
		expect(result[1]).toMatchObject({ style: "h2" });
	});

	it("converts lists", () => {
		const html = "<ul><li>One</li><li>Two</li></ul>";
		const result = htmlToPortableText(html);

		expect(result).toHaveLength(2);
		result.forEach((b) => {
			expect(b).toMatchObject({ listItem: "bullet" });
		});
	});

	it("converts blockquotes", () => {
		const html = "<blockquote>A quote</blockquote>";
		const result = htmlToPortableText(html);

		expect(result[0]).toMatchObject({
			_type: "block",
			style: "blockquote",
		});
	});

	it("converts code blocks", () => {
		const html = "<pre><code>const x = 1;</code></pre>";
		const result = htmlToPortableText(html);

		expect(result[0]).toMatchObject({
			_type: "code",
			code: "const x = 1;",
		});
	});

	it("keeps a code block that is followed by a paragraph", () => {
		const html = "<p>Before</p><pre>Get-ADUser -Filter *</pre><p>After</p>";
		const result = htmlToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "code", "block"]);
		expect(result[1]).toMatchObject({ _type: "code", code: "Get-ADUser -Filter *" });
	});

	it("keeps a code block when the pre element has attributes", () => {
		const html =
			'<p>Before</p><pre class="brush: powershell">Get-ADUser -Filter *</pre><p>After</p>';
		const result = htmlToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "code", "block"]);
		expect(result[1]).toMatchObject({ _type: "code", code: "Get-ADUser -Filter *" });
	});

	it("converts line breaks inside a code block to newlines", () => {
		const html = "<pre>$x = 1<br />$y = 2<br>$z = 3</pre>";
		const result = htmlToPortableText(html);

		expect(result[0]).toMatchObject({
			_type: "code",
			code: "$x = 1\n$y = 2\n$z = 3",
		});
	});

	it("keeps the language of a code block", () => {
		const html = '<pre><code class="language-powershell">Get-ADUser</code></pre>';
		const result = htmlToPortableText(html);

		expect(result[0]).toMatchObject({
			_type: "code",
			code: "Get-ADUser",
			language: "powershell",
		});
	});

	it("does not treat an element whose name starts with a block tag as that block", () => {
		const html = '<p>One</p><param name="movie" value="video.swf" /><p>Two</p>';
		const result = htmlToPortableText(html);

		const paragraphs = result.filter((block) => block._type === "block") as PortableTextTextBlock[];
		expect(paragraphs.map((block) => block.children.map((child) => child.text).join(""))).toEqual([
			"One",
			"Two",
		]);
	});

	it("converts horizontal rules", () => {
		const html = "<p>Before</p><hr><p>After</p>";
		const result = htmlToPortableText(html);

		const breakBlock = result.find((b) => b._type === "break");
		expect(breakBlock).toBeDefined();
	});

	it("handles inline formatting", () => {
		const html = "<p>Hello <strong>bold</strong> and <em>italic</em></p>";
		const result = htmlToPortableText(html);

		const block = result[0] as PortableTextTextBlock;
		expect(block.children.some((c) => c.marks?.includes("strong"))).toBe(true);
		expect(block.children.some((c) => c.marks?.includes("em"))).toBe(true);
	});

	it("splits classic-editor text into paragraphs at blank lines", () => {
		const html =
			"First paragraph.\r\n\r\nSecond paragraph with a\r\nline break.\r\n\r\n<strong>Third</strong> paragraph.<h2>Heading</h2>\nAfter the heading.\n\n\nLast one.<div>In a div.\n\nStill in the div.</div>";
		const result = htmlToPortableText(html);

		expect(
			result.map((block) => ({
				style: (block as PortableTextTextBlock).style,
				text: (block as PortableTextTextBlock).children.map((span) => span.text).join(""),
			})),
		).toEqual([
			{ style: "normal", text: "First paragraph." },
			{ style: "normal", text: "Second paragraph with a\nline break." },
			{ style: "normal", text: "Third paragraph." },
			{ style: "h2", text: "Heading" },
			{ style: "normal", text: "After the heading." },
			{ style: "normal", text: "Last one." },
			{ style: "normal", text: "In a div." },
			{ style: "normal", text: "Still in the div." },
		]);
	});

	it("does not split a comment, a tag or formatting at a blank line", () => {
		const html =
			'Intro\n\n<!-- draft\n\nold paragraph\n\n-->\n\nOutro<p>Shown<!-- hidden\n\nstill hidden -->after</p><p><a href="https://example.com/" title="first\n\nsecond">Link</a> text.</p><p><strong>Bold\n\nstill bold</strong> plain.</p><p><a href="https://example.com/b">linked\n\nstill linked</a></p>';
		const blocks = htmlToPortableText(html) as PortableTextTextBlock[];
		const text = (block: PortableTextTextBlock) => block.children.map((span) => span.text).join("");

		expect(blocks.map(text)).toEqual([
			"Intro",
			"Outro",
			"Shownafter",
			"Link text.",
			"Bold",
			"still bold plain.",
			"linked",
			"still linked",
		]);
		expect(blocks[3]?.markDefs?.[0]).toMatchObject({ href: "https://example.com/" });
		expect(blocks[4]?.children[0]?.marks).toContain("strong");
		expect(blocks[5]?.children.find((span) => span.text === "still bold")?.marks).toContain(
			"strong",
		);
		expect(blocks[5]?.children.find((span) => span.text === " plain.")?.marks ?? []).not.toContain(
			"strong",
		);
		for (const block of blocks.slice(6)) {
			expect(block.markDefs?.[0]).toMatchObject({ href: "https://example.com/b" });
			expect(block.children[0]?.marks).toContain(block.markDefs?.[0]?._key);
		}
	});

	it("keeps line breaks and no-break spaces at the edges of a paragraph", () => {
		const blocks = htmlToPortableText(
			"<p><br>Intro<br></p><p>&nbsp;Spaced&nbsp;</p>Text\n&nbsp;\nMore",
		) as PortableTextTextBlock[];

		expect(blocks.map((block) => block.children.map((span) => span.text).join(""))).toEqual([
			"\nIntro\n",
			"\u00a0Spaced\u00a0",
			"Text\n\u00a0\nMore",
		]);
	});

	it("keeps each link's target across a paragraph break", () => {
		const html =
			'<a href="https://example.com/" target="_blank">One</a>\n\n<a href="https://example.com/">Two</a>\n\n<a href="https://example.com/" target="_blank">Three</a>';
		const blocks = htmlToPortableText(html) as PortableTextTextBlock[];

		expect(blocks.map((block) => block.markDefs?.[0]?.blank ?? false)).toEqual([true, false, true]);
	});

	it("keeps a link across every paragraph it spans", () => {
		const html = '<a href="https://example.com/article">One\n\nTwo\n\nThree\n\nFour</a>';
		const blocks = htmlToPortableText(html) as PortableTextTextBlock[];

		expect(blocks.map((block) => block.children.map((span) => span.text).join(""))).toEqual([
			"One",
			"Two",
			"Three",
			"Four",
		]);
		for (const block of blocks) {
			expect(block.markDefs?.[0]).toMatchObject({ href: "https://example.com/article" });
			expect(block.children[0]?.marks).toContain(block.markDefs?.[0]?._key);
		}
	});

	it.each([
		["unclosed formatting tags", "<b>x\n\n".repeat(20_000)],
		[
			"a long unclosed link",
			`<a href="https://example.com/${"x".repeat(100_000)}">${"y\n\n".repeat(20_000)}`,
		],
		["a long run of spaces", `A${" ".repeat(100_000)}B`],
		["a newline and a long run of spaces", `A\n${" ".repeat(100_000)}B`],
		[
			"a link in each of many paragraphs",
			// One wrapper element keeps the timing on this package: parse5 detaches each
			// top-level fragment node with an array splice, which is quadratic in their number.
			`<span>${Array.from({ length: 20_000 }, (_, i) => `<a href="https://example.com/${i}">x</a>\n\n`).join("")}</span>`,
		],
	])("splits paragraphs after %s within a second", (_shape, html) => {
		const start = process.cpuUsage();
		htmlToPortableText(html);
		const { user, system } = process.cpuUsage(start);

		expect((user + system) / 1000).toBeLessThan(1000);
	});
});

describe("classic editor tables", () => {
	const cellTexts = (table: PortableTextTableBlock) =>
		table.rows.map((row) =>
			row.cells.map((cell) => cell.content.map((span) => span.text).join("")),
		);

	const thHeaderTable = `<table>
<tbody>
<tr>
<th>Employee</th>
<th class="views">Salary</th>
<th></th>
</tr>
<tr class="odd">
<td><a href="http://example.com/">Jane</a></td>
<td>$1</td>
<td>Because that's all Steve Jobs needed for a salary.</td>
</tr>
</tbody>
</table>`;

	it("converts a table between paragraphs into a table block", () => {
		const html = `<p>Before.</p>
<table style="border-collapse: collapse; width: 100%;" border="1">
<tbody>
<tr>
<td><b>Role</b></td>
<td colspan="1"><b>Salary</b></td>
</tr>
<tr>
<td><a href="https://example.com/jobs/developer"><strong>Developer</strong></a></td>
<td>20-50k</td>
</tr>
</tbody>
</table>
<p>After.</p>`;

		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "table", "block"]);
		const table = result[1] as PortableTextTableBlock;
		expect(cellTexts(table)).toEqual([
			["Role", "Salary"],
			["Developer", "20-50k"],
		]);
		expect(table.hasHeaderRow).toBe(false);
		expect(table.rows[0]!.cells.map((cell) => cell.isHeader)).toEqual([undefined, undefined]);
		expect(table.rows[0]!.cells[0]!.content[0]!.marks).toEqual(["strong"]);

		const linkCell = table.rows[1]!.cells[0]!;
		expect(linkCell.markDefs).toEqual([
			{ _type: "link", _key: expect.any(String), href: "https://example.com/jobs/developer" },
		]);
		expect(linkCell.content[0]!.marks).toHaveLength(2);
		expect(linkCell.content[0]!.marks).toEqual(
			expect.arrayContaining(["strong", linkCell.markDefs![0]!._key]),
		);
	});

	it.each([
		["Classic HTML", thHeaderTable],
		[
			"a core/table block",
			`<!-- wp:table -->\n<figure class="wp-block-table">${thHeaderTable}</figure>\n<!-- /wp:table -->`,
		],
	])("marks a first row of <th> cells as the header row in %s", (_source, content) => {
		const [table] = gutenbergToPortableText(content) as PortableTextTableBlock[];

		expect(table!._type).toBe("table");
		expect(table!.hasHeaderRow).toBe(true);
		expect(table!.rows[0]!.cells.map((cell) => cell.isHeader)).toEqual([true, true, true]);
		expect(table!.rows[1]!.cells.map((cell) => cell.isHeader)).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	it("does not mark a first row as the header row when it mixes <th> and <td>", () => {
		const html = `<table>
<tbody>
<tr><th>Jane</th><td>$1</td></tr>
<tr><th>John</th><td>$100K</td></tr>
</tbody>
</table>`;

		const [table] = gutenbergToPortableText(html) as PortableTextTableBlock[];

		expect(table!._type).toBe("table");
		expect(table!.hasHeaderRow).toBe(false);
	});

	it("keeps the image of a table that wraps an image and its caption", () => {
		const html = `<table style="width: 100%;">
<tbody>
<tr>
<td><img class="aligncenter size-full wp-image-42" src="https://example.com/wp-content/uploads/2020/05/classroom.jpg" alt="Classroom" width="680" height="408" /></td>
</tr>
<tr>
<td>Morning session</td>
</tr>
</tbody>
</table>`;

		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["image", "block"]);
		expect(result[0]).toMatchObject({
			asset: { url: "https://example.com/wp-content/uploads/2020/05/classroom.jpg" },
			alt: "Classroom",
		});
		const caption = result[1] as PortableTextTextBlock;
		expect(caption.children.map((span) => span.text).join("")).toContain("Morning session");
	});

	it.each([
		[
			"a caption",
			`<table><caption>Salaries 2024</caption><tbody><tr><td>Developer</td><td>20-50k</td></tr></tbody></table>`,
			["Salaries 2024", "Developer", "20-50k"],
		],
		[
			"footer rows",
			`<table><tbody><tr><td>Developer</td><td>20</td></tr></tbody><tfoot><tr><td>Total</td><td>20</td></tr></tfoot></table>`,
			["Developer", "Total"],
		],
		[
			"rows without end tags",
			`<table><tr><td>Role<td>Salary<tr><td>Developer<td>20-50k</table>`,
			["Role", "Salary", "Developer", "20-50k"],
		],
		[
			"a cell without an end tag",
			`<table><tr><td>Role<td>Salary</td></tr><tr><td>Developer</td><td>20-50k</td></tr></table>`,
			["Role", "Salary", "Developer", "20-50k"],
		],
		[
			"a row without an end tag",
			`<table><tr><td>Role</td><td>Salary</td><tr><td>Developer</td><td>20-50k</td></tr></table>`,
			["Role", "Salary", "Developer", "20-50k"],
		],
		[
			"a merged cell",
			`<table><tbody><tr><th>Item</th><th>Q1</th><th>Q2</th></tr><tr><td colspan="2">Total</td><td>5</td></tr></tbody></table>`,
			["Item", "Q2", "Total", "5"],
		],
		[
			"a heading in a cell",
			`<table><tbody><tr><td><h3>Services</h3>Design and build</td></tr></tbody></table>`,
			["Services", "Design and build"],
		],
		[
			"a list in a cell",
			`<table><tbody><tr><td>Services<ul><li>Design</li><li>Build</li></ul></td></tr></tbody></table>`,
			["Services", "Design", "Build"],
		],
		[
			"a numbered list in a cell",
			`<table><tbody><tr><td>Steps<ol><li>Plan</li><li>Build</li></ol></td></tr></tbody></table>`,
			["Steps", "Plan", "Build"],
		],
		[
			"code in a cell",
			`<table><tbody><tr><td>Install with<pre>pnpm add emdash</pre></td></tr></tbody></table>`,
			["Install with"],
		],
		[
			"a quote in a cell",
			`<table><tbody><tr><td>Review<blockquote>Fast to set up.</blockquote></td></tr></tbody></table>`,
			["Review", "Fast to set up."],
		],
		[
			"a horizontal rule in a cell",
			`<table><tbody><tr><td>Above<hr>Below</td></tr></tbody></table>`,
			["Above", "Below"],
		],
	])("keeps the text of a table with %s as text blocks", (_shape, html, texts) => {
		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).not.toContain("table");
		const text = result
			.flatMap((block) => (block._type === "block" ? block.children.map((span) => span.text) : []))
			.join("");
		for (const expected of texts) expect(text).toContain(expected);
	});

	it("keeps paragraphs in one cell apart", () => {
		const html = `<table><tbody><tr>
<td><p>Line one</p><p>Line two</p></td>
<td>Intro<p>Detail</p></td>
<td><p>Price</p>per month</td>
<td><strong>Opening hours</strong>
<p>Mon-Fri 9-17</p></td>
<td><div><p>Only line</p></div></td>
<td><div><p>Wrapped</p></div>after</td>
</tr></tbody></table>`;

		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["table"]);
		expect(cellTexts(result[0] as PortableTextTableBlock)[0]).toEqual([
			"Line one\nLine two",
			"Intro\nDetail",
			"Price\nper month",
			"Opening hours\nMon-Fri 9-17",
			"Only line",
			"Wrapped\nafter",
		]);
	});

	it.each([
		[
			"beside a cell of the outer table",
			`<table><tbody><tr>
<td>Opening hours</td>
<td><table><tbody><tr><td>Mon</td><td>9-17</td></tr></tbody></table></td>
</tr></tbody></table>`,
			[["Mon", "9-17"]],
		],
		[
			"with an empty header row, below a row of the outer table",
			`<table><tbody>
<tr><td>Opening hours</td></tr>
<tr><td><table><thead><tr><th></th></tr></thead><tbody><tr><td>Mon 9-17</td></tr></tbody></table></td></tr>
</tbody></table>`,
			[[""], ["Mon 9-17"]],
		],
	])("converts a nested table on its own: %s", (_shape, html, rows) => {
		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "table"]);
		const outerText = result[0] as PortableTextTextBlock;
		expect(outerText.children.map((span) => span.text).join("")).toContain("Opening hours");
		expect(cellTexts(result[1] as PortableTextTableBlock)).toEqual(rows);
	});

	it("reads a table inside a <div> as text", () => {
		const html = `<div><table><tr><td>Role</td><td>Salary</td></tr></table></div><p>After.</p>`;

		const result = gutenbergToPortableText(html) as PortableTextTextBlock[];

		expect(result.map((block) => block._type)).toEqual(["block", "block"]);
		expect(result[0]!.children.map((span) => span.text).join("")).toBe("RoleSalary");
	});

	it("leaves a table inside an HTML comment out", () => {
		const html = `<p>Before</p><!--<table><tr><td>Hidden</td></tr></table>--><p>After</p>`;

		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "block"]);
		expect(
			(result as PortableTextTextBlock[]).map((block) =>
				block.children.map((span) => span.text).join(""),
			),
		).toEqual(["Before", "After"]);
	});

	it("converts a table after an HTML comment", () => {
		const html = `<p>Intro</p><!--more--><table><tr><td>Shown</td></tr></table>`;

		const result = gutenbergToPortableText(html);

		expect(result.map((block) => block._type)).toEqual(["block", "table"]);
		expect(cellTexts(result[1] as PortableTextTableBlock)).toEqual([["Shown"]]);
	});

	it.each([
		["unclosed table start tags", "<table".repeat(50_000), []],
		[
			"table start tags in an HTML comment",
			`<!--${"<table ".repeat(25_000)}>${"<table>".repeat(25_000)}</table>-->`,
			[],
		],
		[
			"spaces after a colspan attribute name",
			`<table><tr><td>colspan=${" ".repeat(100_000)}x</td></tr></table>`,
			["table"],
		],
		["row start tags without end tags", `<table>${"<tr".repeat(20_000)}</table>`, []],
		["rows without end tags", `<table>${"<tr><td>x</td>".repeat(20_000)}</table>`, ["block"]],
		["cell start tags without end tags", `<table><tr>${"<td".repeat(20_000)}</tr></table>`, []],
		["table tags after an unclosed HTML comment", `<!--${"<table>-".repeat(50_000)}</table>`, []],
		[
			"table start tags in an attribute value",
			`<span title="${"<table>".repeat(50_000)}</table>">Text</span>`,
			["block"],
		],
	])("converts %s within a second", (_shape, html, types) => {
		const started = performance.now();
		const result = gutenbergToPortableText(html);

		expect(performance.now() - started).toBeLessThan(1000);
		expect(result.map((block) => block._type)).toEqual(types);
	});
});

describe("WordPress.com classic editor content", () => {
	// Test case from sparge.wordpress.com - classic editor with linked images
	// and HTML entities in URLs (&#038; instead of &)
	const spargePostContent = `<p><a href="https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg"><img data-attachment-id="238" data-permalink="https://sparge.wordpress.com/2011/11/27/now-brewing-hip-hop-nelson-sauvin/hip-hop/" data-orig-file="https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg" data-orig-size="384,560" data-comments-opened="1" data-image-meta="{&quot;aperture&quot;:&quot;0&quot;,&quot;credit&quot;:&quot;&quot;,&quot;camera&quot;:&quot;&quot;,&quot;caption&quot;:&quot;&quot;,&quot;created_timestamp&quot;:&quot;0&quot;,&quot;copyright&quot;:&quot;&quot;,&quot;focal_length&quot;:&quot;0&quot;,&quot;iso&quot;:&quot;0&quot;,&quot;shutter_speed&quot;:&quot;0&quot;,&quot;title&quot;:&quot;&quot;}" data-image-title="hip-hop" data-image-description="" data-image-caption="" data-medium-file="https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg?w=205" data-large-file="https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg?w=384" class="alignright size-medium wp-image-238" title="hip-hop" src="https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg?w=205&#038;h=300" alt="" width="205" height="300" /></a>Hip Hops Nelson Sauvin is the first of my Christmas brews.</p>
<p>It's inspired by <a href="http://www.brewdog.com/product/77-lager" target="_blank" rel="noopener">BrewDog 77</a>, which is a classic lager dry-hopped with Nelson Sauvin. OK, so Hip Hops is 6.3% rather than 4.9%, and uses ordinary Saaz in the boil, but the essence is the same: it's a delicious, crisp German-style lager, given a New Zealand accent with a big hit of Nelson Sauvin.</p>`;

	it("extracts linked images with decoded URLs", () => {
		const result = htmlToPortableText(spargePostContent);

		// Should have at least one image block
		const imageBlocks = result.filter((b) => b._type === "image");
		expect(imageBlocks.length).toBeGreaterThanOrEqual(1);

		// First block should be the image
		const img = imageBlocks[0];
		expect(img._type).toBe("image");

		// URL should have decoded HTML entities (& not &#038;)
		expect(img.asset.url).toBe(
			"https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg?w=205&h=300",
		);
		expect(img.asset.url).not.toContain("&#038;");

		// Link should be preserved
		expect(img.link).toBe("https://sparge.wordpress.com/wp-content/uploads/2011/11/hip-hop.jpg");
	});

	it.each([
		[
			"an attribute after it that ends in href",
			'<p><a\n\thref="https://example.com/full.jpg"\n\tdata-href="https://wrong.example/"><img\n\tsrc="https://example.com/thumb.jpg" alt="Hall" /></a></p>',
			"https://example.com/full.jpg",
		],
		[
			"href text in an attribute value before it",
			`<p><a title="Open href='https://wrong.example/'" href="https://example.com/full.jpg"><img src="https://example.com/thumb.jpg" alt="Hall"></a></p>`,
			"https://example.com/full.jpg",
		],
		[
			"an apostrophe in its double-quoted value",
			`<p><a href="https://example.com/hall's-plan.jpg"><img src="https://example.com/thumb.jpg" alt="Hall"></a></p>`,
			"https://example.com/hall's-plan.jpg",
		],
	])("takes a linked image's link from its href with %s", (_shape, html, link) => {
		expect(htmlToPortableText(html)).toEqual([
			expect.objectContaining({
				_type: "image",
				asset: expect.objectContaining({ url: "https://example.com/thumb.jpg" }),
				alt: "Hall",
				link,
			}),
		]);
	});

	it.each([
		["in a paragraph", '<p><img src="https://example.com/hall.jpg" alt="Hall > Floor 2"></p>'],
		["outside a paragraph", '<img src="https://example.com/hall.jpg" alt="Hall > Floor 2">'],
	])("keeps an image's alt text that contains > %s", (_place, html) => {
		expect(htmlToPortableText(html)).toEqual([
			expect.objectContaining({ _type: "image", alt: "Hall > Floor 2" }),
		]);
	});

	it.each([
		[
			"a paragraph with a link start tag and a long run of tabs",
			`<p><a${"\t".repeat(100_000)}</p>`,
		],
		[
			"a paragraph with a link start tag and many href attributes",
			`<p><a\thref="!"${'href="!"'.repeat(20_000)}</p>`,
		],
		["a paragraph with an image tag and a long run of tabs", `<p><img${"\t".repeat(100_000)}</p>`],
		["an image tag with a long run of tabs outside a paragraph", `<img${"\t".repeat(100_000)}`],
		["repeated paragraph start tags without a closing bracket", "<p ".repeat(100_000)],
	])("converts %s within a second", (_shape, html) => {
		const start = process.cpuUsage();
		const result = htmlToPortableText(html);
		const { user, system } = process.cpuUsage(start);

		expect((user + system) / 1000).toBeLessThan(1000);
		expect(result).toEqual([]);
	});

	it("preserves text content alongside images", () => {
		const result = htmlToPortableText(spargePostContent);

		// Should have text blocks with the paragraph content
		const textBlocks = result.filter((b) => b._type === "block");
		expect(textBlocks.length).toBeGreaterThanOrEqual(1);

		// Check that text content is preserved
		const allText = textBlocks.flatMap((b) => b.children.map((c) => c.text)).join("");
		expect(allText).toContain("Hip Hops Nelson Sauvin");
		expect(allText).toContain("Christmas brews");
	});

	it("preserves links in text", () => {
		const result = htmlToPortableText(spargePostContent);

		// Should have text blocks with links
		const textBlocks = result.filter((b) => b._type === "block");

		// Find block with BrewDog link
		const blockWithLink = textBlocks.find((b) => b.markDefs?.length);
		expect(blockWithLink).toBeDefined();
		expect(blockWithLink?.markDefs).toContainEqual(
			expect.objectContaining({
				_type: "link",
				href: "http://www.brewdog.com/product/77-lager",
			}),
		);
	});

	it("decodes HTML entities in standalone image src", () => {
		const html = `<img src="https://example.com/photo.jpg?w=200&#038;h=300" alt="test">`;
		const result = htmlToPortableText(html);

		expect(result).toHaveLength(1);
		const img = result[0] as PortableTextImageBlock;
		expect(img._type).toBe("image");
		expect(img.asset.url).toBe("https://example.com/photo.jpg?w=200&h=300");
	});

	it("decodes &#38; variant in URLs", () => {
		const html = `<p><img src="https://example.com/photo.jpg?a=1&#38;b=2" alt="test"></p>`;
		const result = htmlToPortableText(html);

		const img = result.find((b) => b._type === "image") as PortableTextImageBlock;
		expect(img.asset.url).toBe("https://example.com/photo.jpg?a=1&b=2");
	});

	it("decodes &amp; in URLs", () => {
		const html = `<p><img src="https://example.com/photo.jpg?a=1&amp;b=2" alt="test"></p>`;
		const result = htmlToPortableText(html);

		const img = result.find((b) => b._type === "image") as PortableTextImageBlock;
		expect(img.asset.url).toBe("https://example.com/photo.jpg?a=1&b=2");
	});

	// Test for figure with HTML entities
	it("decodes HTML entities in figure images", () => {
		const html = `<figure><img src="https://example.com/photo.jpg?w=200&#038;h=300" alt="test"><figcaption>Caption</figcaption></figure>`;
		const result = htmlToPortableText(html);

		const img = result[0] as PortableTextImageBlock;
		expect(img._type).toBe("image");
		expect(img.asset.url).toBe("https://example.com/photo.jpg?w=200&h=300");
		expect(img.caption).toBe("Caption");
	});
});

describe("parseGutenbergBlocks", () => {
	it("parses blocks without converting", () => {
		const content = `<!-- wp:paragraph -->
<p>Hello</p>
<!-- /wp:paragraph -->`;

		const blocks = parseGutenbergBlocks(content);

		expect(blocks).toHaveLength(1);
		expect(blocks[0]?.blockName).toBe("core/paragraph");
		expect(blocks[0]?.innerHTML).toContain("Hello");
	});

	it("returns empty array for empty content", () => {
		expect(parseGutenbergBlocks("")).toEqual([]);
	});

	it("preserves block attributes", () => {
		const content = `<!-- wp:heading {"level":3,"align":"center"} -->
<h3>Title</h3>
<!-- /wp:heading -->`;

		const blocks = parseGutenbergBlocks(content);

		expect(blocks[0]?.attrs).toMatchObject({
			level: 3,
			align: "center",
		});
	});

	it("handles nested blocks", () => {
		const content = `<!-- wp:columns -->
<div>
<!-- wp:column -->
<div>
<!-- wp:paragraph -->
<p>Nested</p>
<!-- /wp:paragraph -->
</div>
<!-- /wp:column -->
</div>
<!-- /wp:columns -->`;

		const blocks = parseGutenbergBlocks(content);

		expect(blocks[0]?.blockName).toBe("core/columns");
		expect(blocks[0]?.innerBlocks.length).toBeGreaterThan(0);
	});
});
