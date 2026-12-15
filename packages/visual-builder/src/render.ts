/**
 * Render a layout document to public HTML.
 *
 * Every piece of administrator text is HTML-escaped. Style comes only from
 * `styleToCss` and `columnsToCss`, written into one `<style>` element with
 * generated class names, so no administrator string reaches a `style`
 * attribute or a selector. URLs are re-checked here because the document may
 * not have come through `parseLayout`.
 */

import type { Block, LayoutDocument, MediaRef, Style } from "./document.js";
import { columnsToCss, resolveDevice, styleToCss, type Device, type StyleTarget } from "./style.js";

export type Chrome = "header" | "main" | "footer";

export interface ResolvedMedia {
	src: string;
	alt: string;
}

/** Resolve a media id to a public source. Null when the media no longer exists. */
export type ResolveMedia = (id: string) => ResolvedMedia | null;

const BREAKPOINTS = { tablet: 1024, mobile: 640 } as const;

const ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

// oxlint-disable-next-line no-control-regex
const FORBIDDEN_URL_CHARS = /[\u0000-\u0020\u007f-\u009f\\]/;

function isSafeUrl(value: unknown, schemes: readonly string[]): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
	if (FORBIDDEN_URL_CHARS.test(value)) return false;
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
	if (scheme) return schemes.includes(scheme[1]!.toLowerCase());
	return value.startsWith("/") && !value.startsWith("//");
}

function headingLevel(level: unknown): 1 | 2 | 3 | 4 {
	return level === 1 || level === 2 || level === 3 || level === 4 ? level : 2;
}

interface Rules {
	desktop: string[];
	tablet: string[];
	mobile: string[];
}

/**
 * Collect the CSS rules for one element. Each device carries the fully resolved
 * style, so a rule is only written when it differs from the next wider device.
 * `display` is restored when a wider device hid the element and this one shows it.
 */
function addRules(
	rules: Rules,
	selector: string,
	baseDeclarations: string,
	display: string,
	style: Style,
	target: StyleTarget,
	extra?: (device: Device) => string,
): void {
	const body = (device: Device, previous: Device | undefined): string => {
		const parts = [styleToCss(style, device, target), extra?.(device) ?? ""].filter(Boolean);
		if (previous) {
			const wasHidden = resolveDevice(style, previous).visibility === "hidden";
			const isHidden = resolveDevice(style, device).visibility === "hidden";
			if (wasHidden && !isHidden) parts.push(`display:${display}`);
		}
		return parts.join(";");
	};

	const desktop = body("desktop", undefined);
	const tablet = body("tablet", "desktop");
	const mobile = body("mobile", "tablet");

	const desktopRule = [baseDeclarations, desktop].filter(Boolean).join(";");
	if (desktopRule) rules.desktop.push(`${selector}{${desktopRule}}`);
	if (tablet && tablet !== desktop) rules.tablet.push(`${selector}{${tablet}}`);
	if (mobile && mobile !== tablet) rules.mobile.push(`${selector}{${mobile}}`);
}

function renderStyleElement(rules: Rules): string {
	const css = [
		...rules.desktop,
		rules.tablet.length > 0 ? `@media (max-width:${BREAKPOINTS.tablet}px){${rules.tablet.join("")}}` : "",
		rules.mobile.length > 0 ? `@media (max-width:${BREAKPOINTS.mobile}px){${rules.mobile.join("")}}` : "",
	]
		.filter(Boolean)
		.join("");
	if (!css) return "";
	// "<" can only come from a stored image URL. Encode it so the text can never
	// close the style element.
	return `<style>${css.replaceAll("<", "%3C")}</style>`;
}

function renderBlock(
	block: Block,
	id: string,
	rules: Rules,
	resolveMedia: ResolveMedia,
): string {
	const selector = `.${id}`;
	const style = block.style;

	switch (block.type) {
		case "heading": {
			const tag = `h${headingLevel(block.level)}`;
			addRules(rules, selector, "", "block", style, "block");
			return `<${tag} class="${id}">${escapeHtml(String(block.text))}</${tag}>`;
		}
		case "text": {
			addRules(rules, selector, "", "block", style, "block");
			const text = escapeHtml(String(block.text)).replaceAll(/\r\n|\r|\n/g, "<br>");
			return `<p class="${id}">${text}</p>`;
		}
		case "image": {
			addRules(rules, selector, "display:block;max-width:100%;height:auto", "block", style, "image");
			const image: Partial<MediaRef> = block.image ?? {};
			const resolved = typeof image.id === "string" ? resolveMedia(image.id) : null;
			const alt = typeof image.alt === "string" && image.alt !== "" ? image.alt : (resolved?.alt ?? "");
			const src =
				resolved && isSafeUrl(resolved.src, ["http", "https"]) ? ` src="${escapeHtml(resolved.src)}"` : "";
			return `<img class="${id}"${src} alt="${escapeHtml(alt)}" loading="lazy">`;
		}
		case "button": {
			addRules(rules, selector, "display:inline-block", "inline-block", style, "block");
			const href = isSafeUrl(block.url, ["http", "https", "mailto", "tel"]) ? ` href="${escapeHtml(block.url)}"` : "";
			const target = block.newTab === true ? ' target="_blank" rel="noopener noreferrer"' : "";
			return `<a class="${id}"${href}${target}>${escapeHtml(String(block.label))}</a>`;
		}
		case "spacer": {
			addRules(rules, selector, "", "block", style, "block");
			return `<div class="${id}" aria-hidden="true"></div>`;
		}
		default:
			return "";
	}
}

/**
 * Render `doc` inside the `chrome` element. An empty document renders the bare
 * element. `resolveMedia` maps an image's media id to its public source.
 */
export function renderLayout(doc: LayoutDocument, chrome: Chrome, resolveMedia: ResolveMedia): string {
	const rules: Rules = { desktop: [], tablet: [], mobile: [] };

	const sections = doc.sections.map((section, s) => {
		const sectionId = `vb-${chrome}-${s}`;
		addRules(rules, `.${sectionId}`, "display:grid", "grid", section.style, "section", (device) =>
			columnsToCss(section.columns, device),
		);
		const columns = section.columns.map((column, c) => {
			const blocks = column.blocks
				.map((block, b) => renderBlock(block, `${sectionId}-${c}-${b}`, rules, resolveMedia))
				.join("");
			return `<div class="vb-col">${blocks}</div>`;
		});
		return `<section class="${sectionId}">${columns.join("")}</section>`;
	});

	if (sections.length === 0) return `<${chrome}></${chrome}>`;
	return `<${chrome}>${renderStyleElement(rules)}${sections.join("")}</${chrome}>`;
}
