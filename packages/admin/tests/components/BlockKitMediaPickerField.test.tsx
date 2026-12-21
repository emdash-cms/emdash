import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { BlockKitFieldWidget } from "../../src/components/BlockKitFieldWidget";
import { BlockKitMediaPickerField } from "../../src/components/BlockKitMediaPickerField";
import { BlockKitRepeater } from "../../src/components/PortableTextEditor";
import { render } from "../utils/render";

// Stub MediaPickerModal as a test seam so tests can drive the picker selection
// flow (local pick, URL pick, close) without spinning up the real modal.
vi.mock("../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: ({
		open,
		onSelect,
		onOpenChange,
	}: {
		open: boolean;
		onSelect: (item: unknown) => void;
		onOpenChange: (open: boolean) => void;
	}) =>
		open ? (
			<div data-testid="media-picker-modal">
				<button
					type="button"
					onClick={() =>
						onSelect({
							id: "m1",
							filename: "photo one.png",
							mimeType: "image/png",
							url: "/media/photo one.png",
							storageKey: "uploads/photo one.png",
							provider: "local",
							size: 0,
							createdAt: "",
						})
					}
				>
					pick-local
				</button>
				<button
					type="button"
					onClick={() =>
						onSelect({
							id: "",
							filename: "ext.jpg",
							mimeType: "image/unknown",
							url: "https://cdn.example/ext.jpg",
							size: 0,
							createdAt: "",
						})
					}
				>
					pick-url
				</button>
				<button type="button" onClick={() => onOpenChange(false)}>
					close
				</button>
			</div>
		) : null,
}));

async function renderField(
	props: Partial<React.ComponentProps<typeof BlockKitMediaPickerField>> = {},
) {
	const onChange = props.onChange ?? vi.fn();
	const screen = await render(
		<BlockKitMediaPickerField
			actionId="hero"
			label="Hero"
			value=""
			onChange={onChange}
			{...props}
		/>,
	);
	return { screen, onChange };
}

async function waitForImg(): Promise<HTMLImageElement> {
	let el: HTMLImageElement | null = null;
	await vi.waitFor(
		() => {
			el = document.querySelector("img");
			expect(el).toBeTruthy();
		},
		{ timeout: 2000 },
	);
	return el!;
}

describe("BlockKitMediaPickerField", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("empty state", () => {
		it("renders the default placeholder when no value is set", async () => {
			const { screen } = await renderField();
			await expect.element(screen.getByText("Select media")).toBeInTheDocument();
		});

		it("renders the custom placeholder when provided", async () => {
			const { screen } = await renderField({ placeholder: "Pick a hero image" });
			await expect.element(screen.getByText("Pick a hero image")).toBeInTheDocument();
		});

		it("opens the picker when the empty-state button is clicked", async () => {
			const { screen } = await renderField({ placeholder: "Pick a hero image" });
			const trigger = screen.getByText("Pick a hero image");
			(trigger.element() as HTMLElement).closest("button")!.click();
			await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
		});
	});

	describe("selection", () => {
		it("rewrites and encodes a local-provider storage key for the media file route", async () => {
			const onChange = vi.fn();
			const { screen } = await renderField({ placeholder: "open", onChange });
			(screen.getByText("open").element() as HTMLElement).closest("button")!.click();
			await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
			(screen.getByText("pick-local").element() as HTMLElement).click();
			expect(onChange).toHaveBeenCalledWith(
				"hero",
				"/_emdash/api/media/file/uploads/photo%20one.png",
			);
		});

		it("uses the raw URL for items inserted via the URL tab (no provider, no storageKey)", async () => {
			const onChange = vi.fn();
			const { screen } = await renderField({ placeholder: "open", onChange });
			(screen.getByText("open").element() as HTMLElement).closest("button")!.click();
			await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
			(screen.getByText("pick-url").element() as HTMLElement).click();
			expect(onChange).toHaveBeenCalledWith("hero", "https://cdn.example/ext.jpg");
		});
	});

	describe("preview", () => {
		it("labels local media as the selected image instead of its storage key", async () => {
			const { screen } = await renderField({
				value: "/_emdash/api/media/file/01JC8ZQ4X9V7K2M5N8P3R6T1W0.jpg",
			});

			await expect.element(screen.getByText("Selected image")).toBeInTheDocument();
			await expect
				.element(screen.getByText("01JC8ZQ4X9V7K2M5N8P3R6T1W0.jpg"))
				.not.toBeInTheDocument();
			await expect.element(screen.getByRole("button", { name: "Replace Hero" })).toBeVisible();
			await expect.element(screen.getByRole("button", { name: "Remove Hero" })).toBeVisible();
		});

		it("shows the decoded filename for external media", async () => {
			const { screen } = await renderField({ value: "https://cdn.example/diagram%20final.png" });

			await expect.element(screen.getByText("diagram final.png")).toBeInTheDocument();
		});

		it("labels provider media whose URL ends in a variant as the selected image", async () => {
			const { screen } = await renderField({
				value: "https://imagedelivery.net/account-hash/image-id/w=400,fit=scale-down",
			});

			await expect.element(screen.getByText("Selected image")).toBeInTheDocument();
			await expect.element(screen.getByText("w=400,fit=scale-down")).not.toBeInTheDocument();
		});

		it("renders the image with no-referrer and lazy loading when value is a safe URL", async () => {
			await renderField({ value: "/_emdash/api/media/file/abc.png" });
			const img = await waitForImg();
			expect(img.getAttribute("src")).toBe("/_emdash/api/media/file/abc.png");
			expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
			expect(img.getAttribute("loading")).toBe("lazy");
		});

		it("renders the image for safe external URLs", async () => {
			await renderField({ value: "https://cdn.example/img.png" });
			const img = await waitForImg();
			expect(img.getAttribute("src")).toBe("https://cdn.example/img.png");
		});

		it("falls back to the placeholder for javascript: URLs", async () => {
			// Cast to any to bypass DOM-style typing on src; this string is what an
			// admin user could paste into a text_input-compatible value.
			const { screen } = await renderField({ value: "javascript:alert(1)" });
			await expect.element(screen.getByText("Select media")).toBeInTheDocument();
			expect(document.querySelector("img")).toBeNull();
		});

		it("falls back to the placeholder for protocol-relative URLs", async () => {
			const { screen } = await renderField({ value: "//evil.example/img.png" });
			await expect.element(screen.getByText("Select media")).toBeInTheDocument();
			expect(document.querySelector("img")).toBeNull();
		});

		it("falls back to the placeholder for data: URIs", async () => {
			const { screen } = await renderField({ value: "data:image/png;base64,iVBORw0KG" });
			await expect.element(screen.getByText("Select media")).toBeInTheDocument();
			expect(document.querySelector("img")).toBeNull();
		});
	});

	describe("broken image", () => {
		it("shows a broken-image placeholder when the img fails to load", async () => {
			const { screen } = await renderField({
				value: "/_emdash/api/media/file/missing.png",
			});

			// Image should render initially
			const img = await waitForImg();
			expect(img.getAttribute("src")).toBe("/_emdash/api/media/file/missing.png");

			// Simulate image load failure
			img.dispatchEvent(new Event("error"));

			// Broken-image placeholder should appear
			await expect.element(screen.getByText("Image not found")).toBeInTheDocument();
		});

		it("keeps Replace and Remove buttons accessible when the image is broken", async () => {
			const { screen } = await renderField({
				value: "/_emdash/api/media/file/missing.png",
			});

			const img = await waitForImg();
			img.dispatchEvent(new Event("error"));

			// Both action buttons must remain in the DOM and accessible
			await expect.element(screen.getByRole("button", { name: "Remove Hero" })).toBeVisible();
			await expect.element(screen.getByRole("button", { name: "Replace Hero" })).toBeVisible();
		});
	});

	describe("remove", () => {
		it("clears the value when Remove is clicked", async () => {
			const onChange = vi.fn();
			const { screen } = await renderField({
				value: "/_emdash/api/media/file/abc.png",
				onChange,
			});
			const removeBtn = screen.getByRole("button", { name: "Remove Hero" });
			await expect.element(removeBtn).toBeInTheDocument();
			(removeBtn.element() as HTMLElement).click();
			expect(onChange).toHaveBeenCalledWith("hero", "");
		});
	});
});

describe("BlockKitMediaPickerField dark variant", () => {
	const primary = "/_emdash/api/media/file/a.png";
	const dark = "/_emdash/api/media/file/b.png";

	it("offers no dark slot until a primary image is selected", async () => {
		const { screen } = await renderField({ darkActionId: "hero_dark" });
		await expect.element(screen.getByText("Add dark mode variant")).not.toBeInTheDocument();
	});

	it("stores the picked variant under the configured darkActionId", async () => {
		const onChange = vi.fn();
		const { screen } = await renderField({
			darkActionId: "heroDark",
			value: primary,
			onChange,
		});
		(screen.getByText("Add dark mode variant").element() as HTMLElement).click();
		await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
		(screen.getByText("pick-url").element() as HTMLElement).click();
		expect(onChange).toHaveBeenCalledWith("heroDark", "https://cdn.example/ext.jpg");
	});

	it("keeps the variant when the primary is replaced", async () => {
		const onChange = vi.fn();
		const { screen } = await renderField({
			darkActionId: "hero_dark",
			value: primary,
			darkValue: dark,
			onChange,
		});
		(screen.getByLabelText("Replace Hero", { exact: true }).element() as HTMLElement).click();
		await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
		(screen.getByText("pick-url").element() as HTMLElement).click();
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith("hero", "https://cdn.example/ext.jpg");
	});

	it("clears both values in one update when the primary is removed", async () => {
		const onChange = vi.fn();
		const onChangeMany = vi.fn();
		const { screen } = await renderField({
			darkActionId: "heroDark",
			value: primary,
			darkValue: dark,
			onChange,
			onChangeMany,
		});
		(screen.getByLabelText("Remove Hero", { exact: true }).element() as HTMLElement).click();
		expect(onChangeMany).toHaveBeenCalledWith({ hero: "", heroDark: "" });
		expect(onChange).not.toHaveBeenCalled();
	});

	it("removes only the variant from its own card", async () => {
		const onChange = vi.fn();
		const { screen } = await renderField({
			darkActionId: "hero_dark",
			value: primary,
			darkValue: dark,
			onChange,
		});
		(screen.getByLabelText("Remove Hero (dark mode)").element() as HTMLElement).click();
		expect(onChange).toHaveBeenCalledWith("hero_dark", "");
	});

	it("clears both primary and dark keys on one repeater item without touching siblings", async () => {
		const onChange = vi.fn();
		const repeaterField = {
			type: "repeater" as const,
			action_id: "partners",
			label: "Partners",
			item_label: "Partner",
			fields: [
				{
					type: "media_picker" as const,
					action_id: "mark",
					label: "Mark",
					dark_action_id: "mark_dark",
				},
			],
		};

		function Harness() {
			const [rows, setRows] = React.useState<unknown[]>([
				{ mark: "/media/other.png", mark_dark: "/media/other-dark.png" },
			]);
			return (
				<BlockKitRepeater
					field={repeaterField}
					value={rows}
					onChange={(actionId, next) => {
						onChange(actionId, next);
						setRows(next as unknown[]);
					}}
				/>
			);
		}

		const screen = await render(<Harness />);
		(screen.getByRole("button", { name: "Add Partner" }).element() as HTMLElement).click();
		await expect.element(screen.getByText("Select media")).toBeInTheDocument();

		(screen.getByText("Select media").element() as HTMLElement).click();
		await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
		(screen.getByText("pick-local").element() as HTMLElement).click();

		await expect.element(screen.getByText("Add dark mode variant")).toBeInTheDocument();
		(screen.getByText("Add dark mode variant").element() as HTMLElement).click();
		await expect.element(screen.getByTestId("media-picker-modal")).toBeInTheDocument();
		(screen.getByText("pick-url").element() as HTMLElement).click();

		expect(onChange).toHaveBeenLastCalledWith("partners", [
			{ mark: "/media/other.png", mark_dark: "/media/other-dark.png" },
			{
				mark: "/_emdash/api/media/file/uploads/photo%20one.png",
				mark_dark: "https://cdn.example/ext.jpg",
			},
		]);

		await expect.element(screen.getByLabelText("Remove Mark (dark mode)")).toBeInTheDocument();

		(screen.getByLabelText("Remove Mark", { exact: true }).element() as HTMLElement).click();
		expect(onChange).toHaveBeenLastCalledWith("partners", [
			{ mark: "/media/other.png", mark_dark: "/media/other-dark.png" },
			{ mark: "", mark_dark: "" },
		]);
	});

	it("hides the dark variant slot in BlockKitFieldWidget when dark_action_id collides with a sibling", async () => {
		const onChange = vi.fn();
		const screen = await render(
			<BlockKitFieldWidget
				label="Branding"
				elements={[
					{
						type: "media_picker",
						action_id: "logo",
						label: "Logo",
						dark_action_id: "caption",
					},
					{
						type: "text_input",
						action_id: "caption",
						label: "Caption",
					},
				]}
				value={{ logo: "/media/logo.png", caption: "Keep me" }}
				onChange={onChange}
			/>,
		);

		await expect.element(screen.getByText("Add dark mode variant")).not.toBeInTheDocument();
		(screen.getByLabelText("Remove Logo", { exact: true }).element() as HTMLElement).click();
		expect(onChange).toHaveBeenLastCalledWith({ logo: "", caption: "Keep me" });
	});
});
