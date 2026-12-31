/**
 * Public form submission handler.
 *
 * This is the main entry point for form submissions from anonymous visitors.
 * Handles spam protection, validation, file uploads, notifications, and webhooks.
 */

import { z } from "astro/zod";
import type { RouteContext, StorageCollection } from "emdash";
import { after, PluginRouteError } from "emdash";
import mime from "mime";
import { ulid } from "ulidx";

import { formatSubmissionText, formatWebhookPayload } from "../format.js";
import type { SubmitInput } from "../schemas.js";
import { verifyTurnstile } from "../turnstile.js";
import type { FormDefinition, Submission, SubmissionFile } from "../types.js";
import { getFormFields } from "../types.js";
import { evaluateCondition, validateSubmission } from "../validation.js";

/**
 * Whether a file satisfies a field's `accept` list. The declared content type is
 * what the file is stored and served as, so every entry is checked against it:
 * an extension entry also requires the filename to carry that extension.
 */
function fileMatchesAccept(accept: string, filename: string, contentType: string): boolean {
	const type = contentType.split(";")[0]!.trim().toLowerCase();
	const dot = filename.lastIndexOf(".");
	const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
	return accept
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.some((entry) => {
			if (entry.startsWith(".")) {
				const entryExt = entry.slice(1);
				return entryExt === ext && (mime.getAllExtensions(type)?.has(entryExt) ?? false);
			}
			if (entry.endsWith("/*")) {
				return type.startsWith(entry.slice(0, -1));
			}
			return entry === type;
		});
}

/** Typed access to plugin storage collections */
function forms(ctx: RouteContext): StorageCollection<FormDefinition> {
	return ctx.storage.forms as StorageCollection<FormDefinition>;
}

function submissions(ctx: RouteContext): StorageCollection<Submission> {
	return ctx.storage.submissions as StorageCollection<Submission>;
}

/**
 * Whether two URLs name the same target, ignoring a difference that is not one.
 *
 * A configured `https://example.test/hook` answered by `https://example.test/hook/` is the same endpoint, and
 * warning about it would train editors to ignore the warning. Anything unparseable falls back to string equality.
 */
const withoutTrailingSlash = (u: URL) =>
	u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;

function sameTarget(a: string, b: string): boolean {
	try {
		const [x, y] = [new URL(a), new URL(b)];
		return (
			x.origin === y.origin &&
			withoutTrailingSlash(x) === withoutTrailingSlash(y) &&
			x.search === y.search
		);
	} catch {
		return a === b;
	}
}

export async function submitHandler(ctx: RouteContext<SubmitInput>) {
	const input = ctx.input;

	// 1. Load form definition (by ID first, then by slug)
	let formId = input.formId;
	let form = await forms(ctx).get(formId);
	if (!form) {
		const bySlug = await forms(ctx).query({
			where: { slug: input.formId },
			limit: 1,
		});
		if (bySlug.items.length > 0) {
			formId = bySlug.items[0]!.id;
			form = bySlug.items[0]!.data;
		}
	}
	if (!form) {
		throw PluginRouteError.notFound("Form not found");
	}

	if (form.status === "paused") {
		throw new PluginRouteError(
			"FORM_PAUSED",
			"This form is not currently accepting submissions",
			410,
		);
	}

	const settings = form.settings;

	// 2. Spam protection
	if (settings.spamProtection === "turnstile") {
		const token = input.data["cf-turnstile-response"];
		if (typeof token !== "string" || !token) {
			throw PluginRouteError.forbidden("Spam verification required");
		}

		// Fall back to the TURNSTILE_SECRET environment variable when no per-form
		// secret is saved in settings. This lets a platform operator supply one
		// Turnstile secret via the deployment environment (e.g. a Worker secret)
		// instead of pasting it into every form's admin settings — useful for
		// multi-tenant hosts where the secret must not live in tenant-readable storage.
		const secretKey =
			(await ctx.kv.get<string>("settings:turnstileSecretKey")) ||
			(typeof process !== "undefined" ? process.env?.TURNSTILE_SECRET : undefined);
		if (!secretKey || !ctx.http) {
			ctx.log.error("Turnstile is not configured");
			throw PluginRouteError.internal("Turnstile is not configured");
		}

		const result = await verifyTurnstile(
			token,
			secretKey,
			ctx.http.fetch.bind(ctx.http),
			ctx.requestMeta.ip,
		);

		if (!result.success) {
			if (
				result.errorCodes.some(
					(code) =>
						code === "missing-input-secret" ||
						code === "invalid-input-secret" ||
						code === "bad-request",
				)
			) {
				ctx.log.error("Turnstile verification request failed", {
					errorCodes: result.errorCodes,
				});
			} else {
				ctx.log.warn("Turnstile verification failed", {
					errorCodes: result.errorCodes,
				});
			}
			throw PluginRouteError.forbidden("Spam verification failed. Please try again.");
		}
	}

	if (settings.spamProtection === "honeypot") {
		if (input.data._hp) {
			// Honeypot triggered — return success silently
			return {
				success: true,
				message: settings.confirmationMessage,
			};
		}
	}

	// 3. Validate submission data
	const allFields = getFormFields(form);
	const result = validateSubmission(allFields, input.data, new Set(Object.keys(input.files ?? {})));

	if (!result.valid) {
		return { success: false, errors: result.errors };
	}

	// 4. Upload files
	const files: SubmissionFile[] = [];
	const pending = allFields.flatMap((field) => {
		if (field.type !== "file") return [];
		if (field.condition && !evaluateCondition(field.condition, input.data)) return [];
		const fileData = input.files?.[field.name];
		return fileData ? [{ field, fileData }] : [];
	});
	if (pending.length > 0 && !(ctx.media && "upload" in ctx.media)) {
		throw PluginRouteError.internal("File uploads are not configured");
	}
	if (pending.length > 0) {
		const mediaWithWrite = ctx.media as {
			upload(
				filename: string,
				contentType: string,
				bytes: ArrayBuffer,
			): Promise<{ mediaId: string; storageKey: string; url: string }>;
			delete(id: string): Promise<boolean>;
		};

		for (const { field, fileData } of pending) {
			// Validate file type
			if (field.validation?.accept) {
				if (!fileMatchesAccept(field.validation.accept, fileData.filename, fileData.contentType)) {
					throw PluginRouteError.badRequest(`File type not allowed for ${field.label}`);
				}
			}

			// Validate file size
			if (
				field.validation?.maxFileSize &&
				fileData.bytes.byteLength > field.validation.maxFileSize
			) {
				throw PluginRouteError.badRequest(
					`File too large for ${field.label}. Maximum: ${Math.round(field.validation.maxFileSize / 1024)} KB`,
				);
			}
		}

		try {
			for (const { field, fileData } of pending) {
				const uploaded = await mediaWithWrite.upload(
					fileData.filename,
					fileData.contentType,
					fileData.bytes.buffer,
				);

				files.push({
					fieldName: field.name,
					filename: fileData.filename,
					contentType: fileData.contentType,
					size: fileData.bytes.byteLength,
					mediaId: uploaded.mediaId,
				});
			}
		} catch (error) {
			await Promise.allSettled(files.map((file) => mediaWithWrite.delete(file.mediaId)));
			throw error;
		}
	}

	// 5. Store submission
	const submissionId = ulid();
	const submission: Submission = {
		formId,
		data: result.data,
		files: files.length > 0 ? files : undefined,
		status: "new",
		starred: false,
		createdAt: new Date().toISOString(),
		meta: {
			ip: ctx.requestMeta.ip,
			userAgent: ctx.requestMeta.userAgent,
			referer: ctx.requestMeta.referer,
			country: ctx.requestMeta.geo?.country ?? null,
		},
	};

	await submissions(ctx).put(submissionId, submission);

	// Recount rather than increment, so a count left wrong by an earlier write is corrected. Write
	// only the counters: `form` was read before the uploads above, and putting it back whole would
	// undo an edit, pause or delete saved in the meantime.
	const submissionCount = await submissions(ctx).count({ formId });
	await forms(ctx).updateIf(formId, {
		where: {},
		set: { submissionCount, lastSubmissionAt: new Date().toISOString() },
	});

	// The submitter's address (already validated): the recipient of the autoresponder. A required
	// email field wins over an optional one before it, such as a business's public address, and an
	// email field left empty is skipped rather than ending the search.
	const filledEmail = (f: (typeof allFields)[number]) => {
		const value = result.data[f.name];
		return f.type === "email" && typeof value === "string" && value ? value : undefined;
	};
	const submitterEmail =
		allFields
			.filter((f) => f.required)
			.map(filledEmail)
			.find(Boolean) ?? allFields.map(filledEmail).find(Boolean);
	// The reply address of the notifications, only when it's a plain address. The field's own check
	// lets through values like `"IT-Support"<someone@example.com>` or `jane@example.com,`, which
	// would show the team a made-up name or get the notification rejected.
	const replyTo =
		submitterEmail && z.email().safeParse(submitterEmail).success ? submitterEmail : undefined;

	// 7. Immediate email notifications (not digest)
	if (settings.notifyEmails.length > 0 && !settings.digestEnabled && ctx.email) {
		const text = formatSubmissionText(form, result.data, files);
		for (const email of settings.notifyEmails) {
			await ctx.email
				.send({
					to: email,
					subject: `New submission: ${form.name}`,
					text,
					// Replying to the notification reaches the submitter, not the site's sender address.
					...(replyTo ? { replyTo } : {}),
				})
				.catch((err: unknown) => {
					ctx.log.error("Failed to send notification email", {
						error: String(err),
						to: email,
					});
				});
		}
	}

	// 8. Autoresponder
	if (settings.autoresponder && ctx.email && submitterEmail) {
		await ctx.email
			.send({
				to: submitterEmail,
				subject: settings.autoresponder.subject,
				text: settings.autoresponder.body,
			})
			.catch((err: unknown) => {
				ctx.log.error("Failed to send autoresponder", { error: String(err) });
			});
	}

	// 9. Webhook, deferred past the response rather than dropped.
	//
	// `after()` hands the promise to the host's lifetime extender (`waitUntil` under workerd), so the
	// call is still guaranteed to run once the visitor has their confirmation. A bare floating promise
	// is not: the isolate may be torn down as soon as the response is sent.
	//
	// The response is inspected too, because `fetch` only rejects on a transport error. A 4xx or 5xx
	// resolves, and so does the login page a webhook behind an auth wall redirects to, which is why a
	// misconfigured webhook could fail on every submission and log nothing.
	//
	// Redirects are detected by comparing the final URL, NOT by `response.redirected`: plugin HTTP access
	// follows redirects itself with `redirect: "manual"` so it can strip credentials on a cross-origin hop,
	// so the response it hands back always reports `redirected: false` however many hops it took.
	if (settings.webhookUrl && ctx.http) {
		const payload = formatWebhookPayload(form, submissionId, result.data, files);
		const { http, log } = ctx;
		const url = settings.webhookUrl;
		after(async () => {
			try {
				const response = await http.fetch(url, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!response.ok) {
					log.error("Webhook failed", { url, status: response.status });
				} else if (response.url && !sameTarget(response.url, url)) {
					// A 2xx from somewhere else. Usually an auth wall, and the webhook never ran.
					log.warn("Webhook was redirected", { url, finalUrl: response.url });
				}
			} catch (error: unknown) {
				log.error("Webhook failed", { url, error: String(error) });
			}
		});
	}

	// 10. Return success
	return {
		success: true,
		message: settings.confirmationMessage,
		redirect: settings.redirectUrl,
	};
}

// ─── Public Form Definition Endpoint ─────────────────────────────

export async function definitionHandler(
	ctx: RouteContext<import("../schemas.js").DefinitionInput>,
) {
	const { id } = ctx.input;

	// Look up by ID first, then by slug
	let form = await forms(ctx).get(id);

	if (!form) {
		const bySlug = await forms(ctx).query({
			where: { slug: id },
			limit: 1,
		});
		if (bySlug.items.length > 0) {
			form = bySlug.items[0]!.data;
		}
	}

	if (!form) {
		throw PluginRouteError.notFound("Form not found");
	}

	if (form.status !== "active") {
		throw new PluginRouteError("FORM_PAUSED", "This form is not currently available", 410);
	}

	// Include Turnstile site key if configured. Mirror the secret above: fall back
	// to the TURNSTILE_SITE_KEY environment variable when no per-form site key is
	// saved, so an operator can configure Turnstile once via the environment.
	const turnstileSiteKey =
		form.settings.spamProtection === "turnstile"
			? (await ctx.kv.get<string>("settings:turnstileSiteKey")) ||
				(typeof process !== "undefined" ? process.env?.TURNSTILE_SITE_KEY : undefined) ||
				null
			: null;

	// Return only the settings needed for client rendering — never expose
	// admin emails, webhook URLs, or other internal configuration.
	return {
		name: form.name,
		slug: form.slug,
		pages: form.pages,
		settings: {
			spamProtection: form.settings.spamProtection,
			submitLabel: form.settings.submitLabel,
			nextLabel: form.settings.nextLabel,
			prevLabel: form.settings.prevLabel,
		},
		status: form.status,
		_turnstileSiteKey: turnstileSiteKey,
	};
}
