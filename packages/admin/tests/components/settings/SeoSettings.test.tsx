import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { MediaItem, SiteDomain, SiteSettings, SiteSettingsUpdate } from "../../../src/lib/api";
import { ApiResponseError } from "../../../src/lib/api/client.js";
import { render } from "../../utils/render";

const mockFetchSettings = vi.fn<() => Promise<Partial<SiteSettings>>>();
const mockFetchSiteDomain = vi.fn<() => Promise<SiteDomain>>();
const mockUpdateSettings =
	vi.fn<(settings: SiteSettingsUpdate) => Promise<Partial<SiteSettings>>>();

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, ...props }: any) => (
			<a href={to} {...props}>
				{children}
			</a>
		),
	};
});

vi.mock("../../../src/lib/api/indexnow.js", () => ({
	fetchIndexNow: async () => ({ enabled: false, reason: "disabled" }),
	updateIndexNow: vi.fn(),
}));

vi.mock("../../../src/lib/api", async () => {
	const actual = await vi.importActual("../../../src/lib/api");
	return {
		...actual,
		fetchSettings: () => mockFetchSettings(),
		fetchSiteDomain: () => mockFetchSiteDomain(),
		updateSettings: (settings: SiteSettingsUpdate) => mockUpdateSettings(settings),
	};
});

vi.mock("../../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: ({
		open,
		title,
		onSelect,
	}: {
		open: boolean;
		title: React.ReactNode;
		onSelect: (media: MediaItem) => void;
	}) => {
		if (!open) return null;
		const modalTitle = typeof title === "string" ? title : "";
		return (
			<div role="dialog" aria-label={modalTitle}>
				<button
					type="button"
					onClick={() =>
						onSelect({
							id: "new-og-image",
							filename: "social-card.png",
							mimeType: "image/png",
							url: "/media/social-card.png",
							alt: "Social card",
							provider: "local",
							storageKey: "social-card.png",
							size: 1,
							createdAt: "2026-01-01T00:00:00.000Z",
						})
					}
				>
					Choose image
				</button>
			</div>
		);
	},
}));

const { SeoSettings } = await import("../../../src/components/settings/SeoSettings");

const defaultSettings: Partial<SiteSettings> = {
	title: "My Blog",
	seo: {
		titleSeparator: "—",
		defaultOgImage: {
			mediaId: "existing-og-image",
			alt: "Existing social card",
			url: "/media/existing-social-card.png",
		},
		googleVerification: "google-code",
		bingVerification: "bing-code",
		robotsTxt: "User-agent: *\nDisallow: /private/",
	},
};

function Wrapper({ children }: { children: React.ReactNode }) {
	return <Toasty>{children}</Toasty>;
}

async function renderSeoSettings() {
	return render(<SeoSettings />, { wrapper: Wrapper });
}

beforeEach(() => {
	vi.clearAllMocks();
	mockFetchSettings.mockResolvedValue(defaultSettings);
	mockFetchSiteDomain.mockResolvedValue({ configuredUrl: null, siteOrigin: null });
	mockUpdateSettings.mockImplementation(async (settings) => {
		mockFetchSettings.mockResolvedValue(settings);
		return settings;
	});
});

describe("SeoSettings", () => {
	it("shows the shared frame and a disabled save button while settings load", async () => {
		mockFetchSettings.mockReturnValue(new Promise(() => undefined));
		const screen = await renderSeoSettings();

		await expect
			.element(screen.getByRole("heading", { name: "SEO Settings", level: 1 }))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Loading settings...")).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
	});

	it("shows a load failure without form actions", async () => {
		mockFetchSettings.mockRejectedValue(new Error("Settings service unavailable"));
		const screen = await renderSeoSettings();

		await expect.element(screen.getByRole("alert")).toHaveTextContent("An error occurred");
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Settings service unavailable");
		expect(screen.getByRole("button", { name: "Save" }).query()).toBeNull();
	});

	it("renders initial SEO values with both save actions pristine", async () => {
		const screen = await renderSeoSettings();

		await expect.element(screen.getByLabelText("Title Separator")).toHaveValue("—");
		await expect
			.element(screen.getByRole("textbox", { name: "Google Verification", exact: true }))
			.toHaveValue("google-code");
		await expect
			.element(screen.getByRole("textbox", { name: "Bing Verification", exact: true }))
			.toHaveValue("bing-code");
		await expect
			.element(screen.getByRole("textbox", { name: "robots.txt", exact: true }))
			.toHaveValue("User-agent: *\nDisallow: /private/");
		await expect
			.element(screen.getByRole("img", { name: "Existing social card" }))
			.toBeInTheDocument();

		const saveButtons = screen.getByRole("button", { name: "Saved", exact: true }).all();
		expect(saveButtons).toHaveLength(2);
		for (const button of saveButtons) await expect.element(button).toBeDisabled();
	});

	it("lets the title separator be cleared and replaced without a fallback", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			seo: { ...defaultSettings.seo, titleSeparator: "|" },
		});
		const screen = await renderSeoSettings();
		const separator = screen.getByLabelText("Title Separator");
		await expect.element(separator).toHaveValue("|");

		await separator.fill("");
		await userEvent.type(separator, "-");
		await expect.element(separator).toHaveValue("-");
		for (const button of screen.getByRole("button", { name: "Save", exact: true }).all()) {
			await expect.element(button).toBeEnabled();
		}
	});

	it("submits the bottom save action and returns both actions to pristine", async () => {
		const screen = await renderSeoSettings();
		await screen
			.getByRole("textbox", { name: "Google Verification", exact: true })
			.fill("updated-google-code");

		const dirtyButtons = screen.getByRole("button", { name: "Save", exact: true }).all();
		expect(dirtyButtons).toHaveLength(2);
		for (const button of dirtyButtons) await expect.element(button).toBeEnabled();

		await userEvent.click(dirtyButtons[1]);
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith({
				...defaultSettings,
				seo: {
					...defaultSettings.seo,
					googleVerification: "updated-google-code",
				},
			});
		});
		await expect.element(screen.getByText("SEO settings saved")).toBeInTheDocument();

		const savedButtons = screen.getByRole("button", { name: "Saved", exact: true }).all();
		expect(savedButtons).toHaveLength(2);
		for (const button of savedButtons) await expect.element(button).toBeDisabled();
	});

	it("saves the AI training opt-out", async () => {
		const screen = await renderSeoSettings();
		const toggle = screen.getByRole("switch", { name: "Disallow AI training" });
		await expect.element(toggle).not.toBeChecked();
		await expect
			.element(toggle)
			.toHaveAccessibleDescription(
				"Adds rules to robots.txt that ask AI crawlers not to use this site for training. Search engines can still index it.",
			);

		await userEvent.click(toggle);
		await expect.element(toggle).toBeChecked();
		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);

		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith({
				...defaultSettings,
				seo: { ...defaultSettings.seo, disallowAiTraining: true },
			});
		});
	});

	it("keeps cached SEO settings visible when the post-save refetch fails", async () => {
		mockUpdateSettings.mockImplementation(async (settings) => {
			mockFetchSettings.mockRejectedValue(new Error("Settings refetch failed"));
			return settings;
		});
		const screen = await renderSeoSettings();
		await screen
			.getByRole("textbox", { name: "Google Verification", exact: true })
			.fill("updated-google-code");

		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);

		await vi.waitFor(() => expect(mockFetchSettings.mock.calls.length).toBeGreaterThanOrEqual(2));
		await expect
			.element(screen.getByRole("textbox", { name: "Google Verification", exact: true }))
			.toHaveValue("updated-google-code");
		expect(screen.getByRole("alert").query()).toBeNull();
	});

	it("shows the author pattern correction instead of the server message", async () => {
		mockUpdateSettings.mockRejectedValue(
			new ApiResponseError(400, "VALIDATION_ERROR", "Raw server error", {
				field: "seo.authorUrlPattern",
			}),
		);
		const screen = await renderSeoSettings();
		await screen.getByLabelText("Author Archive URL Pattern").fill("/authors");
		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);
		await expect
			.element(
				screen.getByText(
					"Use a path like /authors/{slug}/ or /authors/{id}/, or leave the field empty.",
				),
			)
			.toBeVisible();
		await expect.element(screen.getByText("Raw server error")).not.toBeInTheDocument();
	});

	it("keeps the form dirty when the header save action fails", async () => {
		mockUpdateSettings.mockRejectedValue(new Error("Could not persist settings"));
		const screen = await renderSeoSettings();
		await screen
			.getByRole("textbox", { name: "Bing Verification", exact: true })
			.fill("updated-bing-code");

		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);
		await expect.element(screen.getByText("Failed to save settings")).toBeInTheDocument();
		await expect.element(screen.getByText("Could not persist settings")).toBeInTheDocument();

		const dirtyButtons = screen.getByRole("button", { name: "Save", exact: true }).all();
		expect(dirtyButtons).toHaveLength(2);
		for (const button of dirtyButtons) await expect.element(button).toBeEnabled();
	});

	it("selects and removes a default social image", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			seo: { ...defaultSettings.seo, defaultOgImage: undefined },
		});
		const screen = await renderSeoSettings();

		await userEvent.click(screen.getByRole("button", { name: "Select Image" }));
		await expect
			.element(screen.getByRole("dialog", { name: "Select default social image" }))
			.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Choose image" }));
		await expect.element(screen.getByRole("img", { name: "Social card" })).toBeInTheDocument();
		for (const button of screen.getByRole("button", { name: "Save", exact: true }).all()) {
			await expect.element(button).toBeEnabled();
		}
		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					seo: expect.objectContaining({
						defaultOgImage: {
							mediaId: "new-og-image",
							alt: "Social card",
							url: "/media/social-card.png",
						},
					}),
				}),
			);
		});

		await userEvent.click(screen.getByRole("button", { name: "Remove" }));
		await expect.element(screen.getByRole("button", { name: "Select Image" })).toBeInTheDocument();
		for (const button of screen.getByRole("button", { name: "Save", exact: true }).all()) {
			await expect.element(button).toBeEnabled();
		}
	});

	it("keeps an orphaned image reference visible and removable", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			seo: {
				...defaultSettings.seo,
				defaultOgImage: { mediaId: "missing-og-image", alt: "Missing social card" },
			},
		});
		const screen = await renderSeoSettings();

		await expect
			.element(
				screen.getByText(
					"The referenced image is no longer available. Pick a new one or remove the reference.",
				),
			)
			.toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Change Image" })).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Remove" }));
		await expect.element(screen.getByRole("button", { name: "Select Image" })).toBeInTheDocument();
		for (const button of screen.getByRole("button", { name: "Save", exact: true }).all()) {
			await expect.element(button).toBeEnabled();
		}
		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[1]);
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					seo: expect.objectContaining({ defaultOgImage: null }),
				}),
			);
		});
	});

	it("warns when site URL is unset and hides the warning when configured via settings or config", async () => {
		const unsetScreen = await renderSeoSettings();
		await expect.element(unsetScreen.getByText("Site URL is not set")).toBeInTheDocument();
		await unsetScreen.unmount();

		mockFetchSiteDomain.mockResolvedValue({
			configuredUrl: "https://configured.example.com",
			siteOrigin: "https://configured.example.com",
		});
		const configOriginScreen = await renderSeoSettings();
		await expect
			.element(configOriginScreen.getByText("Site URL is not set"))
			.not.toBeInTheDocument();
		await configOriginScreen.unmount();

		mockFetchSiteDomain.mockResolvedValue({ configuredUrl: null, siteOrigin: null });
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			url: "https://example.com",
		});
		const configuredScreen = await renderSeoSettings();
		await expect.element(configuredScreen.getByText("Site URL is not set")).not.toBeInTheDocument();
	});

	it("edits and saves authorUrlPattern", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			url: "https://example.com",
		});
		const screen = await renderSeoSettings();
		await expect.element(screen.getByText("supports {slug} and {id}")).toBeVisible();
		const input = screen.getByLabelText("Author Archive URL Pattern");
		await input.fill("/authors/{slug}/");

		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).all()[0]);
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					seo: expect.objectContaining({
						authorUrlPattern: "/authors/{slug}/",
					}),
				}),
			);
		});
	});
});
