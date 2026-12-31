import type { PluginContext } from "emdash/plugin";

import { requireHttp, uploadBlob, type BlobRef } from "./atproto.js";

/**
 * `site.standard.publication.icon` is a blob, capped at 1 MB and `image/*`,
 * intended to be square and at least 256×256. The plugin's admin page is
 * Block Kit, where `media_picker` is not available, so the icon is configured
 * as a URL: the site already serves its media at stable URLs, and the bytes
 * have to be re-uploaded to the PDS regardless.
 */

const MAX_ICON_BYTES = 1_000_000;
const IMAGE_MIME_TYPE = /^image\/[^\s/]+$/;

export class PublicationIconError extends Error {}

export async function uploadPublicationIcon(
	ctx: PluginContext,
	iconUrl: string,
	siteUrl: string,
	pdsHost: string,
	accessJwt: string,
): Promise<BlobRef> {
	let url: URL;
	try {
		url = new URL(iconUrl, siteUrl);
	} catch {
		throw new PublicationIconError("The icon URL is not a valid URL.");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new PublicationIconError("The icon URL must use HTTP or HTTPS.");
	}

	const res = await requireHttp(ctx).fetch(url.href);
	if (!res.ok) throw new PublicationIconError(`Icon download failed (HTTP ${res.status}).`);

	const mimeType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
	if (!IMAGE_MIME_TYPE.test(mimeType)) {
		throw new PublicationIconError(`The icon must be an image, not ${mimeType || "an unknown type"}.`);
	}

	const bytes = await res.arrayBuffer();
	if (bytes.byteLength > MAX_ICON_BYTES) {
		throw new PublicationIconError("The icon exceeds 1,000,000 bytes. Choose a smaller image.");
	}

	return uploadBlob(ctx, pdsHost, accessJwt, bytes, mimeType);
}
