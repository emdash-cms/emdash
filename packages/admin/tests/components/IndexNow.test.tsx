import { Toasty } from "@cloudflare/kumo";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import * as React from "react";
import { afterEach, expect, it, vi } from "vitest";

import { IndexNowSettings, SubmitIndexNow } from "../../src/components/IndexNow.js";
import { render } from "../utils/render.js";

const api = vi.hoisted(() => ({ fetchIndexNow: vi.fn(), updateIndexNow: vi.fn() }));
vi.mock("../../src/lib/api/indexnow.js", () => api);
afterEach(() => {
	i18n.activate("en");
	vi.resetAllMocks();
});

it.each(["ar", "en"])(
	"lets administrators enable IndexNow and submit a published URL (%s)",
	async (locale) => {
		i18n.loadAndActivate({ locale, messages: {} });
		api.fetchIndexNow.mockResolvedValue({ enabled: false, reason: "disabled" });
		api.updateIndexNow.mockImplementation(async () => {
			api.fetchIndexNow.mockResolvedValue({ enabled: true, reason: null });
		});
		const screen = await render(
			<Toasty>
				<div dir={locale === "ar" ? "rtl" : "ltr"} lang={locale}>
					<IndexNowSettings />
					<SubmitIndexNow collection="post" id="1" />
				</div>
			</Toasty>,
		);
		const toggle = screen.getByRole("switch", { name: "Notify search engines" });
		await expect.element(toggle).toBeEnabled();
		await expect.element(screen.getByText("Submit this URL")).not.toBeInTheDocument();
		await toggle.click();
		await screen.getByRole("button", { name: "Submit this URL" }).click();
		await expect.element(screen.getByText("Public URL queued for IndexNow")).toBeInTheDocument();
		expect(api.updateIndexNow.mock.calls.map((call) => call[0])).toEqual([
			{ action: "enable" },
			{ action: "submit", collection: "post", id: "1" },
		]);
	},
);

it.each(["en", "ar"])(
	"shows the failed status and resumes after key rotation (%s)",
	async (locale) => {
		const arabic = locale === "ar";
		const rotate = msg`Regenerate key`;
		const submit = msg`Submit this URL`;
		i18n.loadAndActivate({
			locale,
			messages: arabic
				? { [rotate.id]: "إعادة إنشاء المفتاح", [submit.id]: "إرسال هذا الرابط" }
				: {},
		});
		api.fetchIndexNow.mockResolvedValue({
			enabled: true,
			reason: "paused",
			status: 422,
			submittedAt: Date.now(),
		});
		api.updateIndexNow.mockImplementation(async () => {
			api.fetchIndexNow.mockResolvedValue({ enabled: true, reason: null });
		});
		const screen = await render(
			<Toasty>
				<div dir={arabic ? "rtl" : "ltr"} lang={locale}>
					<IndexNowSettings />
					<SubmitIndexNow collection="post" id="1" />
				</div>
			</Toasty>,
		);
		await expect.element(screen.getByText(/HTTP 422/)).toBeInTheDocument();
		const button = screen.getByRole("button", {
			name: arabic ? "إعادة إنشاء المفتاح" : "Regenerate key",
		});
		expect(getComputedStyle(button.element()).direction).toBe(arabic ? "rtl" : "ltr");
		const manual = screen.getByRole("button", {
			name: arabic ? "إرسال هذا الرابط" : "Submit this URL",
		});
		await expect.element(manual).not.toBeInTheDocument();
		await button.click();
		await expect.element(manual).toBeEnabled();
		expect(api.updateIndexNow.mock.calls[0][0]).toEqual({ action: "rotate" });
	},
);
