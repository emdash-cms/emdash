import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { MediaItem, SiteSettings, SiteSettingsUpdate } from "../../../src/lib/api";
import { render } from "../../utils/render";

const mockFetchSettings = vi.fn<() => Promise<Partial<SiteSettings>>>();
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

vi.mock("../../../src/lib/api", async () => {
	const actual = await vi.importActual("../../../src/lib/api");
	return {
		...actual,
		fetchSettings: () => mockFetchSettings(),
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

	it("renders publisher identity, allows adding a profile link, and saves sanitized identity", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			identity: {
				type: "Organization",
				name: "My Blog",
				links: [
					{
						id: "twitter",
						platform: "twitter",
						value: "https://x.com/example",
						sameAs: true,
						relMe: true,
					},
				],
			},
		});
		const screen = await renderSeoSettings();

		await expect.element(screen.getByText("Public", { exact: true })).toBeInTheDocument();
		await expect.element(screen.getByText("https://x.com/example")).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "Add Profile Link" }));
		const dialog = page.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		await dialog.getByLabelText("Handle or URL").fill("https://github.com/example");
		dialog.getByRole("button", { name: "Add", exact: true }).element().click();

		await expect.element(page.getByText("https://github.com/example")).toBeInTheDocument();

		const saveBtn = screen.getByRole("button", { name: "Save", exact: true }).first();
		await expect.element(saveBtn).toBeEnabled();
		await userEvent.click(saveBtn);

		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: expect.objectContaining({
						type: "Organization",
						name: "My Blog",
						links: expect.arrayContaining([
							expect.objectContaining({ value: "https://x.com/example" }),
							expect.objectContaining({ value: "https://github.com/example" }),
						]),
					}),
				}),
			);
		});
	});

	it("edits and saves organization service areas and identifiers", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			identity: {
				type: "Organization",
				areaServed: ["United States", "Europe"],
				identifiers: [{ propertyID: "LEI", value: "12345" }],
				links: [],
			},
		});
		const screen = await renderSeoSettings();

		await userEvent.click(screen.getByText("Advanced Publisher Details"));
		const areasServed = screen.getByLabelText("Areas Served");
		await expect.element(areasServed).toHaveValue("United States\nEurope");
		await areasServed.fill(" United States \n Europe \n ");
		await expect.element(screen.getByLabelText("Identifier Type")).toHaveValue("LEI");
		await screen.getByLabelText("Identifier Value").fill("67890");
		await userEvent.click(screen.getByRole("button", { name: "Add Identifier" }));

		const identifierTypes = screen.getByLabelText("Identifier Type").all();
		const identifierValues = screen.getByLabelText("Identifier Value").all();
		expect(identifierTypes).toHaveLength(2);
		await identifierTypes[1]!.fill("DUNS");
		await identifierValues[1]!.fill("112233");

		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).first());
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: expect.objectContaining({
						areaServed: ["United States", "Europe"],
						identifiers: [
							{ propertyID: "LEI", value: "67890" },
							{ propertyID: "DUNS", value: "112233" },
						],
					}),
				}),
			);
		});
	});

	it("edits the Person publisher byline and omits organization identifiers", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			identity: {
				type: "Organization",
				areaServed: ["United States"],
				identifiers: [{ propertyID: "LEI", value: "12345" }],
				links: [],
			},
		});
		const screen = await renderSeoSettings();

		await screen.getByRole("combobox", { name: "Publisher Type" }).click();
		await screen.getByRole("option", { name: "Person (Individual, Creator, Portfolio)" }).click();
		await userEvent.click(screen.getByText("Advanced Publisher Details"));
		const personBylineId = screen.getByLabelText("Person Byline ID");
		await personBylineId.fill("byline_01");

		await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }).first());
		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: expect.objectContaining({
						type: "Person",
						bylineId: "byline_01",
						areaServed: ["United States"],
					}),
				}),
			);
			expect(mockUpdateSettings.mock.calls[0]?.[0].identity).not.toHaveProperty("identifiers");
		});
	});

	it("warns without blocking save when publisher logo is smaller than 112x112", async () => {
		mockFetchSettings.mockResolvedValue({
			...defaultSettings,
			identity: {
				type: "Organization",
				name: "My Blog",
				logo: {
					mediaId: "small-logo",
					url: "/media/small-logo.png",
					contentType: "image/png",
					width: 64,
					height: 64,
				},
				links: [],
			},
		});
		const screen = await renderSeoSettings();

		await expect.element(screen.getByText(/smaller than 112×112 pixels/i)).toBeInTheDocument();

		await screen.getByLabelText("Publisher Name (optional)").fill("Updated Org");
		const saveBtn = screen.getByRole("button", { name: "Save", exact: true }).first();
		await expect.element(saveBtn).toBeEnabled();
		await userEvent.click(saveBtn);

		await vi.waitFor(() => {
			expect(mockUpdateSettings).toHaveBeenCalledWith(
				expect.objectContaining({
					identity: expect.objectContaining({
						name: "Updated Org",
					}),
				}),
			);
		});
	});
});
