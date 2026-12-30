import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../../dist/styles.css";
import type { BackupOverview } from "../../../src/lib/api/backups.js";
import type { AdminManifest, SiteSettings } from "../../../src/lib/api/index.js";
import { permissionsFor } from "../../utils/permissions.js";
import { render } from "../../utils/render.js";

const deferred = vi.hoisted(() => ({
	settings: undefined as undefined | ((settings: Partial<SiteSettings>) => void),
	backups: undefined as undefined | ((overview: BackupOverview) => void),
}));

vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual("@tanstack/react-router")),
	Link: ({ children, to, ...props }: any) => (
		<a href={String(to ?? "")} {...props}>
			{children}
		</a>
	),
}));

vi.mock("../../../src/lib/api/index.js", async () => ({
	...(await vi.importActual("../../../src/lib/api/index.js")),
	fetchSettings: () =>
		new Promise((resolve) => {
			deferred.settings = resolve;
		}),
	fetchSiteDomain: () =>
		Promise.resolve({ configuredUrl: null, siteOrigin: window.location.origin }),
	fetchManifest: () =>
		Promise.resolve({
			version: "test",
			hash: "test",
			collections: {},
			plugins: {},
			authMode: "passkey",
		} satisfies AdminManifest),
	fetchEmailSettings: () => Promise.resolve({ available: true }),
}));

vi.mock("../../../src/lib/api/backups.js", async () => ({
	...(await vi.importActual("../../../src/lib/api/backups.js")),
	fetchBackupOverview: () =>
		new Promise((resolve) => {
			deferred.backups = resolve;
		}),
}));

vi.mock("../../../src/lib/api/current-user.js", () => ({
	useCurrentUser: () => ({
		data: { id: "admin", email: "admin@example.com", role: 50, permissions: permissionsFor(50) },
	}),
}));

const { GeneralSettings } = await import("../../../src/components/settings/GeneralSettings.js");
const { SeoSettings } = await import("../../../src/components/settings/SeoSettings.js");
const { BackupSettings } = await import("../../../src/components/settings/BackupSettings.js");

const settings: Partial<SiteSettings> = { title: "My Blog", url: "https://example.com" };
const resolveSettings = () => deferred.settings?.(settings);
const resolveBackups = (storageAvailable: boolean) => () =>
	deferred.backups?.({
		settings: { enabled: true, retention: 7 },
		archives: [],
		storageAvailable,
	});

describe("Settings loading layout", () => {
	it.each([
		["General Settings", "General Settings", GeneralSettings, resolveSettings],
		["SEO Settings", "SEO Settings", SeoSettings, resolveSettings],
		["Backups", "Backups", BackupSettings, resolveBackups(true)],
		["Backups without storage", "Backups", BackupSettings, resolveBackups(false)],
	])(
		"keeps %s content in place on a small phone when the settings load",
		async (_label, title, Page, load) => {
			await page.viewport(320, 640);
			const screen = await render(
				<Toasty>
					<div style={{ width: 320, padding: 24, boxSizing: "border-box" }}>
						<Page />
					</div>
				</Toasty>,
			);
			await expect.element(screen.getByRole("status").first()).toBeInTheDocument();
			const content = () =>
				screen
					.getByRole("heading", { level: 1, name: title })
					.element()
					.closest("[data-editor-header]")!.nextElementSibling!;
			const loadingTop = content().getBoundingClientRect().top;

			load();
			await expect.element(screen.getByRole("heading", { level: 2 }).first()).toBeInTheDocument();

			expect(content().getBoundingClientRect().top).toBe(loadingTop);
		},
	);
});
