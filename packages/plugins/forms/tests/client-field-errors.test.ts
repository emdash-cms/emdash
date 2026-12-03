/**
 * @vitest-environment jsdom
 *
 * An inline error must reach assistive technology: the control is marked invalid while its error shows, and a
 * failed submit or "Next" moves focus to the first field in error so a keyboard or screen reader user lands on it.
 */
import { beforeEach, describe, expect, test } from "vitest";

import { initForms } from "../src/client/index.js";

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
	});

	test("marks each invalid control and focuses the first one after a failed submit", () => {
		const form = embed(singlePage);
		form.requestSubmit();

		const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
		const radios = [...form.querySelectorAll<HTMLInputElement>('[name="reply"]')];
		expect(email.getAttribute("aria-invalid")).toBe("true");
		expect(radios.map((r) => r.getAttribute("aria-invalid"))).toEqual(["true", "true"]);
		expect(form.querySelector('[name="name"]')!.hasAttribute("aria-invalid")).toBe(false);
		expect(document.activeElement).toBe(email);
	});

	test("clears the invalid state with the error once the reader edits the field", () => {
		const form = embed(singlePage);
		form.requestSubmit();

		const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
		email.value = "a@example.com";
		email.dispatchEvent(new Event("input", { bubbles: true }));

		expect(email.hasAttribute("aria-invalid")).toBe(false);
		expect(form.querySelector('[data-error-for="email"]')!.textContent).toBe("");
		const radio = form.querySelector<HTMLInputElement>('[name="reply"]')!;
		expect(radio.getAttribute("aria-invalid")).toBe("true");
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
});
