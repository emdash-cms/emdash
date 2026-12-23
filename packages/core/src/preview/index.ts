/**
 * EmDash Preview System
 *
 * Enables secure preview of unpublished content via signed tokens.
 *
 * EmDash's middleware checks the `_preview` parameter, both preview links made
 * in the admin and tokens from `getPreviewUrl()`, and `getEmDashEntry()` then
 * returns the draft with `isPreview: true`. Templates need no preview code.
 *
 * `verifyPreviewToken()` checks only tokens from `getPreviewUrl()` and
 * `generatePreviewToken()`; it reports admin-made links (`pl_…`) as malformed.
 */

export {
	generatePreviewToken,
	verifyPreviewToken,
	parseContentId,
	type PreviewTokenPayload,
	type GeneratePreviewTokenOptions,
	type VerifyPreviewTokenResult,
	type VerifyPreviewTokenOptions,
} from "./tokens.js";

export { getPreviewUrl, buildPreviewUrl, type GetPreviewUrlOptions } from "./urls.js";

export { isPreviewRequest, getPreviewToken } from "./helpers.js";
