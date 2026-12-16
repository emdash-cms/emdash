import type { PreviewLinkPageLabels } from "@emdash-cms/admin/locales/server";

import { escapeHtml } from "../api/escape.js";

/*
 * Isometric projection. World x runs down-right, y down-left and z up, around
 * the screen origin ORIGIN. Each helper returns the SVG transform that maps flat
 * 2D drawing coordinates onto one world plane, so shapes are drawn as ordinary
 * rects and paths and the matrix tilts them.
 */
const ORIGIN_X = 200;
const ORIGIN_Y = 190;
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
 * The EmDash mark, from the brand logo artwork (a 118-unit square). LOGO_ON_TILE
 * scales it onto the 104-unit tile so the logo's own paths and gradients are
 * printed on the tile's top face.
 */
const LOGO_RING =
	"M0.41 96.51V21.21C0.41 9.49 9.91 -0.01 21.63 -0.01V9.41L21.33 9.41C14.95 9.57 9.83 14.79 9.83 21.21V96.51C9.83 102.93 14.95 108.15 21.33 108.31L21.63 108.32H96.94L97.24 108.31C103.52 108.15 108.58 103.09 108.74 96.82L108.74 96.51V21.21C108.74 14.69 103.45 9.41 96.94 9.41V-0.01C108.66 -0.01 118.16 9.49 118.16 21.21V96.51C118.16 108.23 108.66 117.74 96.94 117.74H21.63C9.91 117.74 0.41 108.23 0.41 96.51ZM96.94 -0.01V9.41H21.63V-0.01H96.94Z";
const LOGO_DASH = "M28.67 53.37H90.47V63.67H28.67V53.37Z";
const LOGO_ON_TILE = "translate(-52.36 -51.99) scale(.8832)";

const RING_STOPS = [
	["0", "#0F006B"],
	[".083", "#281A81"],
	[".167", "#5D0C83"],
	[".25", "#911475"],
	[".333", "#CE2F55"],
	[".417", "#FF6633"],
	[".5", "#F6821F"],
	[".583", "#FBAD41"],
	[".667", "#FFCD89"],
	[".75", "#FFE9CB"],
	[".833", "#FFF7EC"],
	[".917", "#FFF8EE"],
	["1", "#fff"],
];
const DASH_STOPS = [
	["0", "#fff"],
	[".129", "#FFF8EE"],
	[".617", "#FBAD41"],
	[".848", "#F6821F"],
	["1", "#FF6633"],
];
const stops = (list: string[][]) =>
	list.map(([offset, color]) => `<stop offset="${offset}" stop-color="${color}"/>`).join("");

const logoGradients = (prefix: string) =>
	`<linearGradient id="${prefix}-ring" x1="-67.1" y1="194.67" x2="145.51" y2="-65.56" gradientUnits="userSpaceOnUse">${stops(RING_STOPS)}</linearGradient>` +
	`<linearGradient id="${prefix}-dash" x1="144.06" y1="43.16" x2="44.56" y2="85.04" gradientUnits="userSpaceOnUse">${stops(DASH_STOPS)}</linearGradient>`;

/*
 * The tile is 104 units square with 18.74-unit corners and 12 units thick. Only
 * the front half of its base outline is stroked, from the left silhouette point
 * round the front corner to the right one; the back half is hidden.
 */
const TILE_THICKNESS = 12;
const DASH_HEIGHT = 3;
const TILE_FRONT_EDGE =
	"M-46.51 46.51A18.74 18.74 0 0 0 -33.26 52H33.26A18.74 18.74 0 0 0 52 33.26V-33.26A18.74 18.74 0 0 0 46.51 -46.51";
const TILE_SILHOUETTE_X = 80.55;

const CONNECTOR_X = num(ORIGIN_X + COS30 * 30);

const ILLUSTRATION_DEFS = `<defs>
<pattern id="pl-dots" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="${floor(0)}"><circle cx="6" cy="6" r=".8" class="pl-dot"/></pattern>
<radialGradient id="pl-fade"><stop offset=".3" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<mask id="pl-mask"><ellipse cx="${ORIGIN_X + 6}" cy="${ORIGIN_Y - 6}" rx="178" ry="92" fill="url(#pl-fade)"/></mask>
<linearGradient id="pl-side" x1="-46.51" y1="46.51" x2="46.51" y2="-46.51" gradientUnits="userSpaceOnUse"><stop offset=".42" class="pl-side-l"/><stop offset=".58" class="pl-side-r"/></linearGradient>
<linearGradient id="pl-dash-side" x1="-27" y1="0" x2="27.5" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#C8461A"/><stop offset=".45" stop-color="#D2691B"/><stop offset=".8" stop-color="#D99A4F"/><stop offset="1" stop-color="#D9C3AE"/></linearGradient>
<filter id="pl-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
${logoGradients("pl-art")}
</defs>`;

const ILLUSTRATION_SCENE = `
<g mask="url(#pl-mask)">
<rect x="20" y="0" width="390" height="270" fill="url(#pl-dots)"/>
<path transform="${floor(0)}" d="M-52 -104V104M52 -104V104M-104 -52H104M-104 52H104" class="pl-guide"/>
</g>
<rect transform="${floor(0)}" x="-47" y="-47" width="104" height="104" rx="18.74" filter="url(#pl-blur)" class="pl-shadow"/>
<g transform="${floor(0)}">
<rect x="-52" y="-52" width="104" height="104" rx="18.74" fill="url(#pl-side)"/>
<path d="${TILE_FRONT_EDGE}" class="pl-edge"/>
</g>
<path d="M${num(ORIGIN_X - TILE_SILHOUETTE_X)} ${ORIGIN_Y - TILE_THICKNESS}v${TILE_THICKNESS}M${num(ORIGIN_X + TILE_SILHOUETTE_X)} ${ORIGIN_Y - TILE_THICKNESS}v${TILE_THICKNESS}" class="pl-edge"/>
<g transform="${floor(TILE_THICKNESS)}">
<g transform="${LOGO_ON_TILE}">
<rect x=".41" y="-.01" width="117.75" height="117.75" rx="21.22" class="pl-top"/>
<path d="${LOGO_RING}" fill="url(#pl-art-ring)"/>
</g>
<rect x="-3.5" y="-33.5" width="7" height="7" class="pl-node"/>
</g>
<rect transform="${wallAlongX(4.25)}" x="-27.04" y="${-(TILE_THICKNESS + DASH_HEIGHT)}" width="54.59" height="${DASH_HEIGHT}" fill="url(#pl-dash-side)"/>
<rect transform="${wallAlongY(27.55)}" x="-4.85" y="${-(TILE_THICKNESS + DASH_HEIGHT)}" width="9.1" height="${DASH_HEIGHT}" fill="#D2BCA7"/>
<path transform="${floor(TILE_THICKNESS + DASH_HEIGHT)} ${LOGO_ON_TILE}" d="${LOGO_DASH}" fill="url(#pl-art-dash)"/>
<path d="M${CONNECTOR_X} 91V110" class="pl-link"/>
<path d="M${CONNECTOR_X} 126V160" class="pl-link pl-dashed"/>
<path d="M${num(ORIGIN_X + COS30 * 30 - 7)} 123l14 -10" class="pl-cut"/>
<circle cx="${CONNECTOR_X}" cy="91" r="2.2" class="pl-node"/>
<g class="pl-card">
<rect transform="${wallAlongX(-33.5)}" x="-76" y="-116" width="164" height="32" rx="8" class="pl-back"/>
<g transform="${wallAlongX(-30)}">
<rect x="-76" y="-116" width="164" height="32" rx="8" class="pl-top"/>
<text x="-42" y="-100" dominant-baseline="central" class="pl-url"><tspan class="pl-url-key">?_preview=</tspan>pl_01JF8Q…</text>
<circle cx="-58" cy="-100" r="9.5" class="pl-badge"/>`;

const ILLUSTRATION_GLYPH = {
	expired: `<path d="M-58 -100v-5" class="pl-hand"/><path d="M-58 -100l4 2.5" class="pl-cut"/><circle cx="-58" cy="-100" r="1.1" class="pl-dot-heat"/>`,
	revoked: `<circle cx="-58" cy="-100" r="5" class="pl-cut"/><path d="M-61.54 -103.54l7.08 7.08" class="pl-cut"/>`,
} as const;

function illustration(status: "expired" | "revoked"): string {
	return `<svg class="pl-art" viewBox="32 10 360 240" aria-hidden="true" focusable="false">${ILLUSTRATION_DEFS}${ILLUSTRATION_SCENE}${ILLUSTRATION_GLYPH[status]}</g></g></svg>`;
}

const LOGO_WORDMARK =
	"M154.76 90V27.48H194.45V35.84H164.47V54.08H192.84V62.23H164.47V81.64H194.45V90H154.76ZM204.17 90V44.42H213.53V51.48H213.75C215.7 46.72 220.33 43.56 226.31 43.56C232.59 43.56 237.19 46.81 239 52.52H239.22C241.56 46.98 246.93 43.56 253.43 43.56C262.44 43.56 268.33 49.54 268.33 58.68V90H258.93V60.93C258.93 54.99 255.77 51.57 250.23 51.57C244.68 51.57 240.82 55.73 240.82 61.49V90H231.64V60.24C231.64 54.95 228.3 51.57 223.02 51.57C217.47 51.57 213.53 55.95 213.53 61.84V90H204.17ZM279.4 90V27.48H301.46C320 27.48 331.05 38.88 331.05 58.55V58.63C331.05 78.39 320.08 90 301.46 90H279.4ZM289.11 81.6H300.55C313.8 81.6 321.12 73.49 321.12 58.72V58.63C321.12 43.95 313.72 35.84 300.55 35.84H289.11V81.6ZM353.38 90.82C344.28 90.82 338.17 85.23 338.17 77.05V76.96C338.17 69.03 344.32 64.18 355.11 63.53L367.5 62.79V59.37C367.5 54.34 364.25 51.31 358.45 51.31C353.03 51.31 349.7 53.87 348.92 57.51L348.83 57.9H339.99L340.04 57.42C340.69 49.58 347.49 43.56 358.71 43.56C369.84 43.56 376.9 49.45 376.9 58.59V90H367.5V82.81H367.33C364.69 87.7 359.4 90.82 353.38 90.82ZM347.62 76.83C347.62 80.82 350.91 83.33 355.94 83.33C362.52 83.33 367.5 78.87 367.5 72.93V69.38L356.37 70.07C350.74 70.42 347.62 72.89 347.62 76.74V76.83ZM403.96 90.91C392.56 90.91 385.89 85.28 384.94 76.96L384.9 76.57H394.17L394.25 77C395.12 81.21 398.24 83.67 404 83.67C409.63 83.67 413.01 81.34 413.01 77.65V77.61C413.01 74.66 411.37 72.97 406.47 71.8L399.02 70.11C390.36 68.12 386.07 63.96 386.07 57.33V57.29C386.07 49.15 393.17 43.56 403.65 43.56C414.44 43.56 420.94 49.58 421.42 57.33L421.46 57.85H412.67L412.62 57.55C412.06 53.56 408.94 50.79 403.65 50.79C398.63 50.79 395.47 53.17 395.47 56.81V56.86C395.47 59.67 397.33 61.58 402.23 62.75L409.63 64.44C418.95 66.61 422.5 70.29 422.5 76.83V76.87C422.5 85.19 414.7 90.91 403.96 90.91ZM431.01 90V27.48H440.37V51.92H440.59C443.01 46.63 447.91 43.56 454.71 43.56C464.46 43.56 470.87 50.84 470.87 61.84V90H461.51V63.62C461.51 56.08 457.7 51.57 451.12 51.57C444.66 51.57 440.37 56.51 440.37 63.62V90H431.01Z";

const EMDASH_LOGO = `<svg class="pl-logo" viewBox="0 0 471 118" width="72" height="18" role="img" aria-label="EmDash"><defs>${logoGradients("pl-logo")}</defs><path d="${LOGO_RING}" fill="url(#pl-logo-ring)"/><path d="${LOGO_DASH}" fill="url(#pl-logo-dash)"/><path class="pl-wordmark" d="${LOGO_WORDMARK}"/></svg>`;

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
	--side-l: light-dark(#f4f4f4, #1f1f1f);
	--side-r: light-dark(#e6e6e6, #151515);
	--shadow: light-dark(#00000024, #000000b3);
	--guide: light-dark(#dcdcdc, #2e2e2e);
	--logo-text: light-dark(#0b0152, #fff);
	--line: light-dark(#e8e8e8, #262626);
	--stroke: light-dark(#cdcdcd, #3d3d3d);
	--dot: light-dark(#d6d6d6, #303030);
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
	font: 16px/1.5 Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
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
.pl-art { direction: ltr; position: relative; z-index: 1; display: block; width: 100%; max-width: 400px; height: auto; margin-inline: auto; }
.pl-art * { vector-effect: non-scaling-stroke; stroke-width: 1; stroke-linecap: round; stroke-linejoin: round; }
.pl-dot { fill: var(--dot); }
.pl-guide { fill: none; stroke: var(--guide); stroke-dasharray: 2 4; }
.pl-side-l { stop-color: var(--side-l); }
.pl-side-r { stop-color: var(--side-r); }
.pl-shadow { fill: var(--shadow); }
.pl-back { fill: var(--side-r); stroke: var(--stroke); }
.pl-edge { fill: none; stroke: var(--stroke); }
.pl-top { fill: var(--surface); stroke: var(--stroke); }
.pl-node { fill: var(--surface); stroke: var(--stroke); }
.pl-link { fill: none; stroke: var(--stroke); }
.pl-dashed { stroke-dasharray: 2 3; }
.pl-cut { fill: none; stroke: var(--heat); stroke-width: 1.5; }
.pl-dot-heat { fill: var(--heat); }
.pl-hand { fill: none; stroke: var(--text); }
.pl-badge { fill: color-mix(in srgb, var(--heat) 8%, var(--surface)); stroke: color-mix(in srgb, var(--heat) 45%, var(--surface)); }
.pl-card { filter: drop-shadow(0 8px 10px #0000000d); }
.pl-url { font: 500 10px var(--mono); fill: color-mix(in srgb, var(--text) 78%, transparent); }
.pl-url-key { font-weight: 400; fill: var(--faint); }
.pl-wordmark { fill: var(--logo-text); }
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
.site, h1, p { overflow-wrap: anywhere; }
.action {
	display: inline-block;
	margin-block-start: 24px;
	padding: 8px 14px;
	border-radius: 8px;
	background: var(--heat);
	color: #fffbf5;
	font-size: 14px;
	line-height: 1.4;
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
	padding: 12px 32px;
	border-block-start: 1px solid var(--line);
	font: 500 12px/1 var(--mono);
	color: var(--faint);
}
.pl-logo { display: block; }
.pl-ticks { stroke: currentColor; stroke-width: 1; opacity: .7; }
@media (max-width: 480px) {
	body { padding: 16px; }
	.copy { padding: 24px 20px 28px; }
	footer { padding-inline: 20px; }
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
<footer>${EMDASH_LOGO}${TICKS}</footer>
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
