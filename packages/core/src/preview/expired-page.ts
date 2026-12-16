import type { PreviewLinkPageLabels } from "@emdash-cms/admin/locales/server";

import { escapeHtml } from "../api/escape.js";

/*
 * Isometric projection. World x runs down-right, y down-left and z up, around
 * the screen origin ORIGIN. Each helper returns the SVG transform that maps flat
 * 2D drawing coordinates onto one world plane, so shapes are drawn as ordinary
 * rects and paths and the matrix tilts them.
 */
const ORIGIN_X = 220;
const ORIGIN_Y = 170;
const COS30 = 0.866;

const num = (n: number) => Number(n.toFixed(2)).toString();

/** The horizontal plane at height `z`; drawing coordinates are world (x, y). */
const floor = (z: number) => `matrix(${COS30} .5 -${COS30} .5 ${ORIGIN_X} ${num(ORIGIN_Y - z)})`;

/** The upright plane at world `y`; drawing coordinates are (x, -z). */
const wallAlongX = (y: number) =>
	`matrix(${COS30} .5 0 1 ${num(ORIGIN_X - COS30 * y)} ${num(ORIGIN_Y + 0.5 * y)})`;

/** The upright plane at world `x`; drawing coordinates are (y, -z). */
const wallAlongY = (x: number) =>
	`matrix(-${COS30} .5 0 1 ${num(ORIGIN_X + COS30 * x)} ${num(ORIGIN_Y + 0.5 * x)})`;

/*
 * The EmDash mark as a slab: a 96-unit rounded square, 14 units thick, with the
 * dash raised on top. Only the front half of the base outline is stroked, since
 * the back half is hidden behind the slab.
 */
const TILE_FRONT_EDGE =
	"M-43.31 43.31A16 16 0 0 0 -32 48L32 48A16 16 0 0 0 48 32L48 -32A16 16 0 0 0 43.31 -43.31";

const ILLUSTRATION_BASE = `
<defs>
<pattern id="pl-dots" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="${floor(0)}"><circle cx="6" cy="6" r=".9" class="pl-dot"/></pattern>
<radialGradient id="pl-fade"><stop offset=".35" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<mask id="pl-mask"><ellipse cx="228" cy="168" rx="210" ry="96" fill="url(#pl-fade)"/></mask>
</defs>
<g mask="url(#pl-mask)">
<rect x="0" y="0" width="480" height="260" fill="url(#pl-dots)"/>
<g transform="${floor(0)}" class="pl-guide">
<path d="M-48 -100V100M48 -100V100M-100 -48H100M-100 48H100"/>
</g>
</g>
<g transform="${floor(0)}">
<rect x="-48" y="-48" width="96" height="96" rx="16" class="pl-side"/>
<path d="${TILE_FRONT_EDGE}" class="pl-edge"/>
</g>
<path d="M${num(ORIGIN_X - 75.02)} ${ORIGIN_Y - 14}v14M${num(ORIGIN_X + 75.02)} ${ORIGIN_Y - 14}v14" class="pl-edge"/>
<g transform="${floor(14)}">
<rect x="-48" y="-48" width="96" height="96" rx="16" class="pl-top"/>
<rect x="-4" y="-34" width="8" height="8" class="pl-top"/>
</g>
<rect transform="${wallAlongX(4.5)}" x="-26" y="-18" width="52" height="4" class="pl-heat-left"/>
<rect transform="${wallAlongY(26)}" x="-4.5" y="-18" width="9" height="4" class="pl-heat-right"/>
<rect transform="${floor(18)}" x="-26" y="-4.5" width="52" height="9" class="pl-heat"/>
<path d="M${num(ORIGIN_X + COS30 * 30)} 85v19" class="pl-edge"/>
<path d="M${num(ORIGIN_X + COS30 * 30)} 117v24" class="pl-edge pl-dashed"/>
<path d="M${num(ORIGIN_X + COS30 * 30 - 7)} 115.5l14 -10" class="pl-cut"/>
<rect transform="${wallAlongX(-33)}" x="-56" y="-104" width="160" height="32" rx="7" class="pl-back"/>
<g transform="${wallAlongX(-30)}">
<rect x="-56" y="-104" width="160" height="32" rx="7" class="pl-top"/>
<text x="-22" y="-88" dominant-baseline="central" class="pl-url">?_preview=pl_01JF8Q…</text>
`;

const ILLUSTRATION_GLYPH = {
	expired: `<circle cx="-38" cy="-88" r="9" class="pl-face"/>
<path d="M-38 -88v-5.5" class="pl-hand"/>
<path d="M-38 -88l4.5 2.5" class="pl-cut"/>
<circle cx="-38" cy="-88" r="1.1" class="pl-heat"/>`,
	revoked: `<circle cx="-38" cy="-88" r="9" class="pl-face pl-cut"/>
<path d="M-44.36 -94.36l12.72 12.72" class="pl-cut"/>`,
} as const;

function illustration(status: "expired" | "revoked"): string {
	return `<svg class="pl-art" viewBox="40 16 400 216" aria-hidden="true" focusable="false">${ILLUSTRATION_BASE}${ILLUSTRATION_GLYPH[status]}
</g>
</svg>`;
}

const EMDASH_MARK = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><rect x=".75" y=".75" width="14.5" height="14.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="3.8" y="7.3" width="8.4" height="1.4" fill="currentColor"/></svg>`;

const TICKS = `<svg class="pl-ticks" viewBox="0 0 64 10" width="64" height="10" aria-hidden="true" focusable="false"><path d="M1 0v10M4 0v10M6 0v10M10 0v10M12 0v10M13.5 0v10M18 0v10M21 0v10M23 0v10M27 0v10M30 0v10M31.5 0v10M35 0v10M39 0v10M41 0v10M44 0v10M48 0v10M49.5 0v10M53 0v10M56 0v10M58 0v10M63 0v10"/></svg>`;

/**
 * The page a share link shows once it has expired or been turned off, in
 * place of the published page the visitor would otherwise get with no
 * explanation.
 */
export function renderPreviewLinkPage(input: {
	status: "expired" | "revoked";
	labels: PreviewLinkPageLabels;
	siteTitle?: string;
	/** Set for a signed-in editor, who can open the entry in the admin. */
	adminUrl?: string;
}): Response {
	const { labels } = input;
	const heading = input.status === "revoked" ? labels.revoked : labels.expired;
	const siteTitle = input.siteTitle?.trim();
	const adminLink = input.adminUrl
		? `<a class="action" href="${escapeHtml(input.adminUrl)}">${escapeHtml(labels.openInAdmin)}</a>`
		: "";

	const html = `<!doctype html>
<html lang="${escapeHtml(labels.locale)}" dir="${labels.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(siteTitle ? `${heading} · ${siteTitle}` : heading)}</title>
<style>
:root {
	color-scheme: light dark;
	--bg: light-dark(#f9f9f9, #0a0a0a);
	--panel: light-dark(#fcfcfc, #0f0f0f);
	--surface: light-dark(#fff, #171717);
	--side: light-dark(#f0f0f0, #222);
	--line: light-dark(#e8e8e8, #262626);
	--stroke: light-dark(#cdcdcd, #3d3d3d);
	--dot: light-dark(#d4d4d4, #333);
	--text: light-dark(#262626, #f5f5f5);
	--muted: light-dark(#2626268f, #ffffff8f);
	--faint: light-dark(#26262666, #ffffff52);
	--heat: #ff5e1f;
	--mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
body {
	margin: 0;
	min-height: 100vh;
	display: grid;
	place-items: center;
	padding: 24px;
	font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	background: var(--bg);
	color: var(--text);
	-webkit-font-smoothing: antialiased;
}
main {
	position: relative;
	width: 100%;
	max-width: 520px;
	border: 1px solid var(--line);
	background: var(--panel);
}
.corner {
	position: absolute;
	width: 9px;
	height: 9px;
	color: var(--stroke);
}
.corner::before, .corner::after { content: ""; position: absolute; background: currentColor; }
.corner::before { inset-inline-start: 4px; inset-block: 0; width: 1px; }
.corner::after { inset-block-start: 4px; inset-inline: 0; height: 1px; }
.corner.ss { inset-block-start: -5px; inset-inline-start: -5px; }
.corner.se { inset-block-start: -5px; inset-inline-end: -5px; }
.corner.es { inset-block-end: -5px; inset-inline-start: -5px; }
.corner.ee { inset-block-end: -5px; inset-inline-end: -5px; }
.stage {
	position: relative;
	padding: 20px 24px 8px;
	border-block-end: 1px solid var(--line);
}
.stage::before, .stage::after {
	content: "";
	position: absolute;
	inset-block: 0;
	border-inline-start: 1px dashed var(--line);
}
.stage::before { inset-inline-start: 12%; }
.stage::after { inset-inline-end: 12%; }
.pl-art { direction: ltr; position: relative; z-index: 1; display: block; width: 100%; max-width: 420px; height: auto; margin-inline: auto; }
.pl-art * { vector-effect: non-scaling-stroke; stroke-width: 1; stroke-linecap: round; stroke-linejoin: round; }
.pl-dot { fill: var(--dot); }
.pl-guide { fill: none; stroke: var(--stroke); stroke-dasharray: 2 4; }
.pl-side { fill: var(--side); stroke: none; }
.pl-back { fill: var(--side); stroke: var(--stroke); }
.pl-edge { fill: none; stroke: var(--stroke); }
.pl-dashed { stroke-dasharray: 2 3; }
.pl-top { fill: var(--surface); stroke: var(--stroke); }
.pl-heat { fill: var(--heat); }
.pl-heat-left { fill: color-mix(in srgb, var(--heat) 78%, #000); }
.pl-heat-right { fill: color-mix(in srgb, var(--heat) 64%, #000); }
.pl-cut { fill: none; stroke: var(--heat); stroke-width: 1.5; }
.pl-face { fill: var(--panel); stroke: var(--stroke); }
.pl-hand { fill: none; stroke: var(--text); }
.pl-url { font: 10px var(--mono); fill: var(--muted); }
.copy { padding: 28px 32px 32px; }
.site {
	margin: 0 0 14px;
	font: 500 12px/1.4 var(--mono);
	letter-spacing: .06em;
	text-transform: uppercase;
	color: var(--muted);
}
h1 {
	margin: 0 0 8px;
	font-size: 26px;
	line-height: 1.2;
	font-weight: 600;
	letter-spacing: -.025em;
	text-wrap: balance;
}
p { margin: 0; color: var(--muted); text-wrap: pretty; }
.action {
	display: inline-block;
	margin-block-start: 24px;
	padding: 8px 14px;
	border-radius: 8px;
	background: var(--heat);
	color: #fffbf5;
	font-size: 14px;
	font-weight: 500;
	text-decoration: none;
	box-shadow: inset 0 0 0 1px #0000000f, 0 1px 2px #0000000a;
}
.action:hover { background: color-mix(in srgb, var(--heat) 90%, #000); }
.action:focus-visible { outline: 2px solid var(--heat); outline-offset: 2px; }
footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	padding: 12px 20px;
	border-block-start: 1px solid var(--line);
	font: 500 12px/1 var(--mono);
	color: var(--faint);
}
.brand { display: inline-flex; align-items: center; gap: 8px; }
.pl-ticks { stroke: currentColor; stroke-width: 1; opacity: .7; }
@media (max-width: 480px) {
	body { padding: 16px; }
	.copy { padding: 24px 20px 28px; }
	h1 { font-size: 22px; }
}
</style>
</head>
<body>
<main>
<span class="corner ss" aria-hidden="true"></span><span class="corner se" aria-hidden="true"></span><span class="corner es" aria-hidden="true"></span><span class="corner ee" aria-hidden="true"></span>
<div class="stage">${illustration(input.status)}</div>
<div class="copy">
${siteTitle ? `<p class="site">${escapeHtml(siteTitle)}</p>` : ""}
<h1>${escapeHtml(heading)}</h1>
<p>${escapeHtml(labels.askForNewLink)}</p>
${adminLink}
</div>
<footer><span class="brand">${EMDASH_MARK}EmDash</span>${TICKS}</footer>
</main>
</body>
</html>
`;

	return new Response(html, {
		status: 410,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "private, no-store",
			"X-Robots-Tag": "noindex",
		},
	});
}

/** Whether a browser is prefetching the page rather than a person opening it. */
export function isPrefetchRequest(request: Request): boolean {
	const purpose = request.headers.get("sec-purpose") ?? request.headers.get("purpose") ?? "";
	return purpose.includes("prefetch") || purpose.includes("prerender");
}

/** Whether the request is a browser loading a page, rather than a fetch or an asset. */
export function isDocumentRequest(request: Request): boolean {
	if (request.method !== "GET" && request.method !== "HEAD") return false;
	const dest = request.headers.get("sec-fetch-dest");
	if (dest) return dest === "document";
	return request.headers.get("accept")?.includes("text/html") ?? false;
}
