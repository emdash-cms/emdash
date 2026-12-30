import { runInNewContext } from "node:vm";

import { permissionsForRole, Role, type RoleLevel } from "@emdash-cms/auth";
import { describe, expect, it, vi } from "vitest";

import {
	EDIT_PARAM,
	EDITOR_FLAG_KEY,
	TOOLBAR_BOOTSTRAP_SCRIPT,
	TOOLBAR_LABELS_KEY,
} from "../../../src/visual-editing/toolbar-bootstrap.js";

const PAGE_URL = "https://example.com/blog/hello";

interface FakeElement {
	id: string;
	textContent: string;
	removed: boolean;
	listeners: Map<string, () => void>;
}

function fakeElement(): FakeElement & Record<string, unknown> {
	const element = {
		id: "",
		textContent: "",
		title: "",
		disabled: false,
		removed: false,
		style: { cssText: "" },
		listeners: new Map<string, () => void>(),
		setAttribute() {},
		appendChild() {},
		addEventListener(type: string, listener: () => void) {
			element.listeners.set(type, listener);
		},
		remove() {
			element.removed = true;
		},
	};
	return element;
}

/** Mounts the bootstrap pill for a browser with the editor flag, clicks Edit, and answers `/auth/me` with `body`. */
async function clickEdit(body: unknown) {
	const storage = new Map([
		[EDITOR_FLAG_KEY, "1"],
		[TOOLBAR_LABELS_KEY, JSON.stringify({ editMode: "Edit", hideToolbar: "Hide" })],
	]);
	const elements: FakeElement[] = [];
	const location = { href: PAGE_URL };
	runInNewContext(TOOLBAR_BOOTSTRAP_SCRIPT, {
		localStorage: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key),
		},
		document: {
			getElementById: () => null,
			createElement: () => {
				const element = fakeElement();
				elements.push(element);
				return element;
			},
			body: { appendChild() {} },
		},
		fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => body }),
		location,
		URL,
	});

	elements.find((element) => element.textContent === "Edit")!.listeners.get("click")!();
	await new Promise((resolve) => setTimeout(resolve, 0));

	return {
		url: new URL(location.href),
		flag: storage.get(EDITOR_FLAG_KEY),
		pillRemoved: elements.find((element) => element.id === "emdash-toolbar-bootstrap")!.removed,
	};
}

describe("toolbar bootstrap Edit button", () => {
	it.each(Object.entries(Role))(
		"enters edit mode for %s only from Author up",
		async (_name, role: RoleLevel) => {
			const result = await clickEdit({
				data: { id: "user_1", role, permissions: permissionsForRole(role) },
			});

			if (role >= Role.AUTHOR) {
				expect(result.url.searchParams.get(EDIT_PARAM)).toBe("1");
				expect(result.flag).toBe("1");
				expect(result.pillRemoved).toBe(false);
			} else {
				expect(result.url.href).toBe(PAGE_URL);
				expect(result.flag).toBeUndefined();
				expect(result.pillRemoved).toBe(true);
			}
		},
	);
});
