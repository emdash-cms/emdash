import { describe, expect, it, vi } from "vitest";

import { submitHandler } from "../src/handlers/submit.js";
import { submitSchema } from "../src/schemas.js";
import type { FormDefinition } from "../src/types.js";

function context(options: { secret?: string | null; http?: boolean; token?: string } = {}) {
	const definition: FormDefinition = {
		name: "Contact",
		slug: "contact",
		status: "active",
		pages: [{ fields: [] }],
		submissionCount: 0,
		lastSubmissionAt: null,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		settings: {
			spamProtection: "turnstile",
			notifyEmails: [],
			digestEnabled: false,
			digestHour: 9,
			retentionDays: 0,
			submitLabel: "Send",
			confirmationMessage: "Thanks",
		},
	};
	const httpFetch = vi.fn(async () => Response.json({ success: true }));
	const ctx = {
		input: submitSchema.parse({
			formId: "contact",
			data: { "cf-turnstile-response": options.token ?? "visitor-token" },
		}),
		storage: {
			forms: { get: async () => definition, updateIf: vi.fn() },
			submissions: { put: vi.fn(), count: async () => 1 },
		},
		kv: { get: async () => (options.secret === undefined ? "saved-secret" : options.secret) },
		http: options.http === false ? undefined : { fetch: httpFetch },
		log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		requestMeta: { ip: "203.0.113.1", userAgent: "test", referer: null },
	};
	return { ctx, httpFetch };
}

describe("Turnstile submission diagnostics", () => {
	it.each(["missing-input-secret", "invalid-input-secret", "bad-request"])(
		"logs %s at error level and still refuses the submission",
		async (code) => {
			const { ctx, httpFetch } = context();
			httpFetch.mockResolvedValue(Response.json({ success: false, "error-codes": [code] }));

			await expect(submitHandler(ctx as never)).rejects.toThrow(
				"Spam verification failed. Please try again.",
			);

			expect(ctx.log.error).toHaveBeenCalledWith("Turnstile verification request failed", {
				errorCodes: [code],
			});
			expect(ctx.log.warn).not.toHaveBeenCalled();
			expect(ctx.storage.submissions.put).not.toHaveBeenCalled();
			expect(JSON.stringify(ctx.log.error.mock.calls)).not.toMatch(/saved-secret|visitor-token/);
		},
	);

	it.each([
		{ errorCodes: ["invalid-input-response"] },
		{ errorCodes: ["timeout-or-duplicate"] },
		{ errorCodes: [] },
	])("keeps token rejection at warn level ($errorCodes)", async ({ errorCodes }) => {
		const { ctx, httpFetch } = context();
		httpFetch.mockResolvedValue(Response.json({ success: false, "error-codes": errorCodes }));

		await expect(submitHandler(ctx as never)).rejects.toThrow(
			"Spam verification failed. Please try again.",
		);

		expect(ctx.log.warn).toHaveBeenCalledWith("Turnstile verification failed", { errorCodes });
		expect(ctx.log.error).not.toHaveBeenCalled();
		expect(ctx.storage.submissions.put).not.toHaveBeenCalled();
	});

	it.each([{ secret: null }, { http: false }])(
		"logs missing server configuration (%j)",
		async (options) => {
			const { ctx, httpFetch } = context(options);

			await expect(submitHandler(ctx as never)).rejects.toThrow("Turnstile is not configured");

			expect(ctx.log.error).toHaveBeenCalledWith("Turnstile is not configured");
			expect(httpFetch).not.toHaveBeenCalled();
			expect(ctx.storage.submissions.put).not.toHaveBeenCalled();
		},
	);

	it("does not log a configuration error for a missing visitor token", async () => {
		const { ctx, httpFetch } = context({ token: "" });

		await expect(submitHandler(ctx as never)).rejects.toThrow("Spam verification required");

		expect(ctx.log.error).not.toHaveBeenCalled();
		expect(httpFetch).not.toHaveBeenCalled();
		expect(ctx.storage.submissions.put).not.toHaveBeenCalled();
	});

	it("accepts a verified submission without warning or error logs", async () => {
		const { ctx } = context();

		await expect(submitHandler(ctx as never)).resolves.toMatchObject({ success: true });

		expect(ctx.storage.submissions.put).toHaveBeenCalledOnce();
		expect(ctx.log.error).not.toHaveBeenCalled();
		expect(ctx.log.warn).not.toHaveBeenCalled();
	});
});
