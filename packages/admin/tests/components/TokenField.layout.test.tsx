/** How a row of chips wraps, which needs the real styles. */

import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../../dist/styles.css";
import { TokenField, type TokenFieldProps } from "../../src/components/editor-layout/TokenField.js";
import { render } from "../utils/render.tsx";

const PEOPLE = ["Noor Haddad", "Li Na", "Bartholomew Fitzgerald", "Jo"].map((label) => ({
	id: label,
	label,
}));

function Row(props: Partial<TokenFieldProps>) {
	const [ids, setIds] = React.useState(PEOPLE.map(({ id }) => id));
	return (
		<div data-testid="box">
			<TokenField
				label="People"
				addLabel="Add person"
				tokens={ids.map((id) => PEOPLE.find((person) => person.id === id)!)}
				options={PEOPLE}
				onChange={setIds}
				{...props}
			/>
		</div>
	);
}

const box = () => document.querySelector<HTMLElement>("[data-testid=box]")!;
const chips = () => [...document.querySelectorAll<HTMLElement>("[data-token-id]")];
const add = () => document.querySelector<HTMLElement>("[data-testid=box] [role=combobox]")!;
const middle = ({ top, height }: DOMRect) => top + height / 2;

/** The widths at which [+] leaves the last chip's line, or doesn't fit the box. */
function widthsApart(): number[] {
	const apart: number[] = [];
	for (let width = 480; width >= 120; width -= 3) {
		box().style.width = `${width}px`;
		const chip = chips().at(-1)!.getBoundingClientRect();
		const button = add().getBoundingClientRect();
		const end = box().getBoundingClientRect().right + 4;
		if (
			Math.abs(middle(chip) - middle(button)) > 1 ||
			button.left < chip.right ||
			button.right > end
		) {
			apart.push(width);
		}
	}
	return apart;
}

describe("a row of chips", () => {
	it.each([
		["tags", {}],
		["people", { variant: "person", sortable: true }],
		["one long value", { tokens: [{ id: "long", label: "A value too long for any row to show" }] }],
		[
			"an automatic value",
			{
				tokens: [],
				locked: [{ id: "long", label: "A name too long for any row", note: "Automatic" }],
			},
		],
	] satisfies [string, Partial<TokenFieldProps>][])(
		"keeps the add button beside the last chip at every width, with %s",
		async (_, props) => {
			await render(<Row {...props} />, { wrapper: Toasty });
			expect(widthsApart()).toEqual([]);
		},
	);

	// At 230px, the last chip would fit its line only without the add button.
	it.each([
		[230, "{ArrowDown}"],
		[300, "{ArrowRight}"],
		[340, "{ArrowDown}"],
	])("shows chips where they land while one moves, in a row %spx wide", async (width, key) => {
		await render(<Row variant="person" sortable />, { wrapper: Toasty });
		box().style.width = `${width}px`;
		const places = () =>
			Object.fromEntries(
				chips()
					.filter(({ dataset }) => dataset.tokenId !== "Noor Haddad")
					.map((chip) => {
						const { left, top } = chip.getBoundingClientRect();
						return [chip.dataset.tokenId!, [Math.round(left), Math.round(top)]];
					}),
			);
		const before = places();

		document.querySelector<HTMLElement>('[aria-label="Reorder Noor Haddad"]')!.focus();
		await userEvent.keyboard("[Space]");
		// dnd-kit starts listening for the arrow keys a task after the pick-up.
		await new Promise((resolve) => setTimeout(resolve));
		await userEvent.keyboard(key);
		await expect.poll(places).not.toEqual(before);
		await Promise.all(document.getAnimations().map((animation) => animation.finished));
		const shown = places();
		await userEvent.keyboard("[Space]");

		await expect.poll(() => chips()[0]!.dataset.tokenId).not.toBe("Noor Haddad");
		await expect.poll(places).toEqual(shown);
	});
});
