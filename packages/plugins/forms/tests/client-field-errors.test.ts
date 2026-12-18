/**
 * @vitest-environment jsdom
 *
 * An inline error must reach assistive technology: the control is marked invalid while its error shows, and a
 * failed submit or "Next" moves focus to the first field in error so a keyboard or screen reader user lands on it.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initForms } from "../src/client/index.js";

/** Answers the next submits with these bodies, in order */
function respondWith(...bodies: unknown[]) {
	const fetchMock = vi.fn();
	for (const body of bodies) {
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body)));
	}
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

/** Submits and waits until the client has handled the response */
async function submit(form: HTMLFormElement, fetchMock: ReturnType<typeof vi.fn>, calls: number) {
	form.requestSubmit();
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(calls));
	await vi.waitFor(() =>
		expect(form.querySelector<HTMLButtonElement>(".ec-form-submit")!.disabled).toBe(false),
	);
}

function embed(html: string): HTMLFormElement {
	document.body.innerHTML = html;
	initForms();
	return document.querySelector<HTMLFormElement>("[data-ec-form]")!;
}

const singlePage = `
	<form class="ec-form" method="POST" action="/submit" data-ec-form data-form-id="contact">
		<fieldset data-page="0">
			<input type="text" name="name" />
			<span data-error-for="name"></span>
			<input type="email" name="email" required />
			<span data-error-for="email"></span>
			<fieldset role="radiogroup">
				<input type="radio" name="reply" value="email" required />
				<input type="radio" name="reply" value="phone" required />
			</fieldset>
			<span data-error-for="reply"></span>
		</fieldset>
		<button type="submit" class="ec-form-submit">Send</button>
	</form>`;

describe("field errors", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
		sessionStorage.clear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test("marks each invalid control and focuses the first one after a failed submit", () => {
		const form = embed(singlePage);
		form.requestSubmit();

		const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
		expect(email.getAttribute("aria-invalid")).toBe("true");
		expect(form.querySelector('[role="radiogroup"]')!.getAttribute("aria-invalid")).toBe("true");
		expect(form.querySelector('[name="name"]')!.hasAttribute("aria-invalid")).toBe(false);
		expect(document.activeElement).toBe(email);
	});

	test("marks a radio group invalid on the group, not on each radio, and focuses its first radio", () => {
		const form = embed(singlePage);
		form.querySelector<HTMLInputElement>('[name="email"]')!.value = "a@example.com";
		form.requestSubmit();

		const radios = [...form.querySelectorAll<HTMLInputElement>('[name="reply"]')];
		expect(form.querySelector('[role="radiogroup"]')!.getAttribute("aria-invalid")).toBe("true");
		expect(radios.map((r) => r.hasAttribute("aria-invalid"))).toEqual([false, false]);
		expect(document.activeElement).toBe(radios[0]);
	});

	test('handles a field named "elements", which shadows form.elements', () => {
		const form = embed(`
			<form class="ec-form" method="POST" action="/submit" data-ec-form data-form-id="shadow">
				<fieldset data-page="0">
					<input type="text" name="elements" required />
					<span data-error-for="elements"></span>
				</fieldset>
				<button type="submit" class="ec-form-submit">Send</button>
			</form>`);
		const field = form.querySelector<HTMLInputElement>('[name="elements"]')!;
		// Browsers expose named controls as form properties; jsdom does not, so the shadowing is recreated here
		Object.defineProperty(form, "elements", { value: field, configurable: true });
		form.requestSubmit();

		expect(field.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(field);

		field.value = "x";
		field.dispatchEvent(new Event("input", { bubbles: true }));
		expect(field.hasAttribute("aria-invalid")).toBe(false);
	});

	test("clears the invalid state with the error once the reader edits the field", () => {
		const form = embed(singlePage);
		form.requestSubmit();

		const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
		email.value = "a@example.com";
		email.dispatchEvent(new Event("input", { bubbles: true }));

		expect(email.hasAttribute("aria-invalid")).toBe(false);
		expect(form.querySelector('[data-error-for="email"]')!.textContent).toBe("");
		expect(form.querySelector('[role="radiogroup"]')!.getAttribute("aria-invalid")).toBe("true");
	});

	test("focuses the first invalid field when Next is refused", () => {
		const form = embed(`
			<form class="ec-form" method="POST" action="/submit" data-ec-form data-form-id="steps" data-pages="2">
				<fieldset data-page="0">
					<input type="text" name="first" required />
					<span data-error-for="first"></span>
				</fieldset>
				<fieldset data-page="1">
					<input type="text" name="second" required />
					<span data-error-for="second"></span>
				</fieldset>
				<button type="button" data-ec-next hidden>Next</button>
				<button type="submit" class="ec-form-submit">Send</button>
			</form>`);

		form.querySelector<HTMLButtonElement>("[data-ec-next]")!.click();

		const first = form.querySelector<HTMLInputElement>('[name="first"]')!;
		expect(first.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(first);
	});

	test("drops errors from an earlier attempt when the server names other fields", async () => {
		const form = embed(singlePage);
		form.querySelector<HTMLInputElement>('[name="email"]')!.value = "a@example.com";
		form.querySelector<HTMLInputElement>('[name="reply"]')!.checked = true;
		const fetchMock = respondWith(
			{ errors: [{ field: "email", message: "Unknown domain" }] },
			{ errors: [{ field: "name", message: "Too long" }] },
		);

		await submit(form, fetchMock, 1);
		const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
		expect(email.getAttribute("aria-invalid")).toBe("true");

		await submit(form, fetchMock, 2);
		expect(email.hasAttribute("aria-invalid")).toBe(false);
		expect(form.querySelector('[data-error-for="email"]')!.textContent).toBe("");
		const name = form.querySelector<HTMLInputElement>('[name="name"]')!;
		expect(name.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(name);
	});

	test("clears every error when a successful submit resets the form", async () => {
		const form = embed(singlePage);
		form.querySelector<HTMLInputElement>('[name="email"]')!.value = "a@example.com";
		form.querySelector<HTMLInputElement>('[name="reply"]')!.checked = true;
		const fetchMock = respondWith(
			{ errors: [{ field: "name", message: "Too long" }] },
			{ success: true },
		);

		await submit(form, fetchMock, 1);
		await submit(form, fetchMock, 2);

		expect(form.querySelectorAll("[aria-invalid]")).toHaveLength(0);
		expect(form.querySelector('[data-error-for="name"]')!.textContent).toBe("");
	});

	test("shows the page of a field the server refused and focuses it", async () => {
		const form = embed(`
			<form class="ec-form" method="POST" action="/submit" data-ec-form data-form-id="steps-server" data-pages="2">
				<fieldset data-page="0">
					<input type="text" name="first" required />
					<span data-error-for="first"></span>
				</fieldset>
				<fieldset data-page="1">
					<input type="text" name="second" />
					<span data-error-for="second"></span>
				</fieldset>
				<button type="button" data-ec-next hidden>Next</button>
				<button type="submit" class="ec-form-submit">Send</button>
			</form>`);
		const first = form.querySelector<HTMLInputElement>('[name="first"]')!;
		first.value = "taken";
		form.querySelector<HTMLButtonElement>("[data-ec-next]")!.click();
		const fetchMock = respondWith({ errors: [{ field: "first", message: "Already used" }] });

		await submit(form, fetchMock, 1);

		const pages = form.querySelectorAll<HTMLFieldSetElement>("[data-page]");
		expect(pages[0]!.hidden).toBe(false);
		expect(pages[1]!.hidden).toBe(true);
		expect(first.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(first);
	});
});
