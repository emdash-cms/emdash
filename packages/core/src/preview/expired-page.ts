import type { PreviewLinkPageLabels } from "@emdash-cms/admin/locales/server";

import { escapeHtml } from "../api/escape.js";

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
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
	margin: 0;
	min-height: 100vh;
	display: grid;
	place-items: center;
	padding: 24px;
	font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	background: light-dark(#f7f7f8, #111113);
	color: light-dark(#18181b, #ededef);
}
main {
	width: 100%;
	max-width: 420px;
	padding: 32px;
	border: 1px solid light-dark(#e4e4e7, #2a2a2e);
	border-radius: 12px;
	background: light-dark(#fff, #18181b);
}
.site { margin: 0 0 12px; font-size: 14px; color: light-dark(#71717a, #a1a1aa); }
h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; font-weight: 600; text-wrap: balance; }
p { margin: 0; color: light-dark(#52525b, #a1a1aa); }
.action {
	display: inline-block;
	margin-block-start: 24px;
	padding: 8px 14px;
	border-radius: 8px;
	background: light-dark(#18181b, #ededef);
	color: light-dark(#fff, #18181b);
	font-size: 14px;
	font-weight: 500;
	text-decoration: none;
}
.action:focus-visible { outline: 2px solid light-dark(#2563eb, #60a5fa); outline-offset: 2px; }
</style>
</head>
<body>
<main>
${siteTitle ? `<p class="site">${escapeHtml(siteTitle)}</p>` : ""}
<h1>${escapeHtml(heading)}</h1>
<p>${escapeHtml(labels.askForNewLink)}</p>
${adminLink}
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
