/** How a row of chips wraps, which needs the real styles. */

import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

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
const CROWD = Array.from({ length: 30 }, (_, index) => ({
	id: `${index}`,
	label: `Person ${index}`,
}));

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
				automatic: [{ id: "long", label: "A name too long for any row", note: "Automatic" }],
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

describe("a chip dragged with the mouse", () => {
	const order = () => chips().map(({ dataset }) => dataset.tokenId);
	const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

	/** Drags the start of one chip by some distance, and drops it. */
	async function drag(id: string, x: number, y: number) {
		const handle = document.querySelector<HTMLElement>(`[aria-label="Reorder ${id}"]`)!;
		const { left, top, height } = handle.getBoundingClientRect();
		const fire = (type: string, part: number) =>
			(part === 0 ? handle : document).dispatchEvent(
				new MouseEvent(type, {
					clientX: left + 8 + x * part,
					clientY: top + height / 2 + y * part,
					bubbles: true,
					cancelable: true,
				}),
			);
		fire("mousedown", 0);
		for (const part of [0.25, 0.5, 0.75, 1]) {
			fire("mousemove", part);
			// dnd-kit measures the chips after the drag starts, and follows the pointer as it renders.
			await nextFrame();
			await nextFrame();
		}
		fire("mouseup", 1);
		// dnd-kit swallows clicks for 50ms after a drop.
		await new Promise((resolve) => setTimeout(resolve, 60));
	}

	it("lands in front of the wider one straight under it", async () => {
		await render(<Row variant="person" sortable />, { wrapper: Toasty });
		box().style.width = "260px";
		const [from, to] = [chips()[0]!, chips()[2]!].map((chip) => chip.getBoundingClientRect());
		expect(to!.top).toBeGreaterThan(from!.bottom);
		await drag("Noor Haddad", 0, to!.top - from!.top);
		await expect.poll(order).toEqual(["Li Na", "Bartholomew Fitzgerald", "Noor Haddad", "Jo"]);
	});

	it("lands in the last line when it drops under it", async () => {
		await render(<Row variant="person" sortable />, { wrapper: Toasty });
		box().style.width = "260px";
		const [from, to] = [chips()[1]!, chips()[2]!].map((chip) => chip.getBoundingClientRect());
		expect(to!.top).toBeGreaterThan(from!.bottom);
		await drag("Li Na", 0, to!.bottom + 30 - from!.top);
		await expect.poll(order).toEqual(["Noor Haddad", "Bartholomew Fitzgerald", "Li Na", "Jo"]);
	});

	it("stays when it hardly moves above a wide one in the next line", async () => {
		const names = [
			"Bartholomew Fitzgerald",
			"Li Na",
			"Noor Haddad",
			"Jo",
			"Anastasia Konstantinopoulou",
		];
		function People() {
			const [ids, setIds] = React.useState(names);
			const tokens = ids.map((id) => ({ id, label: id }));
			return <Row variant="person" sortable tokens={tokens} onChange={setIds} />;
		}
		await render(<People />, { wrapper: Toasty });
		box().style.width = "440px";
		const [first, last] = [chips()[0]!, chips()[4]!].map((chip) => chip.getBoundingClientRect());
		expect(last!.top).toBeGreaterThan(first!.bottom);
		await drag("Bartholomew Fitzgerald", 40, 0);
		expect(order()).toEqual(names);
	});
});

/** The words of a text in the order that they show, from left to right. */
function shownWords(text: Text): string[] {
	return Array.from(text.data.matchAll(/\S+/g), ({ 0: word, index }) => {
		const range = document.createRange();
		range.setStart(text, index);
		range.setEnd(text, index + word.length);
		return { word, left: range.getBoundingClientRect().left };
	})
		.toSorted((a, b) => a.left - b.left)
		.map(({ word }) => word);
}

// The header reads the way the entry does, whatever language the admin is in.
it.each([
	["ltr", "إضافة category أو tag", ["tag", "أو", "category", "إضافة"]],
	["rtl", "إضافة category أو tag", ["tag", "أو", "category", "إضافة"]],
	["ltr", "إضافة وسم أو فئة", ["فئة", "أو", "وسم", "إضافة"]],
	["rtl", "Add وسم or tag", ["Add", "وسم", "or", "tag"]],
])("shows the empty field's prompt in its own order in a %s row: %s", async (dir, label, words) => {
	await render(
		<div dir={dir}>
			<Row addLabel={label} tokens={[]} />
		</div>,
		{ wrapper: Toasty },
	);
	const texts = document.createTreeWalker(add(), NodeFilter.SHOW_TEXT);
	expect(shownWords(texts.nextNode() as Text)).toEqual(words);
});

describe("a value being created", () => {
	it.each([130, 400])("takes the room its chip will, in a row %spx wide", async (width) => {
		let finish = () => {};
		function Tags() {
			const [tokens, setTokens] = React.useState([{ id: "a", label: "Alpha" }]);
			const create = () =>
				new Promise<void>((resolve) => {
					finish = () => {
						setTokens((shown) => [...shown, { id: "b", label: "Bergamot" }]);
						resolve();
					};
				});
			return (
				<Row
					tokens={tokens}
					options={[]}
					create={[{ id: "x", plan: (name) => ({ label: name, names: [name] }), create }]}
				/>
			);
		}
		await render(<Tags />, { wrapper: Toasty });
		box().style.width = `${width}px`;
		const labels = () => [...document.querySelectorAll("[data-token-label]")];
		const places = () =>
			[...labels(), add()].map((element) => {
				const { left, top, width: wide } = element.getBoundingClientRect();
				return [left, top, wide].map(Math.round);
			});

		add().click();
		await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
		await userEvent.keyboard("Bergamot{Enter}");
		await expect.poll(() => labels().length).toBe(2);
		const pending = places();
		expect(page.getByRole("button", { name: "Remove Bergamot" }).query()).toBeNull();

		finish();
		await expect.element(page.getByRole("button", { name: "Remove Bergamot" })).toBeVisible();
		expect(places()).toEqual(pending);
	});
});

describe("a chip picked up with the keyboard", () => {
	afterEach(() => {
		document.documentElement.style.colorScheme = "";
	});

	it.each(["light", "dark"])(
		"stands out from the page and keeps its focus ring, in %s",
		async (scheme) => {
			document.documentElement.style.colorScheme = scheme;
			await render(
				<div className="bg-kumo-base" data-testid="page">
					<Row variant="person" sortable />
				</div>,
				{ wrapper: Toasty },
			);
			const chip = () => getComputedStyle(chips()[0]!);
			add().focus();
			await userEvent.keyboard("{Home}");
			const ring = chip()
				.boxShadow.split(/,(?![^(]*\))/)
				.filter((shadow) => shadow.includes(" 2px"));
			expect(ring).toHaveLength(1);

			await userEvent.keyboard("[Space]");
			await expect
				.element(page.getByText("Picked up Noor Haddad, position 1 of 4"))
				.toBeInTheDocument();
			const pageColor = getComputedStyle(page.getByTestId("page").element()).backgroundColor;
			expect(chip().backgroundColor).not.toBe(pageColor);
			expect(chip().boxShadow).toContain(ring[0]!.trim());
			await userEvent.keyboard("{Escape}");
		},
	);
});

describe("the menu on a phone", () => {
	afterEach(() => page.viewport(1280, 800));

	it.each([100, 300, 560])(
		"stays in view as the keyboard covers half the screen, with [+] %spx down",
		async (top) => {
			await page.viewport(390, 800);
			await render(
				<div style={{ paddingTop: top }}>
					<Row options={CROWD} link={{ label: "Roles and profiles", onClick: () => {} }} />
				</div>,
				{ wrapper: Toasty },
			);
			add().click();
			const last = page.getByRole("button", { name: "Roles and profiles" });
			await expect.element(last).toBeVisible();
			await page.viewport(390, 400);
			await expect
				.poll(() => {
					const menu = page.getByRole("dialog").element().getBoundingClientRect();
					return menu.top >= 0 && menu.bottom <= 400 && menu.height > 150;
				})
				.toBe(true);
			const row = page.getByRole("option", { name: "Person 29" }).element();
			row.scrollIntoView({ block: "nearest" });
			expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				last.element().getBoundingClientRect().top,
			);
			expect(last.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
		},
	);
});

it("goes from the search to what's under a long list with Tab", async () => {
	const link = { label: "Roles and profiles", onClick: () => {} };
	await render(<Row options={CROWD} link={link} />, { wrapper: Toasty });
	add().click();
	await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
	await userEvent.keyboard("{Tab}");
	await expect.element(page.getByRole("button", { name: "Roles and profiles" })).toHaveFocus();
});

it("outlines the highlighted row in forced colors, where tints aren't drawn", async () => {
	await cdp().send("Emulation.setEmulatedMedia", {
		features: [{ name: "forced-colors", value: "active" }],
	});
	try {
		await render(<Row options={CROWD} />, { wrapper: Toasty });
		add().click();
		await page.getByRole("dialog").getByRole("combobox").fill("Person 1");
		const outlined = () =>
			page
				.getByRole("option")
				.elements()
				.filter((row) => getComputedStyle(row).outlineStyle !== "none")
				.map((row) => row.textContent);
		await expect.poll(outlined).toEqual(["Person 1"]);
		await userEvent.keyboard("{ArrowDown}");
		await expect.poll(outlined).toEqual(["Person 10"]);
	} finally {
		await cdp().send("Emulation.setEmulatedMedia", { features: [] });
	}
});

describe("the menu above its button", () => {
	it("keeps the search where it is while the list changes", async () => {
		const names = (name: string) => ({ label: `Create “${name}”`, names: [name] });
		await render(
			<div style={{ paddingTop: 640 }}>
				<Row
					options={CROWD.map((person, index) => ({ ...person, group: index % 9 ? "all" : "few" }))}
					groups={[
						{ id: "all", label: "Everyone" },
						{ id: "few", label: "A few" },
					]}
					create={[{ id: "all", plan: names, create: () => {} }]}
				/>
			</div>,
			{ wrapper: Toasty },
		);
		add().click();
		const search = page.getByRole("dialog").getByRole("combobox");
		await expect.element(search).toHaveFocus();
		const top = () => Math.round(search.element().getBoundingClientRect().top);
		const before = top();
		expect(before).toBeLessThan(add().getBoundingClientRect().top - 200);

		for (const [text, first] of [
			["Person 1", "Person 1"],
			["Person 12", "Person 12"],
			["Nobody", "Create “Nobody”"],
		] as const) {
			await search.fill(text);
			await expect.element(page.getByRole("option").first()).toHaveTextContent(first);
			await new Promise(requestAnimationFrame);
			expect(top(), text).toBe(before);
		}
		await search.fill("");
		await page.getByRole("radio", { name: "A few" }).click();
		await expect.poll(() => page.getByRole("option").elements().length).toBe(4);
		await new Promise(requestAnimationFrame);
		expect(top()).toBe(before);
	});
});
