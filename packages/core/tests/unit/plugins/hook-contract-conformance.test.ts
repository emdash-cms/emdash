import { describe, expect, it, vi } from "vitest";

import type { NestedFields } from "../../../src/plugins/hook-contract.js";
import { HOOK_DECLARATIONS } from "../../../src/plugins/hook-declarations.js";
import { normalizePluginCapabilities } from "../../../src/plugins/types.js";
import {
	DELIVERY_KINDS,
	HOOK_CASES,
	hookCase,
	runHookCase,
	type HookCaseName,
} from "../../utils/hook-cases.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every `requires` capability anywhere in a field tree. */
function requiredCapabilities(fields: NestedFields, out = new Set<string>()): Set<string> {
	for (const field of Object.values(fields)) {
		if (field.requires) out.add(field.requires);
		if (field.fields) requiredCapabilities(field.fields, out);
	}
	return out;
}

/**
 * Check a delivered payload against the declaration for a capability set:
 * only declared properties appear, each only when its capability is held,
 * and each held property the host carried arrives.
 */
function expectConforms(
	delivered: unknown,
	host: Record<string, unknown>,
	fields: NestedFields,
	capabilities: ReadonlySet<string>,
	omitted: readonly string[],
	path = "",
): void {
	expect(isPlainObject(delivered), `${path || "payload"} is an object`).toBe(true);
	const payload = delivered as Record<string, unknown>;
	for (const key of Object.keys(payload)) {
		const field = fields[key];
		expect(field, `${path}${key} is declared`).toBeDefined();
		if (field?.requires) {
			expect(capabilities.has(field.requires), `${path}${key} needs ${field.requires}`).toBe(true);
		}
	}
	for (const [key, field] of Object.entries(fields)) {
		const at = `${path}${key}`;
		if (field.requires && !capabilities.has(field.requires)) {
			expect(payload, at).not.toHaveProperty(key);
			continue;
		}
		if (field.compute) {
			expect(payload, at).toHaveProperty(key);
			continue;
		}
		if (!Object.hasOwn(host, key)) {
			if (path === "") expect(omitted, `fixture carries ${at}`).toContain(key);
			continue;
		}
		expect(payload, at).toHaveProperty(key);
		const hostValue = field.deliver ? field.deliver(host[key], capabilities) : host[key];
		if (field.fields && isPlainObject(hostValue)) {
			expectConforms(payload[key], hostValue, field.fields, capabilities, [], `${at}.`);
		} else {
			expect(payload[key], at).toEqual(hostValue);
		}
	}
}

const declaredNames = Object.keys(HOOK_DECLARATIONS) as HookCaseName[];

const deliveries = DELIVERY_KINDS.flatMap((kind) =>
	declaredNames
		.filter((name) => kind === "native" || !hookCase(name).nativeOnly)
		.map((name) => ({ kind, name })),
);

describe("hook declarations", () => {
	it("cover exactly the hooks the conformance cases dispatch", () => {
		expect(declaredNames.toSorted()).toEqual(HOOK_CASES.map((entry) => entry.name).toSorted());
	});
});

describe("hook payload conformance", () => {
	it.each(deliveries)(
		"$kind $name: the registration capability alone delivers the fields that need nothing more",
		async ({ kind, name }) => {
			const declaration = HOOK_DECLARATIONS[name];
			const entry = hookCase(name);
			const capabilities = declaration.register ? [declaration.register] : [];
			const run = await runHookCase(kind, entry, { capabilities });
			expect(run.error).toBeUndefined();
			expectConforms(
				run.delivered,
				entry.hostEvent(),
				declaration.payload,
				new Set(normalizePluginCapabilities(capabilities)),
				entry.hostOmits ?? [],
			);
		},
	);

	const extraCapabilityRuns = deliveries.flatMap(({ kind, name }) => {
		const declaration = HOOK_DECLARATIONS[name];
		const granted = new Set(
			normalizePluginCapabilities(declaration.register ? [declaration.register] : []),
		);
		return [...requiredCapabilities(declaration.payload)]
			.filter((capability) => !granted.has(capability))
			.map((capability) => ({ kind, name, capability }));
	});

	it("has fields that need more than their hook's registration capability", () => {
		expect(extraCapabilityRuns.length).toBeGreaterThan(0);
	});

	it.each(extraCapabilityRuns)(
		"$kind $name: adding $capability adds the fields that need it",
		async ({ kind, name, capability }) => {
			const declaration = HOOK_DECLARATIONS[name];
			const entry = hookCase(name);
			const capabilities = [...(declaration.register ? [declaration.register] : []), capability];
			const run = await runHookCase(kind, entry, { capabilities });
			expect(run.error).toBeUndefined();
			expectConforms(
				run.delivered,
				entry.hostEvent(),
				declaration.payload,
				new Set(normalizePluginCapabilities(capabilities)),
				entry.hostOmits ?? [],
			);
		},
	);

	it.each(DELIVERY_KINDS)(
		"%s: a hook without its registration capability is skipped",
		async (kind) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				for (const name of declaredNames) {
					const declaration = HOOK_DECLARATIONS[name];
					if (!declaration.register) continue;
					const entry = hookCase(name);
					if (kind === "sandboxed" && entry.nativeOnly) continue;
					const run = await runHookCase(kind, entry, { capabilities: [] });
					expect(run.delivered, name).toBeUndefined();
				}
			} finally {
				warn.mockRestore();
			}
		},
	);
});

describe("hook result conformance", () => {
	const ignored = deliveries.filter(({ name }) => HOOK_DECLARATIONS[name].result === null);

	it.each(ignored.filter(({ name }) => !hookCase(name).exclusive))(
		"$kind $name: the return value is ignored",
		async ({ kind, name }) => {
			const baseline = await runHookCase(kind, hookCase(name));
			const run = await runHookCase(kind, hookCase(name), {
				returns: { anything: "at all" },
				errorPolicy: "abort",
			});
			expect(run.error).toBeUndefined();
			expect(JSON.stringify(run.output ?? null)).not.toContain("at all");
			expect(JSON.stringify(run.output ?? null).replace(/"duration":\d+/g, "")).toBe(
				JSON.stringify(baseline.output ?? null).replace(/"duration":\d+/g, ""),
			);
		},
	);

	it("warns once per plugin and hook, in development, naming dropped properties", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const entry = hookCase("media:beforeUpload");
			const returns = { name: "b.png", type: "image/png", size: 1, storageKey: "x" };
			await runHookCase("native", entry, { returns });
			await runHookCase("native", entry, { returns });
			const messages = warn.mock.calls.map((call) => String(call[0]));
			const matching = messages.filter(
				(message) => message.includes("media:beforeUpload") && message.includes("storageKey"),
			);
			expect(matching).toHaveLength(1);
			expect(matching[0]).toContain("plugin-under-test");
		} finally {
			warn.mockRestore();
		}
	});

	it.each([
		{
			name: "page:metadata" as const,
			valid: { kind: "meta", name: "description", content: "x" },
		},
		{
			name: "page:fragments" as const,
			valid: { kind: "html", placement: "head", html: "<p></p>" },
		},
	])(
		"$name: the result schema on its own validates and normalises contributions",
		({ name, valid }) => {
			const schema = HOOK_DECLARATIONS[name].result;
			expect(schema.parse({ ...valid, extra: true })).toEqual([valid]);
			expect(schema.parse([valid, { kind: "unknown" }])).toEqual([valid]);
			expect(schema.parse({ kind: "unknown" })).toBeNull();
			expect(schema.parse(null)).toBeNull();
		},
	);

	it.each([
		{
			name: "page:metadata" as const,
			returns: { kind: "meta", name: "description", content: "x", extra: true },
			expected: "[0].extra",
		},
		{
			name: "page:fragments" as const,
			returns: [
				{ kind: "html", placement: "sideways", html: "<p></p>" },
				{ kind: "html", placement: "head", html: "<p></p>", extra: true },
			],
			expected: "[0], [1].extra",
		},
	])("$name: the warning names properties dropped from contributions", async (example) => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await runHookCase("native", hookCase(example.name), { returns: example.returns });
			const messages = warn.mock.calls.map((call) => String(call[0]));
			expect(messages.filter((message) => message.includes(example.name))).toEqual([
				expect.stringContaining(`not applied: ${example.expected}`),
			]);
		} finally {
			warn.mockRestore();
		}
	});
});
