/**
 * Declared hook contracts.
 *
 * Each hook has one declaration stating the capability needed to register it,
 * the payload fields it delivers with the capability each needs, and the value
 * a handler may return. The hook pipeline builds payloads and reads results
 * from these declarations for native and sandboxed plugins alike.
 */

import { z } from "zod";

import {
	normalizePluginCapabilities,
	type PLUGIN_CAPABILITY_IMPLICATIONS,
	type PluginCapability,
} from "./types.js";

/** A value inside a payload field, projected by the capabilities a plugin holds. */
export interface NestedField {
	/** Capability a plugin must hold to receive this value. */
	readonly requires?: PluginCapability;
	/** Declared properties of an object value. Properties not listed are not delivered. */
	readonly fields?: NestedFields;
	/**
	 * Replaces the host's value before delivery, to withhold host-owned parts
	 * of it. Receives the capabilities of the plugin it is delivered to.
	 */
	readonly deliver?: (value: unknown, capabilities: ReadonlySet<string>) => unknown;
	/** Computes the value at delivery. The host event does not carry it. */
	readonly compute?: () => unknown;
}

export type NestedFields = { readonly [key: string]: NestedField };

/**
 * Every property of `T` declared, so a property added to a host type must be
 * classified. For a union, every property of every member.
 */
export type FieldsOf<T> = { readonly [K in T extends unknown ? keyof T : never]: NestedField };

export interface PayloadField<
	S extends z.ZodType = z.ZodType,
	R extends PluginCapability | undefined = PluginCapability | undefined,
> extends NestedField {
	/** The type of the delivered value. */
	readonly schema: S;
	readonly requires?: R;
}

export type PayloadFields = { readonly [key: string]: PayloadField };

export interface HookDeclaration<
	N extends string = string,
	Reg extends PluginCapability | null = PluginCapability | null,
	P extends PayloadFields = PayloadFields,
	Res extends z.ZodType | null = z.ZodType | null,
> {
	readonly name: N;
	/** Capability needed to register the hook. `null` means every plugin may register it. */
	readonly register: Reg;
	readonly payload: P;
	/** What a handler may return. `null` means the return value is ignored. */
	readonly result: Res;
	/**
	 * What happens when a handler returns a value `result` does not accept:
	 * `"fail"` (the default) fails the hook under its `errorPolicy`, and
	 * `"ignore"` treats it as no result.
	 */
	readonly invalidResult?: "fail" | "ignore";
	/**
	 * Set when `result` is a list of contributions: the schema of one
	 * contribution. Each is parsed on its own, so the development warning can
	 * name what was dropped from it.
	 */
	readonly contributionItem?: z.ZodType;
}

export function definePluginHook<
	const N extends string,
	const Reg extends PluginCapability | null,
	const P extends PayloadFields,
	Res extends z.ZodType | null,
>(declaration: HookDeclaration<N, Reg, P, Res>): HookDeclaration<N, Reg, P, Res> {
	return declaration;
}

export function field<S extends z.ZodType>(
	schema: S,
	options?: Omit<NestedField, "requires">,
): PayloadField<S, undefined>;
export function field<S extends z.ZodType, const R extends PluginCapability>(
	schema: S,
	options: Omit<NestedField, "requires"> & { requires: R },
): PayloadField<S, R>;
export function field(schema: z.ZodType, options: NestedField = {}): PayloadField {
	return { schema, ...options };
}

/**
 * A result of one contribution, several, or `null`, for spreading into a
 * declaration. Each contribution is parsed on its own: one that does not match
 * is dropped and the rest are kept.
 */
export function contributionList<T extends z.ZodType>(item: T) {
	return {
		result: z.unknown().transform((value) => keptContributions(item, value).kept),
		contributionItem: item,
	};
}

function keptContributions<T extends z.ZodType>(
	item: T,
	value: unknown,
): { kept: Array<z.output<T>> | null; dropped: string[] } {
	if (value == null) return { kept: null, dropped: [] };
	const entries: unknown[] = Array.isArray(value) ? value : [value];
	const kept: Array<z.output<T>> = [];
	const dropped: string[] = [];
	const length = entries.length;
	for (let index = 0; index < length; index++) {
		try {
			const entry = entries[index];
			const parsed = item.safeParse(entry);
			if (parsed.success) {
				const itemDropped: string[] = [];
				collectDroppedPaths(entry, parsed.data, `[${index}]`, itemDropped, new Set());
				dropped.push(...itemDropped);
				kept.push(parsed.data);
			} else {
				dropped.push(`[${index}]`);
			}
		} catch {
			dropped.push(`[${index}]`);
		}
	}
	return { kept: kept.length > 0 ? kept : null, dropped };
}

// ── Types ────────────────────────────────────────────────────────────────────

type Implication = (typeof PLUGIN_CAPABILITY_IMPLICATIONS)[number];

type Grants<Reg> = Reg extends PluginCapability
	? Reg | Extract<Implication, readonly [Reg, PluginCapability]>[1]
	: never;

type FieldValue<F> = F extends PayloadField<infer S> ? z.output<S> : never;

type FieldRequires<F> = F extends { readonly requires?: infer R } ? Exclude<R, undefined> : never;

type IsRequiredField<F, Reg> =
	undefined extends FieldValue<F>
		? false
		: [FieldRequires<F>] extends [never]
			? true
			: [FieldRequires<F>] extends [Grants<Reg>]
				? true
				: false;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * The payload a hook delivers. A field is optional when its schema allows
 * `undefined`, or when it needs a capability that registering the hook does
 * not grant.
 */
export type PayloadOf<D extends HookDeclaration> = Simplify<
	{
		-readonly [K in keyof D["payload"] as IsRequiredField<
			D["payload"][K],
			D["register"]
		> extends true
			? K
			: never]: FieldValue<D["payload"][K]>;
	} & {
		-readonly [K in keyof D["payload"] as IsRequiredField<
			D["payload"][K],
			D["register"]
		> extends true
			? never
			: K]?: Exclude<FieldValue<D["payload"][K]>, undefined>;
	}
>;

// ── Projection ───────────────────────────────────────────────────────────────

type Projector = (value: unknown) => unknown;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compileFields(fields: NestedFields, capabilities: ReadonlySet<string>): Projector {
	const copied: Array<readonly [string, Projector]> = [];
	const computed: Array<readonly [string, () => unknown]> = [];
	for (const [key, nested] of Object.entries(fields)) {
		if (nested.requires && !capabilities.has(nested.requires)) continue;
		if (nested.compute) computed.push([key, nested.compute]);
		else copied.push([key, compileValue(nested, capabilities)]);
	}
	return (value) => {
		if (!isPlainObject(value)) return value;
		const out: Record<string, unknown> = {};
		for (const [key, project] of copied) {
			if (Object.hasOwn(value, key)) out[key] = project(value[key]);
		}
		for (const [key, compute] of computed) out[key] = compute();
		return out;
	};
}

function compileValue(nested: NestedField, capabilities: ReadonlySet<string>): Projector {
	const projectFields = nested.fields ? compileFields(nested.fields, capabilities) : undefined;
	const deliver = nested.deliver;
	if (!projectFields) {
		return deliver ? (value) => deliver(value, capabilities) : (value) => value;
	}
	if (!deliver) return projectFields;
	return (value) => deliver(projectFields(value), capabilities);
}

/**
 * Build the payload projection for a plugin's capability set. Call once per
 * plugin and hook; delivering a hook is then a copy of the selected fields.
 */
export function compilePayloadProjection(
	declaration: HookDeclaration,
	capabilities: readonly string[],
): (event: object) => Record<string, unknown> {
	const project = compileFields(
		declaration.payload,
		new Set(normalizePluginCapabilities(capabilities)),
	);
	// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- compileFields returns an object for any object input
	return (event) => project(event) as Record<string, unknown>;
}

// ── Results ──────────────────────────────────────────────────────────────────

/** A handler returned a value its hook's result schema does not accept. */
export class HookResultError extends Error {
	constructor(hookName: string, pluginId: string) {
		super(`Plugin "${pluginId}" returned an invalid ${hookName} result`);
	}
}

const WARNED_DROPPED_RESULT_PROPERTIES = Symbol.for("emdash:warned-dropped-hook-result-properties");

function warnedDroppedResultProperties(): Set<string> {
	const store = globalThis as Record<symbol, Set<string> | undefined>;
	return (store[WARNED_DROPPED_RESULT_PROPERTIES] ??= new Set());
}

function collectDroppedPaths(
	input: unknown,
	output: unknown,
	prefix: string,
	out: string[],
	seen: Set<object> = new Set(),
): void {
	if (typeof input === "object" && input !== null) {
		if (seen.has(input)) return;
		seen.add(input);
	}
	if (Array.isArray(input) && Array.isArray(output) && input.length === output.length) {
		for (let i = 0; i < input.length; i++) {
			collectDroppedPaths(input[i], output[i], `${prefix}[${i}]`, out, seen);
		}
		return;
	}
	if (!isPlainObject(input) || !isPlainObject(output)) return;
	for (const key of Object.keys(input)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (!Object.hasOwn(output, key)) out.push(path);
		else collectDroppedPaths(input[key], output[key], path, out, seen);
	}
}

/**
 * Log, once per plugin and hook and in development only, the properties of a
 * returned value that the host did not apply.
 */
export function warnDroppedResultProperties(
	hookName: string,
	pluginId: string,
	paths: readonly string[],
): void {
	if (paths.length === 0 || !import.meta.env?.DEV) return;
	warnOnce(
		`${pluginId}\u0000${hookName}`,
		`[hooks] Plugin "${pluginId}" returned properties from ${hookName} that are not applied: ${paths.join(", ")}`,
	);
}

function warnIgnoredResult(hookName: string, pluginId: string): void {
	if (!import.meta.env?.DEV) return;
	warnOnce(
		`${pluginId}\u0000${hookName}\u0000invalid`,
		`[hooks] Plugin "${pluginId}" returned a value from ${hookName} that it does not accept; it is ignored`,
	);
}

function warnOnce(key: string, message: string): void {
	const warned = warnedDroppedResultProperties();
	if (warned.has(key)) return;
	warned.add(key);
	console.warn(message);
}

/**
 * Parse a handler's return value with its hook's result schema. Undeclared
 * properties are dropped. A value of the wrong type throws a
 * {@link HookResultError}, which the hook's `errorPolicy` handles, unless the
 * declaration ignores invalid results.
 */
export function parseHookResult(
	declaration: HookDeclaration,
	pluginId: string,
	value: unknown,
): unknown {
	if (!declaration.result) return undefined;
	if (declaration.contributionItem) {
		const { kept, dropped } = keptContributions(declaration.contributionItem, value);
		warnDroppedResultProperties(declaration.name, pluginId, dropped);
		return kept;
	}
	const parsed = declaration.result.safeParse(value);
	if (!parsed.success) {
		if (declaration.invalidResult !== "ignore")
			throw new HookResultError(declaration.name, pluginId);
		warnIgnoredResult(declaration.name, pluginId);
		return undefined;
	}
	const dropped: string[] = [];
	collectDroppedPaths(value, parsed.data, "", dropped);
	warnDroppedResultProperties(declaration.name, pluginId, dropped);
	return parsed.data;
}
