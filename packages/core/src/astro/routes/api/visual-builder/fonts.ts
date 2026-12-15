/**
 * Visual builder font list
 *
 * GET /_emdash/api/visual-builder/fonts - The fonts the canvas offers
 * PUT /_emdash/api/visual-builder/fonts - Replace the list (Admin)
 *
 * A font is an identifier, not a CSS font name. See `visual-builder/fonts.ts`.
 */

import type { APIRoute } from "astro";
import virtualConfig from "virtual:emdash/config";
import { z } from "zod";

import { requirePerm } from "#api/authorize.js";
import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";

import { fontListProblem, readFontList, writeFontList } from "../../../../visual-builder/fonts.js";

export const prerender = false;

const fontsBody = z.object({ fonts: z.array(z.string().max(100)).max(200) });

export const GET: APIRoute = async ({ locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "content:read");
	if (denied) return denied;

	try {
		return apiSuccess(await readFontList(emdash.db, virtualConfig.loadedFonts ?? []));
	} catch (error) {
		return handleError(error, "Failed to read the font list", "FONT_LIST_READ_ERROR");
	}
};

export const PUT: APIRoute = async ({ request, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;

	try {
		const body = await parseBody(request, fontsBody);
		if (isParseError(body)) return body;

		const problem = fontListProblem(body.fonts);
		if (problem) return apiError("VALIDATION_ERROR", problem, 400);

		await writeFontList(emdash.db, body.fonts);
		return apiSuccess(await readFontList(emdash.db, virtualConfig.loadedFonts ?? []));
	} catch (error) {
		return handleError(error, "Failed to save the font list", "FONT_LIST_SAVE_ERROR");
	}
};
