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

	it("rejects dark_action_id colliding with a sibling action_id in a form or repeater", () => {
		const formResult = validateBlocks([
			{
				type: "form",
				fields: [
					elements.mediaPicker("logo", "Logo", { darkActionId: "caption" }),
					elements.textInput("caption", "Caption"),
				],
				submit: { label: "Save", action_id: "save" },
			},
		]);
		expect(formResult.valid).toBe(false);
		expect(formResult.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].fields[0].dark_action_id" }),
		]);

		const repeaterResult = validateBlocks(
			actions(
				elements.repeater("slides", "Slides", [
					elements.mediaPicker("image", "Image", { darkActionId: "caption" }),
					elements.textInput("caption", "Caption"),
				]),
			),
		);
		expect(repeaterResult.valid).toBe(false);
		expect(repeaterResult.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].elements[0].fields[0].dark_action_id" }),
		]);
	});

	it("rejects two media pickers sharing the same dark_action_id", () => {
		const formResult = validateBlocks([
			{
				type: "form",
				fields: [
					elements.mediaPicker("logo", "Logo", { darkActionId: "shared_dark" }),
					elements.mediaPicker("mark", "Mark", { darkActionId: "shared_dark" }),
				],
				submit: { label: "Save", action_id: "save" },
			},
		]);
		expect(formResult.valid).toBe(false);
		expect(formResult.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].fields[1].dark_action_id" }),
		]);

		const repeaterResult = validateBlocks(
			actions(
				elements.repeater("slides", "Slides", [
					elements.mediaPicker("logo", "Logo", { darkActionId: "shared_dark" }),
					elements.mediaPicker("mark", "Mark", { darkActionId: "shared_dark" }),
				]),
			),
		);
		expect(repeaterResult.valid).toBe(false);
		expect(repeaterResult.errors).toEqual([
			expect.objectContaining({ path: "blocks[0].elements[0].fields[1].dark_action_id" }),
		]);
	});

	it("rejects reserved dark_action_id keys (url, id, _-prefixed)", () => {
		for (const reserved of ["url", "id", "_type", "_key"]) {
			const result = validateBlocks(
				actions(elements.mediaPicker("logo", "Logo", { darkActionId: reserved })),
			);
			expect(result.valid).toBe(false);
			expect(result.errors).toEqual([
				expect.objectContaining({ path: "blocks[0].elements[0].dark_action_id" }),
			]);
		}
	});
});
