import { describe, expect, it } from "vitest";

import { elements } from "../src/builders.js";
import { validateBlocks } from "../src/validation.js";

const actions = (...els: unknown[]) => [{ type: "actions", elements: els }];

describe("media picker dark variant", () => {
	it("builds dark_action_id from the darkActionId option", () => {
		expect(elements.mediaPicker("logo", "Logo", { darkActionId: "logo_dark" })).toEqual({
			type: "media_picker",
			action_id: "logo",
			label: "Logo",
			dark_action_id: "logo_dark",
		});
		expect(elements.mediaPicker("logo", "Logo")).not.toHaveProperty("dark_action_id");
	});

	it("accepts dark_action_id at the top level and in a repeater", () => {
		const logo = elements.mediaPicker("logo", "Logo", { darkActionId: "logoDark" });
		const slides = elements.repeater("slides", "Slides", [
			elements.mediaPicker("image", "Image", { darkActionId: "image_dark" }),
		]);
		expect(validateBlocks(actions(logo, slides)).valid).toBe(true);
	});

	it("rejects a non-string or empty dark_action_id", () => {
		const nonString = validateBlocks(
			actions({ type: "media_picker", action_id: "logo", label: "Logo", dark_action_id: true }),
		);
		expect(nonString.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].elements[0].dark_action_id" }),
		]);

		const empty = validateBlocks(
			actions({ type: "media_picker", action_id: "logo", label: "Logo", dark_action_id: "" }),
		);
		expect(empty.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].elements[0].dark_action_id" }),
		]);
	});

	it("rejects dark_action_id equal to action_id", () => {
		const result = validateBlocks(
			actions(elements.mediaPicker("logo", "Logo", { darkActionId: "logo" })),
		);
		expect(result.valid).toBe(false);
		expect(result.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].elements[0].dark_action_id" }),
		]);
	});
});
