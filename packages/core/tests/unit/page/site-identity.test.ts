/**
 * renderSiteIdentity() Tests
 *
 * Bug context (#831): user-configured site favicons were not emitted into
 * `<head>` by core. The 17 template `Base.astro` files emitted their own
 * `<link rel="icon">` but only when the template had been updated post
 * #448, and even then dropped the `type` attribute, so SVG favicons did
 * not render in Chromium browsers (which require `type="image/svg+xml"`
 * when the URL has no `.svg` extension).
 *
 * Fix: a first-party `renderSiteIdentity()` helper that emits the favicon
 * tag with the correct MIME type. Lives outside the plugin contribution
 * pipeline because that pipeline's `isSafeHref` check rejects same-origin
 * paths like `/_emdash/api/media/file/...`.
 */

import { describe, it, expect } from "vitest";

import { renderSiteIdentity } from "../../../src/page/site-identity.js";
import type { BylineInfo } from "../../../src/plugins/types.js";

function author(
	id: string,
	displayName: string,
	profileLinks: NonNullable<BylineInfo["profileLinks"]>,
) {
	return {
		id,
		slug: id,
		displayName,
		bio: null,
		websiteUrl: null,
		avatarMediaId: null,
		locale: "en",
		translationGroup: id,
		profileLinks,
	};
}

describe("renderSiteIdentity", () => {
	it("returns empty string when no input provided", () => {
		expect(renderSiteIdentity(undefined)).toBe("");
	});

	it("returns empty string when input has no favicon", () => {
		expect(renderSiteIdentity({})).toBe("");
	});

	it("returns empty string when favicon has no resolved URL", () => {
		// Unresolved MediaReference (no url field) should be a no-op.
		expect(
			renderSiteIdentity({
				favicon: { mediaId: "med_123" },
			}),
		).toBe("");
	});

	it("emits link tag for favicon with URL", () => {
		const html = renderSiteIdentity({
			favicon: {
				mediaId: "med_123",
				url: "/_emdash/api/media/file/abc.png",
				contentType: "image/png",
			},
		});
		expect(html).toBe('<link rel="icon" href="/_emdash/api/media/file/abc.png" type="image/png">');
	});

	it("includes type attribute for SVG favicons (the #831 bug)", () => {
		// SVG URLs from EmDash are extension-less (`/_emdash/api/media/file/<ulid>`),
		// so without `type="image/svg+xml"` Chromium will not render them.
		const html = renderSiteIdentity({
			favicon: {
				mediaId: "med_svg",
				url: "/_emdash/api/media/file/01KNTC51CKNJG1RFP3YV93BR17",
				contentType: "image/svg+xml",
			},
		});
		expect(html).toContain('type="image/svg+xml"');
	});

	it("omits type attribute when contentType is not set", () => {
		// Tolerate older stored references that predate contentType resolution.
		const html = renderSiteIdentity({
			favicon: {
				mediaId: "med_legacy",
				url: "/_emdash/api/media/file/legacy.ico",
			},
		});
		expect(html).toBe('<link rel="icon" href="/_emdash/api/media/file/legacy.ico">');
		expect(html).not.toContain("type=");
	});

	it("escapes hostile content in href and type", () => {
		// MediaReference URLs come from a controlled construction in
		// resolveMediaReference, but the renderer should still escape attribute
		// contents defensively.
		const html = renderSiteIdentity({
			favicon: {
				mediaId: "med_x",
				url: '/path"><script>alert(1)</script>',
				contentType: 'image/png"><x',
			},
		});
		expect(html).not.toContain("<script>");
		expect(html).toContain("&quot;");
		expect(html).toContain("&lt;");
	});
	it('emits rel="me" for verified https-resolving site links only', () => {
		const html = renderSiteIdentity({
			identity: {
				links: [
					{ id: "gh", platform: "github", value: "alice", sameAs: true, relMe: true },
					{
						id: "masto",
						platform: "mastodon",
						value: "https://mastodon.social/@alice",
						sameAs: true,
						relMe: true,
					},
					{
						id: "http",
						platform: "custom",
						value: "http://example.com/alice",
						sameAs: true,
						relMe: true,
					},
					{ id: "off", platform: "twitter", value: "alice", sameAs: true, relMe: false },
					{ id: "wechat", platform: "wechat", value: "wxid_alice", sameAs: true, relMe: true },
				],
			},
		});

		expect(html).toBe(
			[
				'<link rel="me" href="https://github.com/alice">',
				'<link rel="me" href="https://mastodon.social/@alice">',
			].join("\n"),
		);
	});

	it('omits malformed Mastodon instances from rel="me" output', () => {
		const html = renderSiteIdentity({
			identity: {
				links: [
					{
						id: "malformed-mastodon",
						platform: "mastodon",
						value: "@alice@evil.com:bad.test",
						relMe: true,
					},
				],
			},
		});

		expect(html).toBe("");
	});

	it('includes author archive rel="me" links and deduplicates site links', () => {
		const html = renderSiteIdentity({
			identity: {
				links: [{ id: "site", platform: "github", value: "acme", relMe: true }],
			},
			authors: [
				author("alice", "Alice", [
					{ id: "author", platform: "github", value: "alice", relMe: true },
					{ id: "site-duplicate", platform: "github", value: "acme", relMe: true },
					{ id: "unverified", platform: "twitter", value: "alice", relMe: false },
				]),
			],
		});

		expect(html).toBe(
			[
				'<link rel="me" href="https://github.com/acme">',
				'<link rel="me" href="https://github.com/alice">',
			].join("\n"),
		);
	});

	it("keeps links with matching IDs from different authors", () => {
		const html = renderSiteIdentity({
			authors: [
				author("alice", "Alice", [
					{ id: "link-github", platform: "github", value: "alice", relMe: true },
				]),
				author("bob", "Bob", [
					{ id: "link-github", platform: "github", value: "bob", relMe: true },
				]),
			],
		});

		expect(html).toBe(
			[
				'<link rel="me" href="https://github.com/alice">',
				'<link rel="me" href="https://github.com/bob">',
			].join("\n"),
		);
	});

	it('escapes rel="me" href values and drops invalid stored links', () => {
		const html = renderSiteIdentity({
			identity: {
				links: [
					{
						id: "bad-inject",
						platform: "custom",
						label: "Bad",
						value: "javascript:alert(1)",
						relMe: true,
					},
					{
						id: "quoted",
						platform: "custom",
						label: "Quoted",
						value: 'https://example.com/"onload="x',
						relMe: true,
					},
				],
			},
		});

		expect(html).toContain('href="https://example.com/&quot;onload=&quot;x"');
		expect(html).not.toContain("javascript:");
	});
});
