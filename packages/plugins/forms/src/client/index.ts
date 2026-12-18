/**
 * Client-side form enhancement.
 *
 * Following the same progressive enhancement pattern as Astro's <ClientRouter />,
 * this uses event delegation on `document` — a single set of listeners handles
 * all forms on the page, including forms added after initial load.
 *
 * Features:
 * - AJAX submission (no page reload)
 * - Client-side validation with inline errors
 * - Multi-page navigation with history integration
 * - Conditional field visibility
 * - Session persistence (survives page refreshes)
 * - Turnstile widget injection
 * - File upload
 */

const STORAGE_PREFIX = "ec-form:";
const DEBOUNCE_MS = 500;

type SubmitResponse = {
	success?: boolean;
	message?: string;
	redirect?: string;
	errors?: Array<{ field: string; message: string }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSubmitResponse(body: unknown): SubmitResponse {
	if (isRecord(body) && isRecord(body.data)) {
		return body.data;
	}

	return isRecord(body) ? body : {};
}

let saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let listenersRegistered = false;

// ─── Initialization ──────────────────────────────────────────────

export function initForms() {
	const init = () => {
		document.querySelectorAll<HTMLFormElement>("[data-ec-form]").forEach((form) => {
			if (form.dataset.ecInitialized) return;
			form.dataset.ecInitialized = "1";
			// Set here, not in the markup, so a reader without JavaScript keeps native validation.
			form.noValidate = true;
			restoreState(form);
			initMultiPage(form);
			initConditions(form);
			initTurnstile(form);
		});
	};

	// Guard against duplicate listener registration
	if (!listenersRegistered) {
		listenersRegistered = true;

		// Event delegation — handles all forms, current and future
		document.addEventListener("submit", handleSubmit);
		document.addEventListener("click", handleClick);
		document.addEventListener("input", handleInput);
		document.addEventListener("change", handleChange);
		window.addEventListener("popstate", handlePopState);

		// Astro ClientRouter fires astro:page-load on every navigation
		document.addEventListener("astro:page-load", init);

		// Clean up pending save timers before view transitions swap the DOM
		document.addEventListener("astro:before-swap", () => {
			for (const timer of saveTimers.values()) {
				clearTimeout(timer);
			}
			saveTimers.clear();
		});
	}

	// Fallback for sites without ClientRouter
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init);
	} else {
		init();
	}
}

// ─── Submit Handler ──────────────────────────────────────────────

async function handleSubmit(e: Event) {
	const form = (e.target as HTMLElement).closest<HTMLFormElement>("[data-ec-form]");
	if (!form) return;
	e.preventDefault();

	// Errors from an earlier attempt may no longer apply; validation below shows the current ones
	clearAllFieldErrors(form);

	// Validate current (or last) page
	if (!validateVisibleFields(form)) {
		focusFirstInvalid(form);
		return;
	}

	const submitBtn = form.querySelector<HTMLButtonElement>(".ec-form-submit");
	if (submitBtn) {
		submitBtn.disabled = true;
		submitBtn.textContent = "Submitting...";
	}

	clearStatus(form);

	try {
		const res = await fetch(form.action, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: await serializeSubmission(new FormData(form)),
		});

		const result = parseSubmitResponse(await res.json());

		if (result.success) {
			clearSavedState(form);
			if (result.redirect) {
				// prevent xss
				if (isSafeRedirectUrl(result.redirect)) {
					window.location.href = result.redirect;
				} else {
					showStatus(form, result.message || "Submitted successfully.", "success");
					resetForm(form);
				}
			} else {
				showStatus(form, result.message || "Submitted successfully.", "success");
				resetForm(form);
			}
		} else if (result.errors) {
			showErrors(form, result.errors);
			focusFirstInvalid(form);
		} else {
			showStatus(form, "Something went wrong. Please try again.", "error");
		}
	} catch {
		showStatus(form, "Network error. Please try again.", "error");
	} finally {
		if (submitBtn) {
			submitBtn.disabled = false;
			submitBtn.textContent = form.dataset.submitLabel || "Submit";
		}
	}
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	// Chunked so String.fromCharCode never receives more arguments than the engine allows
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

/**
 * Build the JSON body the submit route accepts. Chosen files travel as
 * base64 under `files`, keyed by field name.
 *
 * @internal
 */
export async function serializeSubmission(formData: FormData): Promise<string> {
	let formId = "";
	const data: Record<string, unknown> = {};
	const files: Record<string, { filename: string; contentType: string; bytes: string }> = {};
	// Track keys we've seen to detect multi-value fields (checkbox-group)
	const seen = new Set<string>();
	for (const [key, val] of formData) {
		if (typeof val !== "string") {
			// An empty file input still submits a nameless, zero-byte File
			if (val.size > 0) {
				files[key] = {
					filename: val.name,
					contentType: val.type || "application/octet-stream",
					bytes: toBase64(new Uint8Array(await val.arrayBuffer())),
				};
			}
			continue;
		}
		if (key === "formId") {
			formId = val;
		} else if (key === "_hp" || key === "cf-turnstile-response") {
			// Include spam fields at top level for server-side checks
			data[key] = val;
		} else if (seen.has(key)) {
			// Multi-value field (checkbox-group) — collect into array
			const existing = data[key];
			if (Array.isArray(existing)) {
				existing.push(val);
			} else {
				data[key] = [existing, val];
			}
		} else {
			seen.add(key);
			data[key] = val;
		}
	}
	return JSON.stringify(Object.keys(files).length > 0 ? { formId, data, files } : { formId, data });
}

/** validates that a redirect url uses a safe protocol */
function isSafeRedirectUrl(url: string): boolean {
	try {
		const parsed = new URL(url, window.location.href);
		return ["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol);
	} catch {
		return false;
	}
}

// ─── Click Handler (Prev/Next) ───────────────────────────────────

function handleClick(e: Event) {
	const target = e.target as HTMLElement;

	const nextBtn = target.closest("[data-ec-next]");
	if (nextBtn) {
		const form = nextBtn.closest<HTMLFormElement>("[data-ec-form]");
		if (form) {
			const current = getCurrentPage(form);
			if (validatePage(form, current)) {
				showPage(form, current + 1);
				saveState(form);
				history.pushState({ ecFormPage: current + 1, ecFormId: form.dataset.formId }, "");
			} else {
				focusFirstInvalid(form);
			}
		}
		return;
	}

	const prevBtn = target.closest("[data-ec-prev]");
	if (prevBtn) {
		const form = prevBtn.closest<HTMLFormElement>("[data-ec-form]");
		if (form) {
			const current = getCurrentPage(form);
			if (current > 0) {
				showPage(form, current - 1);
				saveState(form);
				history.pushState({ ecFormPage: current - 1, ecFormId: form.dataset.formId }, "");
			}
		}
	}
}

// ─── Input/Change Handlers ───────────────────────────────────────

function handleInput(e: Event) {
	const target = e.target as HTMLElement;
	const form = target.closest<HTMLFormElement>("[data-ec-form]");
	if (!form) return;

	// Clear field error on input
	const name = (target as HTMLInputElement).name;
	if (name) {
		clearFieldError(form, name);
	}

	// Debounced save
	debouncedSave(form);
}

function handleChange(e: Event) {
	const target = e.target as HTMLElement;
	const form = target.closest<HTMLFormElement>("[data-ec-form]");
	if (!form) return;

	// Evaluate conditions
	evaluateConditions(form);
}

// ─── Popstate Handler ────────────────────────────────────────────

function handlePopState(e: PopStateEvent) {
	if (e.state && typeof e.state.ecFormPage === "number" && typeof e.state.ecFormId === "string") {
		const form = document.querySelector<HTMLFormElement>(
			`[data-ec-form][data-form-id="${CSS.escape(e.state.ecFormId)}"]`,
		);
		if (form) {
			const pages = form.querySelectorAll("[data-page]");
			const page = Math.min(e.state.ecFormPage, pages.length - 1);
			showPage(form, Math.max(0, page));
		}
	}
}

// ─── Multi-Page ──────────────────────────────────────────────────

function initMultiPage(form: HTMLFormElement) {
	const pages = form.querySelectorAll<HTMLFieldSetElement>("[data-page]");
	if (pages.length <= 1) return;

	// Hide all pages except first
	pages.forEach((page, i) => {
		if (i > 0) {
			page.hidden = true;
			// Remove required from hidden pages to prevent native validation
			page.querySelectorAll<HTMLElement>("[required]").forEach((el) => {
				el.removeAttribute("required");
				el.dataset.wasRequired = "1";
			});
		}
	});

	// Show next button, hide submit (unless single page)
	const nextBtn = form.querySelector<HTMLButtonElement>("[data-ec-next]");
	const submitBtn = form.querySelector<HTMLButtonElement>(".ec-form-submit");
	if (nextBtn) nextBtn.hidden = false;
	if (submitBtn) submitBtn.hidden = true;

	updateProgress(form, 0, pages.length);
}

function showPage(form: HTMLFormElement, pageIndex: number) {
	const pages = form.querySelectorAll<HTMLFieldSetElement>("[data-page]");
	const totalPages = pages.length;

	pages.forEach((page, i) => {
		if (i === pageIndex) {
			page.hidden = false;
			// Restore required attributes
			page.querySelectorAll<HTMLElement>("[data-was-required]").forEach((el) => {
				el.setAttribute("required", "");
				delete el.dataset.wasRequired;
			});
		} else {
			page.hidden = true;
			// Strip required from hidden
			page.querySelectorAll<HTMLElement>("[required]").forEach((el) => {
				el.removeAttribute("required");
				el.dataset.wasRequired = "1";
			});
		}
	});

	// Update button visibility
	const prevBtn = form.querySelector<HTMLButtonElement>("[data-ec-prev]");
	const nextBtn = form.querySelector<HTMLButtonElement>("[data-ec-next]");
	const submitBtn = form.querySelector<HTMLButtonElement>(".ec-form-submit");

	if (prevBtn) prevBtn.hidden = pageIndex === 0;
	if (nextBtn) nextBtn.hidden = pageIndex === totalPages - 1;
	if (submitBtn) submitBtn.hidden = pageIndex < totalPages - 1;

	updateProgress(form, pageIndex, totalPages);
}

function getCurrentPage(form: HTMLFormElement): number {
	const pages = form.querySelectorAll<HTMLFieldSetElement>("[data-page]");
	for (let i = 0; i < pages.length; i++) {
		if (!pages[i]!.hidden) return i;
	}
	return 0;
}

function updateProgress(form: HTMLFormElement, current: number, total: number) {
	const progress = form.querySelector("[data-ec-progress]");
	if (progress) {
		progress.textContent = `Step ${current + 1} of ${total}`;
	}
}

// ─── Validation ──────────────────────────────────────────────────

function validatePage(form: HTMLFormElement, pageIndex: number): boolean {
	const page = form.querySelector<HTMLFieldSetElement>(`[data-page="${pageIndex}"]`);
	if (!page) return true;

	let valid = true;
	page
		.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
			"input, select, textarea",
		)
		.forEach((input) => {
			if (!input.checkValidity()) {
				valid = false;
				showFieldError(form, input.name, input.validationMessage);
			}
		});

	return valid;
}

function validateVisibleFields(form: HTMLFormElement): boolean {
	let valid = true;
	form.querySelectorAll<HTMLFieldSetElement>("[data-page]:not([hidden])").forEach((page) => {
		page
			.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
				"input, select, textarea",
			)
			.forEach((input) => {
				if (!input.checkValidity()) {
					valid = false;
					showFieldError(form, input.name, input.validationMessage);
				}
			});
	});

	return valid;
}

function showFieldError(form: HTMLFormElement, fieldName: string, message: string) {
	const errorEl = form.querySelector(`[data-error-for="${fieldName}"]`);
	if (errorEl) errorEl.textContent = message;
	for (const target of invalidTargets(form, fieldName)) {
		target.setAttribute("aria-invalid", "true");
	}
}

function clearFieldError(form: HTMLFormElement, fieldName: string) {
	const errorEl = form.querySelector(`[data-error-for="${fieldName}"]`);
	if (errorEl) errorEl.textContent = "";
	for (const target of invalidTargets(form, fieldName)) {
		target.removeAttribute("aria-invalid");
	}
}

/**
 * Where a field's invalid state goes. ARIA does not support `aria-invalid` on the radio role, so a radio field
 * marks its radiogroup instead; other fields mark each control.
 */
function invalidTargets(form: HTMLFormElement, fieldName: string): Element[] {
	const controls = fieldControls(form, fieldName);
	const group = controls[0]?.closest('[role="radiogroup"]');
	const isRadio = controls[0] instanceof HTMLInputElement && controls[0].type === "radio";
	return isRadio && group ? [group] : controls;
}

/**
 * Every control submitted under a field name: one for most fields, one per option for radios and checkbox groups.
 * Uses the native `elements` getter: browsers expose named controls as form properties, so a field named
 * "elements" shadows `form.elements`.
 */
function fieldControls(form: HTMLFormElement, fieldName: string): Element[] {
	const elements = Object.getOwnPropertyDescriptor(
		HTMLFormElement.prototype,
		"elements",
	)?.get?.call(form) as HTMLFormControlsCollection | undefined;
	const item = elements?.namedItem(fieldName);
	if (!item) return [];
	return item instanceof RadioNodeList ? [...item].filter((n) => n instanceof Element) : [item];
}

function clearAllFieldErrors(form: HTMLFormElement) {
	form.querySelectorAll("[data-error-for]").forEach((el) => {
		el.textContent = "";
	});
	form.querySelectorAll("[aria-invalid]").forEach((el) => {
		el.removeAttribute("aria-invalid");
	});
}

/** `form.reset()` fires no input events, so the error state is cleared alongside it */
function resetForm(form: HTMLFormElement) {
	form.reset();
	clearAllFieldErrors(form);
}

const INVALID_CONTROL = '[aria-invalid="true"]:not([type="hidden"]):not(:disabled)';

/**
 * Focuses the first invalid control, preferring the page the reader is on. A server error can name a field on
 * another page of a multi-page form; that page is shown first, since a control inside a hidden page cannot take focus.
 */
function focusFirstInvalid(form: HTMLFormElement) {
	const visible = form.querySelector<HTMLElement>(`[data-page]:not([hidden]) ${INVALID_CONTROL}`);
	if (visible) {
		focusableControl(visible).focus();
		return;
	}

	const invalid = form.querySelector<HTMLElement>(INVALID_CONTROL);
	if (!invalid) return;
	const control = focusableControl(invalid);

	const page = control.closest<HTMLElement>("[data-page]");
	if (page?.hidden) {
		const index = Number(page.dataset.page);
		showPage(form, index);
		saveState(form);
		history.pushState({ ecFormPage: index, ecFormId: form.dataset.formId }, "");
	}
	control.focus();
}

/** A radiogroup cannot take focus; its checked radio, or else its first, does */
function focusableControl(invalid: HTMLElement): HTMLElement {
	if (invalid.getAttribute("role") !== "radiogroup") return invalid;
	return (
		invalid.querySelector<HTMLElement>('input[type="radio"]:checked') ??
		invalid.querySelector<HTMLElement>('input[type="radio"]') ??
		invalid
	);
}

function showErrors(form: HTMLFormElement, errors: Array<{ field: string; message: string }>) {
	for (const err of errors) {
		showFieldError(form, err.field, err.message);
	}
}

// ─── Status Messages ─────────────────────────────────────────────

function showStatus(form: HTMLFormElement, message: string, type: "success" | "error") {
	const status = form.querySelector("[data-form-status]");
	if (status) {
		status.textContent = message;
		status.className = `ec-form-status ec-form-status--${type}`;
	}
}

function clearStatus(form: HTMLFormElement) {
	const status = form.querySelector("[data-form-status]");
	if (status) {
		status.textContent = "";
		status.className = "ec-form-status";
	}
}

// ─── Conditional Fields ──────────────────────────────────────────

function initConditions(form: HTMLFormElement) {
	evaluateConditions(form);
}

function evaluateConditions(form: HTMLFormElement) {
	form.querySelectorAll<HTMLElement>("[data-condition]").forEach((wrapper) => {
		try {
			const condition = JSON.parse(wrapper.dataset.condition || "{}") as {
				field: string;
				op: string;
				value?: string;
			};
			const input = form.elements.namedItem(condition.field) as HTMLInputElement | null;
			if (!input) return;

			const value =
				input instanceof HTMLInputElement &&
				(input.type === "checkbox" || input.type === "radio") &&
				!input.checked
					? ""
					: input.value;
			let visible = true;

			switch (condition.op) {
				case "eq":
					visible = value === (condition.value ?? "");
					break;
				case "neq":
					visible = value !== (condition.value ?? "");
					break;
				case "filled":
					visible = value !== "";
					break;
				case "empty":
					visible = value === "";
					break;
			}

			wrapper.hidden = !visible;
			// Disable inputs in hidden fields so they're excluded from FormData
			wrapper.querySelectorAll<HTMLInputElement>("input, select, textarea").forEach((el) => {
				el.disabled = !visible;
			});
		} catch {
			// Invalid condition JSON — show field
		}
	});
}

// ─── Session Persistence ─────────────────────────────────────────

function saveState(form: HTMLFormElement) {
	const formId = form.dataset.formId;
	if (!formId) return;

	const page = getCurrentPage(form);
	const values: Record<string, string> = {};
	for (const [key, val] of new FormData(form)) {
		if (typeof val === "string") values[key] = val;
	}

	try {
		sessionStorage.setItem(
			STORAGE_PREFIX + formId,
			JSON.stringify({ page, values, savedAt: Date.now() }),
		);
	} catch {
		// sessionStorage full or unavailable — ignore
	}
}

function restoreState(form: HTMLFormElement) {
	const formId = form.dataset.formId;
	if (!formId) return;

	try {
		const raw = sessionStorage.getItem(STORAGE_PREFIX + formId);
		if (!raw) return;

		const state = JSON.parse(raw) as {
			page: number;
			values: Record<string, string>;
		};

		// Restore field values
		for (const [name, value] of Object.entries(state.values)) {
			const input = form.elements.namedItem(name);
			if (input && "value" in input) {
				(input as unknown as HTMLInputElement).value = value;
			}
		}

		// Navigate to saved page (clamped to valid range)
		if (state.page > 0) {
			const pages = form.querySelectorAll("[data-page]");
			const page = Math.min(state.page, pages.length - 1);
			if (page > 0) showPage(form, page);
		}
	} catch {
		// Invalid saved state — ignore
	}
}

function clearSavedState(form: HTMLFormElement) {
	const formId = form.dataset.formId;
	if (formId) {
		// A save still pending from the last keystroke would write the state back
		const pending = saveTimers.get(formId);
		if (pending) {
			clearTimeout(pending);
			saveTimers.delete(formId);
		}
		try {
			sessionStorage.removeItem(STORAGE_PREFIX + formId);
		} catch {
			// Ignore
		}
	}
}

function debouncedSave(form: HTMLFormElement) {
	const formId = form.dataset.formId;
	if (!formId) return;

	const existing = saveTimers.get(formId);
	if (existing) clearTimeout(existing);

	saveTimers.set(
		formId,
		setTimeout(() => {
			saveState(form);
			saveTimers.delete(formId);
		}, DEBOUNCE_MS),
	);
}

// ─── Turnstile ───────────────────────────────────────────────────

function initTurnstile(form: HTMLFormElement) {
	const container = form.querySelector<HTMLElement>("[data-ec-turnstile]");
	if (!container) return;

	const siteKey = container.dataset.sitekey;
	if (!siteKey) return;

	// Load Turnstile script if not already loaded
	if (!document.querySelector('script[src*="turnstile"]')) {
		const script = document.createElement("script");
		script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		script.onload = () => renderTurnstile(container, siteKey);
		document.head.appendChild(script);
	} else {
		renderTurnstile(container, siteKey);
	}
}

function renderTurnstile(container: HTMLElement, siteKey: string) {
	const w = window as unknown as {
		turnstile?: {
			render: (el: HTMLElement, opts: Record<string, unknown>) => void;
		};
	};
	if (w.turnstile) {
		w.turnstile.render(container, { sitekey: siteKey });
	}
}
