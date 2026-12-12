/**
 * Portable Text Types
 *
 * Defines the structure of Portable Text blocks used in EmDash.
 */

import type { PortableTextTableBlock } from "@emdash-cms/internal-utils/portable-text-table";

export type {
	PortableTextTableAlignment,
	PortableTextTableBlock,
	PortableTextTableCell,
	PortableTextTableRow,
} from "@emdash-cms/internal-utils/portable-text-table";

/**
 * Base span (inline text)
 */
export interface PortableTextSpan {
	_type: "span";
	_key: string;
	text: string;
	marks?: string[];
}

/**
 * Mark definition (bold, italic, link, etc.)
 */
export interface PortableTextMarkDef {
	_type: string;
	_key: string;
	[key: string]: unknown;
}

/**
 * Link mark definition
 */
export interface PortableTextLinkMark extends PortableTextMarkDef {
	_type: "link";
	href: string;
	blank?: boolean;
}

/**
 * Text block (paragraph, heading, etc.)
 */
export interface PortableTextTextBlock {
	_type: "block";
	_key: string;
	style?: "normal" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote";
	listItem?: "bullet" | "number";
	level?: number;
	listId?: string;
	listStart?: number;
	children: PortableTextSpan[];
	markDefs?: PortableTextMarkDef[];
	textAlign?: "left" | "center" | "right" | "justify";
}

/**
 * Image block
 */
export interface PortableTextImageBlock {
	_type: "image";
	_key: string;
	asset: {
		_ref: string;
		url?: string;
		/** Provider ID for external media (e.g., "cloudflare-images") */
		provider?: string;
	};
	alt?: string;
	caption?: string;
	title?: string;
	/** Original image width */
	width?: number;
	/** Original image height */
	height?: number;
	/** Display width for this instance (overrides original) */
	displayWidth?: number;
	/** Display height for this instance (overrides original) */
	displayHeight?: number;
	alignment?: "left" | "center" | "right" | "wide" | "full";
	/**
	 * Optional link. When set, the image is rendered inside an `<a>` using
	 * `sanitizeHref`-validated `href`. Mirrors `PortableTextLinkMark`.
	 *
	 * The bare string form is legacy: `gutenberg-to-portable-text` emits
	 * `link: "https://…"` for linked images, so WordPress-imported content
	 * carries it. Read the field through `normalizeImageLink()`.
	 */
	link?: string | PortableTextImageLink;
	/** Image shown instead of this one in a dark color scheme. */
	darkVariant?: PortableTextImageDarkVariant;
}

/**
 * Dark color scheme counterpart of a Portable Text image. Alt text, caption,
 * link, alignment, and display size come from the image that carries it.
 */
export interface PortableTextImageDarkVariant {
	asset: {
		_ref: string;
		url?: string;
		/** Provider ID for external media (e.g., "cloudflare-images") */
		provider?: string;
	};
	width?: number;
	height?: number;
	blurhash?: string;
	dominantColor?: string;
}

/**
 * Canonical link shape on a Portable Text image block.
 */
export interface PortableTextImageLink {
	href: string;
	blank?: boolean;
}

/**
 * A single image inside a gallery block. Mirrors the shape produced by
 * gutenberg-to-portable-text and consumed by Gallery.astro.
 */
export interface PortableTextGalleryImage {
	_type: "image";
	_key: string;
	asset: {
		/** Present on WordPress-imported galleries; always emitted on round-trip */
		_type?: "reference";
		_ref: string;
		url?: string;
		/** Provider ID for external media (e.g., "cloudflare-images") */
		provider?: string;
	};
	alt?: string;
	caption?: string;
	width?: number;
	height?: number;
	focalX?: number;
	focalY?: number;
	/** LQIP blurhash placeholder (images only) */
	blurhash?: string;
	/** LQIP dominant-color placeholder, as a CSS color (images only) */
	dominantColor?: string;
}

/**
 * Gallery block (grid of images with optional per-image captions)
 */
export interface PortableTextGalleryBlock {
	_type: "gallery";
	_key: string;
	images: PortableTextGalleryImage[];
	columns?: number;
}

/**
 * Code block
 */
export interface PortableTextCodeBlock {
	_type: "code";
	_key: string;
	code: string;
	language?: string;
	filename?: string;
}

/**
 * HTML block (raw HTML content)
 */
export interface PortableTextHtmlBlock {
	_type: "htmlBlock";
	_key: string;
	html: string;
	/** Styles for the isolated frame. Not used when the block renders inline. */
	css?: string;
	/** Script for the isolated frame. Not used when the block renders inline. */
	js?: string;
	/** Render in a sandboxed frame instead of as inline, sanitized HTML. */
	isolated?: boolean;
}

/**
 * Iframe block (a page from another site)
 */
export interface PortableTextIframeBlock {
	_type: "iframe";
	_key: string;
	/** An absolute https URL. */
	src: string;
	title?: string;
	/** Whole numbers from 1 to 10000. With both set, they give the aspect ratio. */
	width?: number;
	height?: number;
	/** Permissions policy features for the embedded page. */
	allow?: string;
	allowFullscreen?: boolean;
}

/**
 * Video block (a Media Library video, or a media provider's)
 */
export interface PortableTextVideoBlock {
	_type: "video";
	_key: string;
	/** Absent while the block is empty, before an editor adds a video to it. */
	asset?: {
		/** Media Library id, or the provider's asset id */
		_ref: string;
		/** File URL of a Media Library video, which needs it to play */
		url?: string;
		/** Provider ID for external media (e.g., "cloudflare-stream"); omitted for the Media Library */
		provider?: string;
	};
	caption?: string;
	/** Size in pixels, in whole numbers. Gives the player its aspect ratio before the video loads. */
	width?: number;
	height?: number;
}

/**
 * Unknown/custom block (preserved for plugin compatibility)
 */
export interface PortableTextUnknownBlock {
	_type: string;
	_key: string;
	[key: string]: unknown;
}

/**
 * Any Portable Text block
 */
export type PortableTextBlock =
	| PortableTextTextBlock
	| PortableTextImageBlock
	| PortableTextGalleryBlock
	| PortableTextCodeBlock
	| PortableTextHtmlBlock
	| PortableTextIframeBlock
	| PortableTextVideoBlock
	| PortableTextTableBlock
	| PortableTextUnknownBlock;

/**
 * ProseMirror JSON types (simplified for TipTap)
 */
export interface ProseMirrorMark {
	type: string;
	attrs?: Record<string, unknown>;
}

export interface ProseMirrorNode {
	type: string;
	attrs?: Record<string, unknown>;
	content?: ProseMirrorNode[];
	marks?: ProseMirrorMark[];
	text?: string;
}

export interface ProseMirrorDocument {
	type: "doc";
	content: ProseMirrorNode[];
}
