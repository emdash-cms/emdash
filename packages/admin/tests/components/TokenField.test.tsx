import { Toasty } from "@cloudflare/kumo";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import {
	type TokenCreate,
	TokenField,
	type TokenFieldProps,
	type TokenForm,
	type TokenOption,
} from "../../src/components/editor-layout/TokenField.js";
import { render } from "../utils/render.tsx";

const FRUIT: TokenOption[] = [
	{ id: "apple", label: "Apple" },
	{ id: "acai", label: "Açaí" },
	{ id: "banana", label: "Banana" },
	{ id: "cherry", label: "Cherry" },
];

function Field({
	chosen = [],
	dir,
	onSubmit,
	...props
}: Partial<TokenFieldProps> & {
	chosen?: string[];
	dir?: "ltr" | "rtl";
	onSubmit?: () => void;
}) {
	const options = props.options ?? FRUIT;
	const [ids, setIds] = React.useState(chosen);
	return (
		<Toasty>
			<form
				dir={dir}
				onSubmit={(event) => {
					event.preventDefault();
					onSubmit?.();
				}}
			>
				<input aria-label="Before" />
				<TokenField
					label="Fruit"
					addLabel="Add fruit"
					tokens={ids.map((id) => options.find((option) => option.id === id) ?? { id, label: id })}
					options={options}
					onChange={setIds}
					{...props}
				/>
				<input aria-label="After" />
				<button type="submit">Save</button>
			</form>
		</Toasty>
	);
}

const creating = (
	create: TokenCreate["create"],
	label = (name: string) => `Create “${name}”`,
): TokenCreate[] => [
	{ id: "fruit", plan: (name) => ({ label: label(name), names: [name] }), create },
];

/** The keys for Undo here. */
const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const UNDO = `{${MOD}>}z{/${MOD}}`;
const REDO = `{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`;

type Screen = Awaited<ReturnType<typeof render>>;

const trigger = (screen: Screen, name = "Add fruit") => screen.getByRole("combobox", { name });
const searchInput = (screen: Screen) =>
	screen.getByRole("dialog", { name: "Fruit" }).getByRole("combobox");
const optionLabels = () =>
	Array.from(document.querySelectorAll("[role=option]"), (option) => option.textContent);
const chipLabels = () =>
	Array.from(document.querySelectorAll("[data-token-label]"), (chip) => chip.textContent);
const focused = () => document.activeElement?.getAttribute("aria-label");
const highlighted = (screen: Screen) => {
	const id = searchInput(screen).element().getAttribute("aria-activedescendant");
	return id && document.getElementById(id)?.textContent;
};

/** Enter on a phone whose keyboard composes every word. */
const pressPhoneEnter = (input: Element) =>
	input.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "Enter",
			keyCode: 13,
			isComposing: true,
			bubbles: true,
			cancelable: true,
		}),
	);

async function openMenu(screen: Screen) {
	await trigger(screen).click();
	await expect.element(searchInput(screen)).toHaveFocus();
}

describe("TokenField", () => {
	it("names its trigger when empty, as an empty row, and with chips", async () => {
		const screen = await render(<Field />);
		await expect.element(trigger(screen)).toHaveTextContent("Add fruit");

		await screen.rerender(<Field key="row" emptyLabel="Empty" />);
		await expect.element(trigger(screen, "Empty Add fruit")).toBeVisible();

		await screen.rerender(<Field key="chips" emptyLabel="Empty" chosen={["apple"]} />);
		await expect.element(trigger(screen)).toBeVisible();
	});

	it("keeps the menu and every row where they are while values are picked and unpicked", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		const rows = optionLabels();
		const menu = screen.getByRole("dialog", { name: "Fruit" }).element();
		const before = menu.getBoundingClientRect();

		await screen.getByRole("option", { name: "Banana" }).click();
		await screen.getByRole("option", { name: "Apple" }).click();

		await expect
			.element(screen.getByRole("option", { name: "Banana" }))
			.toHaveAttribute("aria-selected", "true");
		expect(chipLabels()).toEqual(["Banana", "Apple"]);
		expect(optionLabels()).toEqual(rows);
		await new Promise(requestAnimationFrame);
		expect(menu.getBoundingClientRect().left).toBe(before.left);
		expect(menu.getBoundingClientRect().top).toBe(before.top);

		await screen.getByRole("option", { name: "Banana" }).click();
		expect(chipLabels()).toEqual(["Apple"]);
		expect(optionLabels()).toEqual(rows);
	});

	it("keeps the matches in place after a click, and starts over when typing goes on", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await userEvent.keyboard("an");
		await expect.poll(optionLabels).toEqual(["Banana"]);
		await screen.getByRole("option", { name: "Banana" }).click();
		expect(optionLabels()).toEqual(["Banana"]);

		await userEvent.keyboard("ch");
		await expect.poll(optionLabels).toEqual(["Cherry"]);
	});

	it("picks the first match with Enter, then starts a new search without undoing the pick", async () => {
		const onSubmit = vi.fn();
		const screen = await render(<Field onSubmit={onSubmit} />);
		await openMenu(screen);
		await userEvent.keyboard("ACAI");
		await expect.poll(optionLabels).toEqual(["Açaí"]);
		await userEvent.keyboard("{Enter}");

		await expect.poll(chipLabels).toEqual(["Açaí"]);
		await expect.element(searchInput(screen)).toHaveValue("");
		await expect.element(searchInput(screen)).toHaveFocus();
		expect(optionLabels()).toHaveLength(FRUIT.length);

		await expect.element(searchInput(screen)).not.toHaveAttribute("aria-activedescendant");
		await userEvent.keyboard("{Enter}");
		expect(chipLabels()).toEqual(["Açaí"]);
		await expect.element(screen.getByRole("listbox")).toBeVisible();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("takes a value back with Enter only from a row that the arrow keys chose", async () => {
		const screen = await render(
			<Field chosen={["apple", "banana"]} create={creating(async () => {})} />,
		);
		await openMenu(screen);
		await userEvent.keyboard("banana{Enter}");
		await expect.element(screen.getByText("Banana is already added")).toBeInTheDocument();
		await expect.element(searchInput(screen)).toHaveValue("");

		// This one can be a new name too, so it stays until the next letter.
		await userEvent.keyboard("app{Enter}");
		await expect.element(screen.getByText("Apple is already added")).toBeInTheDocument();
		await expect.element(searchInput(screen)).toHaveValue("app");
		expect(chipLabels()).toEqual(["Apple", "Banana"]);

		// Typing on takes the row back from the arrow keys.
		await userEvent.keyboard("ap{ArrowDown}{ArrowUp}p{Enter}");
		await expect.element(searchInput(screen)).toHaveValue("app");
		expect(chipLabels()).toEqual(["Apple", "Banana"]);

		await userEvent.keyboard("banana");
		await expect.poll(optionLabels).toEqual(["Banana", "Create “banana”"]);
		await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
		await expect.poll(chipLabels).toEqual(["Apple"]);
	});

	it("keeps a value with Enter when the pointer moves to its row from the arrow keys' one", async () => {
		const screen = await render(<Field chosen={["banana"]} />);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}");
		await screen.getByRole("option", { name: "Banana" }).hover();
		await expect.poll(() => highlighted(screen)).toBe("Banana");
		await userEvent.keyboard("{Enter}");
		await expect.element(screen.getByText("Banana is already added")).toBeInTheDocument();
		expect(chipLabels()).toEqual(["Banana"]);
	});

	it("takes a value back when assistive technology presses its row", async () => {
		const screen = await render(<Field chosen={["banana"]} />);
		await openMenu(screen);
		await userEvent.keyboard("banana");
		const row = screen.getByRole("option", { name: "Banana" });
		await expect.element(row).toBeVisible();
		(row.element() as HTMLElement).click();
		await expect.poll(chipLabels).toEqual([]);
	});

	it("picks a match with Enter when the list arrives after the typing", async () => {
		const screen = await render(<Field options={[]} loading />);
		await openMenu(screen);
		await userEvent.keyboard("ban");
		await screen.rerender(<Field />);
		await expect.poll(optionLabels).toEqual(["Banana"]);

		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana"]);
	});

	it("searches for what was typed while the menu was opening, or to open it", async () => {
		const screen = await render(<Field />);
		await userEvent.tab();
		await userEvent.tab();
		await expect.element(trigger(screen)).toHaveFocus();
		await userEvent.keyboard("{Enter}ban");
		await expect.element(searchInput(screen)).toHaveValue("ban");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana"]);

		await userEvent.keyboard("{Escape}");
		await expect.element(trigger(screen)).toHaveFocus();
		await userEvent.keyboard("ch");
		await expect.element(searchInput(screen)).toHaveValue("ch");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana", "Cherry"]);
		await userEvent.keyboard("{Escape}");
		await expect.element(trigger(screen)).toHaveFocus();
	});

	it("gives the search every key pressed while the menu is still being drawn", async () => {
		const screen = await render(<Field />);
		await userEvent.tab();
		await userEvent.tab();
		await expect.element(trigger(screen)).toHaveFocus();
		const nextFrame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
		try {
			await userEvent.keyboard("{Enter}ban{Enter}");
			await expect.poll(chipLabels).toEqual(["Banana"]);
		} finally {
			nextFrame.mockRestore();
		}
	});

	it("toggles the row the arrow keys reach", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
		await expect.poll(chipLabels).toEqual(["Açaí"]);
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual([]);
	});

	it("keeps the row the arrow keys chose when other rows arrive or leave", async () => {
		const names = (...labels: string[]) => labels.map((label) => ({ id: label, label }));
		const screen = await render(<Field options={names("Banana", "Cherry", "Date")} />);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		await expect.poll(() => highlighted(screen)).toBe("Cherry");

		await screen.rerender(<Field options={names("Apple", "Banana", "Cherry", "Date")} />);
		await expect.poll(optionLabels).toEqual(["Apple", "Banana", "Cherry", "Date"]);
		expect(highlighted(screen)).toBe("Cherry");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Cherry"]);

		await screen.rerender(<Field options={names("Cherry", "Date")} />);
		await expect.poll(optionLabels).toEqual(["Cherry", "Date"]);
		expect(highlighted(screen)).toBe("Cherry");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual([]);

		await screen.rerender(<Field options={names("Date", "Elderberry")} />);
		await expect.poll(optionLabels).toEqual(["Date", "Elderberry"]);
		expect(highlighted(screen)).toBeNull();
		await userEvent.keyboard("{Enter}");
		expect(chipLabels()).toEqual([]);
	});

	it("keeps the row chosen among the first matches when the server's answer adds others", async () => {
		const names = (...labels: string[]) => labels.map((label) => ({ id: label, label }));
		const search = { query: "jo", onQueryChange: () => {}, onRetry: () => {} };
		const loaded = names("Joan", "John Adams", "John Brown");
		const answer = names("Jo", "Joan", "Joe", "John Adams", "John Brown");
		const loading = <Field options={loaded} search={{ ...search, status: "loading" }} />;
		const answered = <Field options={answer} search={{ ...search, status: "idle" }} />;

		const screen = await render(loading);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		await expect.poll(() => highlighted(screen)).toBe("John Adams");
		await screen.rerender(answered);
		await expect.poll(optionLabels).toHaveLength(5);
		expect(highlighted(screen)).toBe("John Adams");

		await screen.rerender(loading);
		await screen.getByRole("option", { name: "John Brown" }).hover();
		await searchInput(screen).hover();
		await screen.rerender(answered);
		await expect.poll(optionLabels).toHaveLength(5);
		expect(highlighted(screen)).toBe("John Brown");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["John Brown"]);
	});

	it("picks the row the pointer was on last with Enter, once it has left the list", async () => {
		const create = vi.fn(async () => {});
		const screen = await render(<Field create={creating(create)} />);
		await openMenu(screen);
		await userEvent.keyboard("a");
		await screen.getByRole("option", { name: "Banana" }).hover();
		await searchInput(screen).hover();
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana"]);

		await userEvent.keyboard("a");
		await screen.getByRole("option", { name: "Create “a”" }).hover();
		await searchInput(screen).hover();
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => create.mock.calls.length).toBe(1);
	});

	it("picks nothing with Enter when the pointer only passed over the list", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await screen.getByRole("option", { name: "Banana" }).hover();
		await searchInput(screen).hover();
		await userEvent.keyboard("{Enter}");
		await expect.element(screen.getByRole("listbox")).toBeVisible();
		expect(chipLabels()).toEqual([]);
	});

	it("closes with Enter after a click, and leaves what it picked", async () => {
		const create = vi.fn(async () => {});
		const screen = await render(<Field create={creating(create)} />);
		for (const [typed, row] of [
			["{Shift}", "Cherry"],
			["a", "Banana"],
			["Durian", "Create “Durian”"],
		] as const) {
			await openMenu(screen);
			await userEvent.keyboard(typed);
			await screen.getByRole("option", { name: row }).click();
			await userEvent.keyboard("{Enter}");
			await expect.element(trigger(screen)).toHaveFocus();
		}
		expect(chipLabels()).toEqual(["Cherry", "Banana"]);
		expect(create).toHaveBeenCalledOnce();
	});

	it("closes with Enter after a click on the row that the arrow keys are on", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}");
		await expect.poll(() => highlighted(screen)).toBe("Apple");
		await screen.getByRole("option", { name: "Apple" }).click();
		await userEvent.keyboard("{Enter}");
		await expect.element(trigger(screen)).toHaveFocus();
		expect(chipLabels()).toEqual(["Apple"]);
	});

	it("closes after a tap with the Enter of a keyboard that is still composing the word", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await userEvent.keyboard("a");
		await screen.getByRole("option", { name: "Banana" }).click();
		const input = searchInput(screen).element();
		input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "a" }));
		pressPhoneEnter(input);
		await expect.element(trigger(screen)).toHaveFocus();
		expect(chipLabels()).toEqual(["Banana"]);
	});

	it("adds a name typed ahead of the options with the Enter of a keyboard that is still composing it", async () => {
		const find = async () => [{ id: "red-apple", label: "Red apple" }];
		const screen = await render(<Field options={[]} loading find={find} />);
		await openMenu(screen);
		await userEvent.keyboard("red apple");
		pressPhoneEnter(searchInput(screen).element());
		await expect.poll(chipLabels).toEqual(["red-apple"]);
	});

	it("leaves Enter to an input method until the word it composes is in the search", async () => {
		const compose = (text: string) =>
			cdp().send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		const pressEnter = async () => {
			const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
			await cdp().send("Input.dispatchKeyEvent", { type: "keyDown", ...enter, text: "\r" });
			await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
		};
		const find = vi.fn(async () => [{ id: "red-apple", label: "Red apple" }]);
		const screen = await render(<Field options={[]} loading find={find} />);
		await openMenu(screen);
		await userEvent.keyboard("red ");
		await compose("apple");
		await pressEnter();
		await expect.element(searchInput(screen)).toHaveValue("red apple");
		expect(find).not.toHaveBeenCalled();

		await cdp().send("Input.insertText", { text: "apple" });
		await pressEnter();
		await expect.poll(chipLabels).toEqual(["red-apple"]);

		await screen.rerender(<Field key="loaded" />);
		await openMenu(screen);
		await userEvent.keyboard("b");
		await expect.poll(() => highlighted(screen)).toBe("Banana");
		await compose("lueberry");
		await pressEnter();
		await expect.element(searchInput(screen)).toHaveValue("blueberry");
		expect(chipLabels()).toEqual([]);
	});

	it("does one thing with an Enter that's held down", async () => {
		const onOpen = vi.fn();
		const screen = await render(<Field onOpen={onOpen} />);
		await openMenu(screen);
		await userEvent.keyboard("{ArrowDown}{Enter>4/}");
		expect(chipLabels()).toEqual(["Apple"]);

		await screen.getByRole("option", { name: "Cherry" }).click();
		await userEvent.keyboard("{Enter}");
		await expect.element(trigger(screen)).toHaveFocus();
		const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
		await cdp().send("Input.dispatchKeyEvent", {
			type: "keyDown",
			...enter,
			text: "\r",
			autoRepeat: true,
		});
		await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
		expect(onOpen).toHaveBeenCalledOnce();
		expect(chipLabels()).toEqual(["Apple", "Cherry"]);
	});

	it("picks the row that the arrow keys reach after a click", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await userEvent.keyboard("a");
		await screen.getByRole("option", { name: "Apple" }).click();
		await userEvent.keyboard("{ArrowDown}{Enter}");
		await expect.poll(chipLabels).toEqual(["Apple", "Banana"]);
	});

	it("leads with the group that has the best match, and shows a child's parent", async () => {
		const screen = await render(
			<Field
				groups={[
					{ id: "places", label: "Places" },
					{ id: "tags", label: "Tags" },
				]}
				options={[
					{ id: "france", label: "France", group: "places" },
					{ id: "lyonnais", label: "Vieux Lyon", group: "places", depth: 1, parent: "France" },
					{ id: "lyon", label: "Lyon", group: "tags" },
				]}
			/>,
		);
		await openMenu(screen);
		expect(optionLabels()).toEqual(["France", "Vieux Lyon", "Lyon"]);
		await userEvent.keyboard("lyon");
		await expect.poll(optionLabels).toEqual(["Lyon", "Vieux Lyon · France"]);
		await expect
			.element(screen.getByRole("group", { name: "Places" }).getByRole("option"))
			.toHaveTextContent("Vieux Lyon");
	});

	describe("with several groups", () => {
		const PLACES: TokenOption[] = [
			{ id: "france", label: "France", group: "places" },
			{ id: "lyon", label: "Lyon", group: "places" },
			{ id: "cheese", label: "Cheese", group: "tags" },
			{ id: "silk", label: "Lyon", group: "tags" },
		];
		const props = {
			options: PLACES,
			groups: [
				{ id: "places", label: "Places" },
				{ id: "tags", label: "Tags" },
			],
		};
		const shown = (screen: Screen) =>
			screen
				.getByRole("radiogroup", { name: "Filter Fruit" })
				.getByRole("radio", { checked: true });
		const show = (screen: Screen, name: string) => screen.getByRole("radio", { name }).click();
		const createIn = (id: string, create: TokenCreate["create"]): TokenCreate => ({
			id,
			plan: (name) => ({ label: `Create “${name}” in ${id}`, names: [name] }),
			create,
		});

		it("shows one of them, and all of them again the next time", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await expect.element(shown(screen)).toHaveTextContent("All");

			await show(screen, "Tags");
			expect(optionLabels()).toEqual(["Cheese", "Lyon"]);
			await expect.element(searchInput(screen)).toHaveFocus();
			await userEvent.keyboard("lyon{Enter}");
			await expect.poll(chipLabels).toEqual(["Lyon"]);
			await expect.element(shown(screen)).toHaveTextContent("Tags");

			await userEvent.keyboard("{Escape}");
			await openMenu(screen);
			await expect.element(shown(screen)).toHaveTextContent("All");
			expect(optionLabels()).toHaveLength(PLACES.length);
		});

		it.each([
			["ltr", "{ArrowRight}", "{ArrowLeft}"],
			["rtl", "{ArrowLeft}", "{ArrowRight}"],
		] as const)(
			"moves along them with the arrow keys until something is typed, in %s",
			async (dir, next, previous) => {
				const screen = await render(<Field {...props} dir={dir} />);
				await openMenu(screen);
				await userEvent.keyboard(previous);
				await expect.element(shown(screen)).toHaveTextContent("All");
				await userEvent.keyboard(`${next}${next}`);
				await expect.element(shown(screen)).toHaveTextContent("Tags");
				await expect.element(screen.getByText("Showing Tags")).toBeInTheDocument();
				await userEvent.keyboard(next);
				await expect.element(shown(screen)).toHaveTextContent("Tags");
				expect(optionLabels()).toEqual(["Cheese", "Lyon"]);

				await userEvent.keyboard(`ly${previous}`);
				await expect.element(shown(screen)).toHaveTextContent("Tags");
				const input = searchInput(screen).element() as HTMLInputElement;
				expect(input.selectionStart).toBe(1);
			},
		);

		it("highlights the first match of the one it changes to", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await userEvent.keyboard("ly");
			await expect.poll(optionLabels).toEqual(["Lyon", "Lyon"]);
			await show(screen, "Tags");
			await expect.poll(optionLabels).toEqual(["Lyon"]);
			await expect.element(searchInput(screen)).toHaveAttribute("aria-activedescendant");
			await userEvent.keyboard("{Enter}");
			await expect.poll(chipLabels).toEqual(["Lyon"]);
			await show(screen, "All");
			const group = screen.getByRole("group", { name: "Tags" });
			await expect
				.element(group.getByRole("option", { name: "Lyon" }))
				.toHaveAttribute("aria-selected", "true");
		});

		it("closes with Enter after a click, also when another one shows since", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await show(screen, "Tags");
			await userEvent.keyboard("ly");
			await screen.getByRole("option", { name: "Lyon" }).click();
			await show(screen, "Places");
			await expect.element(screen.getByRole("option", { name: "Lyon" })).toBeVisible();
			await userEvent.keyboard("{Enter}");
			await expect.element(trigger(screen)).toHaveFocus();
			expect(chipLabels()).toEqual(["Lyon"]);
		});

		it("gives the search what's typed on the filter", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await userEvent.keyboard("{Shift>}{Tab}{/Shift}{ArrowRight}");
			await expect.element(screen.getByRole("radio", { name: "Places" })).toHaveFocus();
			await userEvent.keyboard("fr");
			await expect.element(searchInput(screen)).toHaveFocus();
			await expect.element(searchInput(screen)).toHaveValue("fr");
			expect(optionLabels()).toEqual(["France"]);
		});

		it("starts a new search with what's typed on the filter after a click", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await userEvent.keyboard("ly{Shift>}{Tab}{/Shift}");
			await screen.getByRole("option", { name: "Lyon" }).first().click();
			await expect.element(screen.getByRole("radio", { name: "All" })).toHaveFocus();
			await userEvent.keyboard("fr");
			await expect.element(searchInput(screen)).toHaveValue("fr");
		});

		it("goes down from the filter to the first match", async () => {
			const create = [createIn("tags", async () => {}), createIn("places", async () => {})];
			const screen = await render(<Field {...props} create={create} />);
			await openMenu(screen);
			await userEvent.keyboard("ly{Shift>}{Tab}{/Shift}{ArrowRight}");
			await expect.poll(optionLabels).toEqual(["Lyon", "Create “ly” in places"]);
			await userEvent.keyboard("{ArrowDown}");
			await expect.element(searchInput(screen)).toHaveFocus();
			await expect.poll(() => highlighted(screen)).toBe("Lyon");

			await userEvent.keyboard(`{${MOD}>}a{/${MOD}}{Backspace}`);
			await expect.poll(optionLabels).toEqual(["France", "Lyon"]);
			await userEvent.keyboard("{Shift>}{Tab}{/Shift}{ArrowDown}");
			await expect.poll(() => highlighted(screen)).toBe("France");
		});

		it("closes from the filter with one Escape", async () => {
			const screen = await render(<Field {...props} />);
			await openMenu(screen);
			await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
			await expect.element(shown(screen)).toHaveFocus();
			await userEvent.keyboard("{Escape}");
			await expect.element(trigger(screen)).toHaveFocus();
			await expect.element(screen.getByRole("dialog", { name: "Fruit" })).not.toBeInTheDocument();
		});

		it("lists one that's called create", async () => {
			const groups = [{ id: "create", label: "Create" }, ...props.groups];
			const options = [{ id: "clay", label: "Clay", group: "create" }, ...PLACES];
			const screen = await render(<Field {...props} groups={groups} options={options} />);
			await openMenu(screen);
			expect(optionLabels()).toEqual(["Clay", "France", "Lyon", "Cheese", "Lyon"]);
		});

		it("creates in the one it shows, or in the first place there is", async () => {
			const created: string[] = [];
			const into = (id: string) => createIn(id, (name) => void created.push(`${id}: ${name}`));
			const screen = await render(<Field {...props} create={[into("tags"), into("places")]} />);
			await openMenu(screen);
			await userEvent.keyboard("Paris");
			await expect.poll(optionLabels).toEqual(["Create “Paris” in tags"]);
			await userEvent.keyboard("{Enter}");
			await show(screen, "Places");
			await userEvent.keyboard("Rome");
			await expect.poll(optionLabels).toEqual(["Create “Rome” in places"]);
			await userEvent.keyboard("{Enter}");
			await expect.poll(() => created).toEqual(["tags: Paris", "places: Rome"]);

			await screen.rerender(<Field {...props} create={[into("tags")]} />);
			await userEvent.keyboard("Oslo");
			await expect.element(screen.getByText("No matches").first()).toBeInTheDocument();
			expect(optionLabels()).toEqual([]);
		});

		it("creates a name in each of them while the first is on its way", async () => {
			const created: string[] = [];
			const into = (id: string) =>
				createIn(id, async (name) => {
					created.push(`${id}: ${name}`);
					await answer.promise;
				});
			const answer = Promise.withResolvers<void>();
			const screen = await render(<Field {...props} create={[into("tags"), into("places")]} />);
			await openMenu(screen);
			await show(screen, "Tags");
			await userEvent.keyboard("Paris{Enter}Paris");
			await expect.element(searchInput(screen)).toHaveValue("Paris");
			expect(optionLabels()).toEqual([]);
			await show(screen, "Places");
			await expect.poll(optionLabels).toEqual(["Create “Paris” in places"]);
			await userEvent.keyboard("{Enter}");
			answer.resolve();
			await expect.poll(() => created).toEqual(["tags: Paris", "places: Paris"]);
		});

		it("brings a name that couldn't be created back where it was going", async () => {
			const failure = Promise.withResolvers<void>();
			const create = [createIn("tags", async () => {}), createIn("places", () => failure.promise)];
			const screen = await render(<Field {...props} create={create} />);
			await openMenu(screen);
			await show(screen, "Places");
			await userEvent.keyboard("Rome{Enter}");
			await show(screen, "Tags");
			failure.reject(new Error("No room"));
			await expect.element(searchInput(screen)).toHaveValue("Rome");
			await expect.element(shown(screen)).toHaveTextContent("Places");
			await expect.poll(optionLabels).toEqual(["Create “Rome” in places"]);
		});

		it("looks a name typed ahead of the options up where it was typed", async () => {
			const answer = Promise.withResolvers<readonly TokenOption[]>();
			const screen = await render(
				<Field {...props} options={[]} loading find={() => answer.promise} />,
			);
			await openMenu(screen);
			await show(screen, "Tags");
			await userEvent.keyboard("Lyon{Enter}");
			await show(screen, "Places");
			answer.resolve(PLACES);
			await expect
				.poll(() => document.querySelector<HTMLElement>("[data-token-id]")?.dataset.tokenId)
				.toBe("silk");
		});

		it("brings a name that fits several options back where it was typed", async () => {
			const answer = Promise.withResolvers<readonly TokenOption[]>();
			const options = [...PLACES, { id: "blue", label: "Lyon blue", group: "tags" }];
			const field = { ...props, create: [createIn("places", async () => {})] };
			const screen = await render(
				<Field {...field} options={[]} loading find={() => answer.promise} />,
			);
			await openMenu(screen);
			await show(screen, "Tags");
			await userEvent.keyboard("lyo{Enter}");
			await show(screen, "Places");
			await screen.rerender(<Field {...field} options={options} />);
			answer.resolve(options);
			await expect.element(searchInput(screen)).toHaveValue("lyo");
			await expect.element(shown(screen)).toHaveTextContent("Tags");
			expect(optionLabels()).toEqual(["Lyon", "Lyon blue"]);
		});
	});

	it("creates a value from the search and keeps the focus there", async () => {
		const create = vi.fn(async (_name: string) => {});
		const screen = await render(<Field create={creating(create)} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian");
		await expect.poll(optionLabels).toEqual(["Create “Durian”"]);
		await userEvent.keyboard("{Enter}");
		await expect.element(searchInput(screen)).toHaveValue("");
		expect(create.mock.calls.map(([name]) => name)).toEqual(["Durian"]);
		await expect.element(searchInput(screen)).toHaveFocus();
	});

	it("doesn't add another value when Enter follows a create", async () => {
		const screen = await render(<Field create={creating(async () => {})} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian{Enter}");
		await expect.poll(optionLabels).toHaveLength(FRUIT.length);
		await userEvent.keyboard("{Enter}");
		expect(chipLabels()).toEqual([]);
	});

	it("brings the name back and says why when creating fails, and Enter tries again", async () => {
		const create = vi
			.fn<(query: string) => Promise<void>>()
			.mockRejectedValueOnce(new Error("That slug is taken."))
			.mockResolvedValueOnce();
		const screen = await render(<Field create={creating(create)} />);
		await openMenu(screen);
		await userEvent.keyboard("ban{ArrowUp}{Enter}");
		await expect.element(screen.getByRole("alert")).toHaveTextContent("That slug is taken.");
		await expect.element(searchInput(screen)).toHaveValue("ban");
		await expect.poll(() => highlighted(screen)).toBe("Create “ban”");
		await userEvent.keyboard("{Enter}");
		await expect.element(searchInput(screen)).toHaveValue("");
		expect(create).toHaveBeenCalledTimes(2);
		expect(screen.getByRole("alert").query()).toBeNull();
	});

	it("adds the value with Enter when it arrives after its create failed", async () => {
		const create = creating(vi.fn().mockRejectedValue(new Error("No answer.")));
		const plan: TokenCreate["plan"] = (name, options) =>
			options.some(({ label }) => label === name) ? null : { names: [name] };
		const props = { create: create.map((place) => ({ ...place, plan })) };
		const screen = await render(<Field {...props} />);
		await openMenu(screen);
		await userEvent.keyboard("Banana split{Enter}");
		await expect.poll(() => highlighted(screen)).toBe("Create “Banana split”");

		const split = { id: "split", label: "Banana split" };
		await screen.rerender(<Field {...props} options={[...FRUIT, split]} />);
		await expect.poll(() => highlighted(screen)).toBe("Banana split");
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana split"]);
	});

	it("picks nobody with Enter when the search fails under the row that creates", async () => {
		const search = { query: "ban", onQueryChange: () => {}, onRetry: () => {} };
		const create = creating(vi.fn());
		const field = (status: "idle" | "error") => (
			<Field create={create} search={{ ...search, status }} options={[FRUIT[2]!]} />
		);
		const screen = await render(field("idle"));
		await openMenu(screen);
		await userEvent.keyboard("{ArrowUp}");
		await expect.poll(() => highlighted(screen)).toBe("Create “ban”");
		await screen.rerender(field("error"));
		await expect.poll(optionLabels).toEqual(["Banana"]);
		await userEvent.keyboard("{Enter}");
		expect(chipLabels()).toEqual([]);
	});

	it("shows a failed create in a toast once the menu is closed", async () => {
		let fail = (_error: Error) => {};
		const create = creating(
			() =>
				new Promise((_, reject) => {
					fail = reject;
				}),
		);
		const screen = await render(<Field create={create} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian{Enter}{Escape}");
		await expect.element(trigger(screen)).toHaveFocus();
		fail(new TypeError("Load failed"));
		await expect.element(screen.getByText("Couldn’t add “Durian”")).toBeVisible();
		await expect.element(screen.getByText("Check your connection.")).toBeVisible();
	});

	it("says so in a toast when a create fails after the control is gone or only to read", async () => {
		const fail: ((error: Error) => void)[] = [];
		const create = creating(() => new Promise((_, reject) => fail.push(reject)));
		const screen = await render(<Field create={create} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian{Enter}");
		await screen.rerender(<Field create={create} readOnly />);
		fail[0]!(new Error("That slug is taken."));
		await expect.element(screen.getByText("Couldn’t add “Durian”")).toBeVisible();
	});

	it("adds a name typed ahead of the options after the control is gone, and asks before the tab closes until then", async () => {
		const tabAsks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
		const answer = Promise.withResolvers<readonly TokenOption[]>();
		const find = () => answer.promise;
		const screen = await render(<Field options={[]} loading find={find} />);
		await openMenu(screen);
		await userEvent.keyboard("banana{Enter}");
		await expect.poll(chipLabels).toEqual(["banana"]);
		await screen.rerender(<Field readOnly />);
		expect(chipLabels()).toEqual([]);
		expect(tabAsks()).toBe(true);
		answer.resolve(FRUIT);
		await expect.poll(chipLabels).toEqual(["Banana"]);
		await expect.poll(tabAsks).toBe(false);
	});

	it("ignores the second click of a double click on a create row", async () => {
		const create = vi.fn(async () => {});
		const screen = await render(<Field create={creating(create)} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian");
		await screen.getByRole("option", { name: "Create “Durian”" }).dblClick();
		await expect.poll(optionLabels).toHaveLength(FRUIT.length);
		expect(create).toHaveBeenCalledOnce();
		expect(chipLabels()).toEqual([]);
	});

	it("turns pasted lines into one list to create", async () => {
		const create = vi.fn(async (_name: string) => {});
		const screen = await render(<Field create={creating(create)} />);
		await openMenu(screen);
		const data = new DataTransfer();
		data.setData("text", "Durian\r\nFig\nGrape\n");
		searchInput(screen)
			.element()
			.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
		await expect.element(searchInput(screen)).toHaveValue("Durian, Fig, Grape");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() =>
			expect(create.mock.calls.map(([name]) => name)).toEqual(["Durian, Fig, Grape"]),
		);
	});

	it("closes before it opens a form, and chooses what the form creates", async () => {
		let expanded: string | null | undefined;
		const openForm = vi.fn(async (_name: string) => {
			expanded = document.querySelector("[data-token-stop]")?.getAttribute("aria-expanded");
			return "cherry";
		});
		const form: TokenForm = {
			id: "fruit",
			plan: (name) => ({ label: `Create “${name}”`, names: [name] }),
			openForm,
		};
		const screen = await render(<Field create={[form]} />);
		await openMenu(screen);
		await userEvent.keyboard("Durian{Enter}");
		await vi.waitFor(() => expect(openForm).toHaveBeenCalledExactlyOnceWith("Durian"));
		expect(expanded).toBe("false");
		await expect.poll(chipLabels).toEqual(["Cherry"]);
	});

	it("answers from the rows it has while the server searches, and offers a failed search again", async () => {
		const onRetry = vi.fn();
		const onQueryChange = vi.fn();
		const [create] = creating(vi.fn()) as [TokenCreate];
		const search = { query: "ban", onQueryChange, onRetry };
		const screen = await render(<Field />);
		await openMenu(screen);
		await screen.rerender(<Field create={[create]} search={{ ...search, status: "loading" }} />);
		await expect.poll(optionLabels).toEqual(["Banana"]);

		// Nothing here matches yet, so Enter has nothing to pick and must not close the menu.
		await screen.rerender(
			<Field create={[create]} search={{ ...search, query: "zzz", status: "loading" }} />,
		);
		await expect.poll(optionLabels).toEqual([]);
		await userEvent.keyboard("{Enter}");
		await expect.element(searchInput(screen)).toHaveFocus();

		await screen.rerender(<Field create={[create]} search={{ ...search, status: "error" }} />);
		await screen.getByRole("button", { name: "Retry" }).click();
		expect(onRetry).toHaveBeenCalledOnce();
		expect(optionLabels()).toEqual(["Banana"]);
	});

	it("asks to narrow a list cut at 100 rows", async () => {
		const options = Array.from({ length: 130 }, (_, index) => ({
			id: `fruit-${index}`,
			label: `Fruit ${index}`,
		}));
		const screen = await render(<Field options={options} />);
		await openMenu(screen);
		expect(optionLabels()).toHaveLength(100);
		await expect.element(screen.getByText("Type to find more")).toBeVisible();
		await userEvent.keyboard("Fruit 1");
		await expect.poll(optionLabels).toHaveLength(41);
		expect(screen.getByText("Keep typing to narrow the list").query()).toBeNull();
		await userEvent.keyboard("{Backspace}{Backspace}");
		await expect.element(screen.getByText("Keep typing to narrow the list")).toBeVisible();
	});

	it("shows every group when the list is cut, however many rows the ones before it have", async () => {
		const rows = (group: string, count: number) =>
			Array.from({ length: count }, (_, index) => ({
				id: `${group}-${index}`,
				label: `${group} ${index}`,
				group,
			}));
		const groups = ["Trees", "Herbs", "Nuts"].map((label) => ({ id: label, label }));
		const screen = await render(
			<Field
				groups={groups}
				options={[...rows("Trees", 130), ...rows("Herbs", 90), ...rows("Nuts", 4)]}
			/>,
		);
		await openMenu(screen);
		const shown = groups.map(
			({ id }) => optionLabels().filter((label) => label?.startsWith(id)).length,
		);
		expect(shown).toEqual([48, 48, 4]);
	});

	it("tells its owner each time it opens, and keeps the focus as the options arrive", async () => {
		const onOpen = vi.fn();
		const screen = await render(<Field options={[]} loading onOpen={onOpen} />);
		await trigger(screen).click();
		await expect.element(searchInput(screen)).toHaveFocus();
		await userEvent.keyboard("ban");
		await screen.rerender(<Field onOpen={onOpen} />);
		await expect.poll(optionLabels).toEqual(["Banana"]);
		await userEvent.keyboard("{Enter}");
		await expect.poll(chipLabels).toEqual(["Banana"]);
		await userEvent.keyboard("{Escape}");
		await openMenu(screen);
		expect(onOpen).toHaveBeenCalledTimes(2);
	});

	it("is one Tab stop, with the arrow keys moving between the chips and the add button", async () => {
		const screen = await render(<Field chosen={["apple", "banana"]} />);
		await screen.getByRole("textbox", { name: "Before" }).click();
		await userEvent.tab();
		expect(focused()).toBe("Add fruit");
		await userEvent.keyboard("{ArrowLeft}");
		expect(focused()).toBe("Remove Banana");
		await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
		expect(focused()).toBe("Remove Apple");
		await userEvent.tab();
		expect(focused()).toBe("After");
		await userEvent.tab({ shift: true });
		expect(focused()).toBe("Add fruit");
		await userEvent.keyboard("{Home}");
		expect(focused()).toBe("Remove Apple");
		await userEvent.tab({ shift: true });
		expect(focused()).toBe("Before");
	});

	it("mirrors the arrow keys with its own direction", async () => {
		const screen = await render(<Field chosen={["apple", "banana"]} dir="rtl" />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard("{ArrowRight}");
		expect(focused()).toBe("Remove Banana");
		await userEvent.keyboard("{ArrowLeft}");
		expect(focused()).toBe("Add fruit");
	});

	it("moves the focus to a neighbour as chips are removed, and never to the page", async () => {
		const screen = await render(<Field chosen={["apple", "banana", "cherry"]} />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard("{Home}{Delete}");
		await expect.poll(focused).toBe("Remove Banana");
		await userEvent.keyboard("{ArrowRight}{Backspace}");
		await expect.poll(focused).toBe("Remove Banana");
		await screen.getByRole("button", { name: "Remove Banana" }).click();
		await expect.poll(focused).toBe("Add fruit");
		expect(chipLabels()).toEqual([]);
	});

	it.each(["Delete", "Enter"])("removes one chip while %s is held down", async (key) => {
		const screen = await render(<Field chosen={["apple", "banana", "cherry"]} />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard(`{Home}{${key}>4/}`);
		await expect.poll(focused).toBe("Remove Banana");
		expect(chipLabels()).toEqual(["Banana", "Cherry"]);
	});

	it("gives the focus back to the add button on Escape, and Backspace removes the last chip", async () => {
		const screen = await render(<Field chosen={["apple", "banana"]} />);
		await openMenu(screen);
		await userEvent.keyboard("x{Backspace}");
		expect(chipLabels()).toEqual(["Apple", "Banana"]);
		await userEvent.keyboard("{Backspace}");
		await expect.poll(chipLabels).toEqual(["Apple"]);
		await userEvent.keyboard("{Escape}");
		await expect.element(trigger(screen)).toHaveFocus();
		expect(document.querySelector("[role=listbox]")).toBeNull();
	});

	it("announces what was added and removed", async () => {
		const screen = await render(<Field chosen={["apple"]} />);
		await openMenu(screen);
		await screen.getByRole("option", { name: "Banana" }).click();
		await expect.element(screen.getByText("Added Banana")).toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
		await screen.getByRole("button", { name: "Remove Apple" }).click();
		await expect.element(screen.getByText("Removed Apple")).toBeInTheDocument();
	});

	it("reorders with the keyboard, keeping the focus on the moved chip", async () => {
		const screen = await render(<Field chosen={["apple", "banana", "cherry"]} sortable />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard("{Home}");
		expect(focused()).toBe("Reorder Apple");
		await userEvent.keyboard("[Space]");
		await expect.element(screen.getByText("Picked up Apple, position 1 of 3")).toBeInTheDocument();
		// dnd-kit starts listening for the arrow keys a task after the pick-up.
		await new Promise((resolve) => setTimeout(resolve));
		await userEvent.keyboard("{ArrowRight}");
		await expect.element(screen.getByText("Apple is over position 2 of 3")).toBeInTheDocument();
		await userEvent.keyboard("[Space]");
		await expect.poll(chipLabels).toEqual(["Banana", "Apple", "Cherry"]);
		await expect.poll(focused).toBe("Reorder Apple");
		await userEvent.keyboard("{ArrowRight}{Delete}");
		await expect.poll(chipLabels).toEqual(["Banana", "Apple"]);
		await expect.poll(focused).toBe("Reorder Apple");
	});

	it("says which keys move and remove a chip", async () => {
		const screen = await render(<Field chosen={["apple", "banana"]} sortable />);
		await expect
			.element(screen.getByRole("button", { name: "Reorder Apple" }))
			.toHaveAccessibleDescription(
				"Press Space to pick it up, then the arrow keys to move it. Press Delete to remove it.",
			);
	});

	it("names the list of options", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await expect.element(screen.getByRole("listbox", { name: "Fruit" })).toBeVisible();
	});

	it("takes back a removal in its place, and makes it again, without touching other typing", async () => {
		const screen = await render(<Field chosen={["apple", "banana", "cherry"]} />);
		const before = screen.getByRole("textbox", { name: "Before" });
		await before.click();
		await userEvent.keyboard("words");
		await screen.getByRole("button", { name: "Remove Banana" }).click();
		await expect.poll(focused).toBe("Remove Cherry");

		await userEvent.keyboard(UNDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);
		await expect.element(screen.getByText("Added Banana")).toBeInTheDocument();
		await userEvent.keyboard(REDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Cherry"]);
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);
		await userEvent.keyboard("{Control>}y{/Control}");
		await expect.poll(chipLabels).toEqual(["Apple", "Cherry"]);
		await userEvent.keyboard(`${UNDO}${UNDO}${UNDO}`);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);
		await expect.element(before).toHaveValue("words");
	});

	it("takes back a pick from the empty search, and leaves text in it to the browser", async () => {
		const screen = await render(<Field />);
		await openMenu(screen);
		await screen.getByRole("option", { name: "Apple" }).click();
		await userEvent.keyboard("ban{Enter}");
		await expect.poll(chipLabels).toEqual(["Apple", "Banana"]);
		await userEvent.keyboard("ch");
		await userEvent.keyboard(UNDO);
		expect(chipLabels()).toEqual(["Apple", "Banana"]);

		await searchInput(screen).clear();
		await userEvent.keyboard(UNDO);
		await expect.poll(chipLabels).toEqual(["Apple"]);
		await userEvent.keyboard(UNDO);
		await expect.poll(chipLabels).toEqual([]);
		await expect.element(searchInput(screen)).toHaveFocus();
	});

	it("takes back only its own change after someone else's", async () => {
		const tokensOf = (...chosen: string[]) =>
			chosen.map((id) => FRUIT.find((option) => option.id === id)!);
		const onChange = vi.fn();
		const props = { sortable: true, onChange };
		const screen = await render(<Field {...props} tokens={tokensOf("apple", "banana")} />);
		await screen.getByRole("button", { name: "Remove Banana" }).click();
		await screen.rerender(<Field {...props} tokens={tokensOf("apple")} />);
		await screen.rerender(<Field {...props} tokens={tokensOf("cherry", "apple", "acai")} />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard(UNDO);
		expect(onChange).toHaveBeenLastCalledWith(["cherry", "apple", "banana", "acai"]);
	});

	it("leaves an automatic value as it is when others were chosen elsewhere", async () => {
		let setIds!: (ids: string[]) => void;
		function Owned() {
			const [ids, set] = React.useState<string[]>([]);
			setIds = set;
			const apple = { ...FRUIT[0]!, note: "Automatic" };
			return (
				<Field
					tokens={ids.map((id) => FRUIT.find((option) => option.id === id)!)}
					automatic={ids.length === 0 ? [apple] : []}
					onChange={set}
				/>
			);
		}
		const screen = await render(<Owned />);
		await openMenu(screen);
		await screen.getByRole("option", { name: "Banana" }).click();
		await expect.poll(chipLabels).toEqual(["Apple", "Banana"]);
		await userEvent.keyboard("{Escape}");
		await expect.element(trigger(screen)).toHaveFocus();

		setIds(["apple", "banana", "cherry"]);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);
		await userEvent.keyboard(UNDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Cherry"]);
		await userEvent.keyboard(REDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);

		// With nobody else left, the first one chosen takes it along again.
		setIds(["apple", "banana"]);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana"]);
		await userEvent.keyboard(UNDO);
		await expect.element(screen.getByText("Automatic")).toBeInTheDocument();
		expect(chipLabels()).toEqual(["Apple"]);
		await userEvent.keyboard(REDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana"]);

		// Chosen elsewhere, it replaced the automatic one, which stays away.
		await userEvent.keyboard(UNDO);
		await expect.element(screen.getByText("Automatic")).toBeInTheDocument();
		setIds(["cherry"]);
		await expect.poll(chipLabels).toEqual(["Cherry"]);
		await userEvent.keyboard(REDO);
		await expect.poll(chipLabels).toEqual(["Cherry", "Banana"]);
	});

	it("has nothing to take back after a change that didn't last", async () => {
		const onChange = vi.fn();
		const tokens = FRUIT.slice(0, 2);
		const screen = await render(<Field tokens={tokens} onChange={onChange} />);
		await screen.getByRole("button", { name: "Remove Apple" }).click();
		await screen.rerender(<Field tokens={tokens.slice(1)} onChange={onChange} />);
		await screen.rerender(<Field tokens={tokens} onChange={onChange} />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard(UNDO);
		expect(onChange).toHaveBeenCalledOnce();
	});

	it("takes back a move", async () => {
		const screen = await render(<Field chosen={["apple", "banana", "cherry"]} sortable />);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard("{Home}[Space]");
		// dnd-kit starts listening for the arrow keys a task after the pick-up.
		await new Promise((resolve) => setTimeout(resolve));
		await userEvent.keyboard("{ArrowRight}");
		await expect.element(screen.getByText("Apple is over position 2 of 3")).toBeInTheDocument();
		await userEvent.keyboard("[Space]");
		await expect.poll(chipLabels).toEqual(["Banana", "Apple", "Cherry"]);
		await expect.poll(focused).toBe("Reorder Apple");
		await userEvent.keyboard(UNDO);
		await expect.poll(chipLabels).toEqual(["Apple", "Banana", "Cherry"]);
		await expect.element(screen.getByText("Moved Apple to position 1 of 3")).toBeInTheDocument();
	});

	it("shows an automatic value that can be reached but not removed", async () => {
		const screen = await render(
			<Field automatic={[{ id: "seed", label: "Seed", note: "Added automatically." }]} />,
		);
		(trigger(screen).element() as HTMLElement).focus();
		await userEvent.keyboard("{ArrowLeft}");
		await expect
			.element(screen.getByRole("tooltip").or(screen.getByText("Added automatically.")).first())
			.toBeInTheDocument();
		await userEvent.keyboard("{Delete}");
		expect(chipLabels()).toEqual(["Seed"]);
		expect(screen.getByRole("button", { name: "Remove Seed" }).query()).toBeNull();
	});

	it("calls chips with the same label by their groups, or by their slugs within one", async () => {
		const groups = ["Places", "Tags"].map((label) => ({ id: label, label }));
		const tokens = [
			{ id: "a", label: "Paris", slug: "paris", group: "Places" },
			{ id: "b", label: "Paris", slug: "paris", group: "Tags" },
			{ id: "c", label: "Rome", slug: "rome", group: "Places" },
			{ id: "d", label: "Rome", slug: "rome-1", group: "Places" },
			{ id: "e", label: "Oslo", slug: "oslo", group: "Places" },
		];
		await render(<Field tokens={tokens} groups={groups} />);
		const names = Array.from(document.querySelectorAll("[aria-label^=Remove]"), (button) =>
			button.getAttribute("aria-label")!.slice("Remove ".length),
		);
		expect(names).toEqual([
			"Paris (Places)",
			"Paris (Tags)",
			"Rome (rome)",
			"Rome (rome-1)",
			"Oslo",
		]);
	});

	it("is only text for someone who can't change it", async () => {
		const screen = await render(<Field chosen={["apple"]} readOnly />);
		await expect.element(screen.getByText("Apple")).toBeVisible();
		expect(document.querySelectorAll("[aria-label=Fruit] :is(button, [tabindex])")).toHaveLength(0);
		await screen.rerender(<Field key="none" readOnly />);
		expect(screen.getByText("Add fruit").query()).toBeNull();
	});
});
