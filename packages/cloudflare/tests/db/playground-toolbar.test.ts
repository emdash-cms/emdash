import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderPlaygroundToolbar } from "../../src/db/playground-toolbar.js";

const BASE_CONFIG = {
	createdAt: "2026-03-16T12:00:00.000Z",
	ttl: 3600,
	editMode: false,
};

describe("renderPlaygroundToolbar", () => {
	it("renders HTML with data attributes", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);

		expect(html).toContain('id="emdash-playground-toolbar"');
		expect(html).toContain('data-created-at="2026-03-16T12:00:00.000Z"');
		expect(html).toContain('data-ttl="3600"');
	});

	it("renders the playground badge", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);
		expect(html).toContain("Playground");
	});

	it("renders the deploy CTA link", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);
		expect(html).toContain("Deploy your own");
		expect(html).toContain("github.com/emdash-cms/emdash");
	});

	it("renders reset and dismiss buttons", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);
		expect(html).toContain('id="ec-pg-reset"');
		expect(html).toContain('id="ec-pg-dismiss"');
		expect(html).toContain("/_playground/reset");
	});

	it("escapes HTML in data attributes", () => {
		const html = renderPlaygroundToolbar({
			...BASE_CONFIG,
			createdAt: '"<script>alert(1)</script>',
		});

		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).not.toContain('data-created-at="<script>');
	});

	it("includes countdown script", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);
		expect(html).toContain("<script>");
		expect(html).toContain("getRemaining");
		expect(html).toContain("formatRemaining");
	});

	it("renders edit toggle unchecked when editMode is false", () => {
		const html = renderPlaygroundToolbar({ ...BASE_CONFIG, editMode: false });
		expect(html).toContain('id="ec-pg-edit-toggle"');
		expect(html).toContain('data-edit-mode="false"');
		expect(html).not.toContain('id="ec-pg-edit-toggle" checked');
	});

	it("renders edit toggle checked when editMode is true", () => {
		const html = renderPlaygroundToolbar({ ...BASE_CONFIG, editMode: true });
		expect(html).toContain('data-edit-mode="true"');
		expect(html).toContain('id="ec-pg-edit-toggle" checked');
	});

	it("includes edit mode hover styles for data-emdash-ref elements", () => {
		const html = renderPlaygroundToolbar(BASE_CONFIG);
		expect(html).toContain("[data-emdash-ref]");
		expect(html).toContain('data-edit-mode="true"');
	});
});

interface FakeElement {
	disabled: boolean;
	className: string;
	textContent: string;
	classList: {
		add: (name: string) => void;
		remove: (name: string) => void;
		contains: (name: string) => boolean;
	};
	listeners: Map<string, () => void>;
	addEventListener: (type: string, listener: () => void) => void;
	getAttribute: (name: string) => string | null;
}

function createElement(attributes: Record<string, string> = {}): FakeElement {
	const classes = new Set<string>();
	const element: FakeElement = {
		disabled: false,
		className: "",
		textContent: "",
		classList: {
			add: (name) => classes.add(name),
			remove: (name) => classes.delete(name),
			contains: (name) => classes.has(name),
		},
		listeners: new Map(),
		addEventListener: (type, listener) => element.listeners.set(type, listener),
		getAttribute: (name) => attributes[name] ?? null,
	};
	return element;
}

function mountToolbar(fetchMock: ReturnType<typeof vi.fn>) {
	const elements = new Map<string, FakeElement>([
		[
			"emdash-playground-toolbar",
			createElement({ "data-created-at": new Date().toISOString(), "data-ttl": "3600" }),
		],
		["ec-pg-status", createElement()],
		["ec-pg-reset", createElement()],
		["ec-pg-dismiss", createElement()],
		["ec-pg-edit-toggle", createElement()],
	]);
	const location = { href: "https://playground.test/" };
	vi.stubGlobal("document", { getElementById: (id: string) => elements.get(id) ?? null });
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("location", location);

	const script = renderPlaygroundToolbar(BASE_CONFIG).match(/<script>([\s\S]*?)<\/script>/i)?.[1];
	expect(script).toBeDefined();
	// oxlint-disable-next-line typescript/no-implied-eval -- executes the rendered inline script in a controlled test environment
	new Function(script!)();

	const reset = elements.get("ec-pg-reset")!;
	return {
		reset,
		status: elements.get("ec-pg-status")!,
		location,
		click: reset.listeners.get("click")!,
	};
}

describe("playground toolbar reset", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("starts a new session only after the reset request succeeds", async () => {
		let resolveReset!: (response: Response) => void;
		const fetchMock = vi.fn().mockReturnValue(
			new Promise<Response>((resolve) => {
				resolveReset = resolve;
			}),
		);
		const { reset, location, click } = mountToolbar(fetchMock);

		click();

		expect(fetchMock).toHaveBeenCalledWith(
			"/_playground/reset",
			expect.objectContaining({ method: "POST", headers: { "X-EmDash-Request": "1" } }),
		);
		expect(reset.disabled).toBe(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(location.href).toBe("https://playground.test/");

		resolveReset(Response.json({ ok: true }));
		await vi.advanceTimersByTimeAsync(0);
		expect(location.href).toBe("/playground");
	});

	it.each([
		["the server rejects the reset", () => Promise.resolve(new Response(null, { status: 403 }))],
		["the reset request fails", () => Promise.reject(new TypeError("Failed to fetch"))],
	])("re-enables Reset and reports the failure when %s", async (_case, respond) => {
		const fetchMock = vi.fn().mockImplementation(respond);
		const { reset, status, location, click } = mountToolbar(fetchMock);

		click();
		await vi.advanceTimersByTimeAsync(0);

		expect(location.href).toBe("https://playground.test/");
		expect(reset.disabled).toBe(false);
		expect(reset.classList.contains("ec-pg-spinning")).toBe(false);
		expect(status.textContent).toBe("Reset failed");

		await vi.advanceTimersByTimeAsync(3000);
		expect(status.textContent).toBe("59m remaining");
	});
});
