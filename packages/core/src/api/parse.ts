/**
 * Request body and query parameter parsing with Zod validation.
 *
 * All API routes should use these utilities, or the bounded reader in
 * `request-body.ts`, instead of reading `request` directly, and raw
 * `url.searchParams.get()` with manual coercion.
 */

import { z } from "zod";

import { apiError } from "./error.js";
import {
	BodyTooLargeError,
	bodyTooLargeResponse,
	DEFAULT_REQUEST_BODY_BYTES,
	readRequestJson,
	readRequestText,
} from "./request-body.js";

/**
 * Result of parsing: either the validated data or an error Response.
 * Routes should check `if (result instanceof Response) return result;`
 */
export type ParseResult<T> = T | Response;

export interface ParseBodyOptions {
	/** Budget for the body in bytes. Defaults to `DEFAULT_REQUEST_BODY_BYTES`. */
	maxBytes?: number;
	/** Custom 400 `VALIDATION_ERROR` message when the request body is empty or whitespace. */
	emptyBodyMessage?: string;
}

/**
 * Parse and validate a JSON request body against a Zod schema.
 *
 * Returns the validated data on success, a 413 Response when the body is over
 * budget, or a 400 Response on failure.
 * Replaces all `(await request.json()) as T` casts.
 */
export async function parseBody<T extends z.ZodType>(
	request: Request,
	schema: T,
	options: ParseBodyOptions = {},
): Promise<ParseResult<z.infer<T>>> {
	const maxBytes = options.maxBytes ?? DEFAULT_REQUEST_BODY_BYTES;
	let raw: unknown;
	if (options.emptyBodyMessage !== undefined) {
		let text: string;
		try {
			text = await readRequestText(request, maxBytes);
		} catch (error) {
			if (error instanceof BodyTooLargeError) return bodyTooLargeResponse();
			return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
		}
		if (!text.trim()) {
			return apiError("VALIDATION_ERROR", options.emptyBodyMessage, 400);
		}
		try {
			raw = JSON.parse(text);
		} catch {
			return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
		}
	} else {
		try {
			raw = await readRequestJson(request, maxBytes);
		} catch (error) {
			if (error instanceof BodyTooLargeError) return bodyTooLargeResponse();
			return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
		}
	}

	return validate(schema, raw);
}

/**
 * Parse and validate an optional JSON request body.
 *
 * Returns `defaultValue` if the body is empty, or the validated data if present.
 * For endpoints where the body is optional (e.g., preview-url, confirm).
 */
export async function parseOptionalBody<T extends z.ZodType>(
	request: Request,
	schema: T,
	defaultValue: z.infer<T>,
	options: ParseBodyOptions = {},
): Promise<ParseResult<z.infer<T>>> {
	let text: string;
	try {
		text = await readRequestText(request, options.maxBytes ?? DEFAULT_REQUEST_BODY_BYTES);
	} catch (error) {
		if (error instanceof BodyTooLargeError) return bodyTooLargeResponse();
		return defaultValue;
	}

	if (!text.trim()) {
		return defaultValue;
	}

	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
	}

	return validate(schema, raw);
}

/**
 * Parse and validate URL search params against a Zod schema.
 *
 * Converts searchParams to a plain object before validation.
 * Zod coercion handles string -> number/boolean conversion.
 * Replaces manual `url.searchParams.get()` + `parseInt()` patterns.
 */
export function parseQuery<T extends z.ZodType>(url: URL, schema: T): ParseResult<z.infer<T>> {
	const raw: Record<string, string> = {};
	for (const [key, value] of url.searchParams) {
		raw[key] = value;
	}
	return validate(schema, raw);
}

/**
 * Validate already-parsed data against a schema. Returns data or a 400
 * `VALIDATION_ERROR` Response.
 */
export function validate<T extends z.ZodType>(schema: T, data: unknown): ParseResult<z.infer<T>> {
	const result = schema.safeParse(data);

	if (result.success) {
		return result.data;
	}

	// Format Zod errors into a readable structure
	const issues = result.error.issues.map((issue: z.core.$ZodIssue) => ({
		path: issue.path.join("."),
		message: issue.message,
	}));

	return apiError("VALIDATION_ERROR", "Invalid request data", 400, { issues });
}

/**
 * Type guard to check if a ParseResult is an error Response.
 * Usage: `if (isParseError(result)) return result;`
 */
export function isParseError<T>(result: ParseResult<T>): result is Response {
	return result instanceof Response;
}
