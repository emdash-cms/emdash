import { isDeepStrictEqual } from "node:util";

import { parse } from "@babel/parser";
import { FleetProviderError } from "@emdash-cms/fleet";

import type { WorkerConfig } from "./build-output.js";
import {
	DEFAULT_CRON,
	VERSION_METADATA_BINDING,
	type SiteResource,
	type StorageType,
} from "./deploy-config.js";
import type { SiteRepositoryConfigInput } from "./repository-config.js";

const CONFIG_MODULE = "cf/config";
const DURABLE_OBJECT = "durable-object";
const UPPER_CASE_PATTERN = /[A-Z]/g;
const BLANK_PATTERN = /^[ \t]*$/;
const WHITESPACE_PATTERN = /\s/;
const CLOSING_PATTERN = /[}\]]/;
const SINGLE_QUOTE_UNSAFE_PATTERN = /['\\]/;
/** The options of a binding that the tool reads: the ones that name its resource. */
const RESOURCE_OPTIONS = ["id", "name", "worker"];
/** More rounds than any one setting takes to write. */
const MAX_ROUNDS = 20;

type Parsed = ReturnType<typeof parse>;
type Statement = Parsed["program"]["body"][number];
type ImportDeclaration = Extract<Statement, { type: "ImportDeclaration" }>;
type Expression = Extract<Statement, { type: "ExpressionStatement" }>["expression"];
type CallExpression = Extract<Expression, { type: "CallExpression" }>;
type ObjectExpression = Extract<Expression, { type: "ObjectExpression" }>;
type ArrayExpression = Extract<Expression, { type: "ArrayExpression" }>;
type ObjectProperty = Extract<ObjectExpression["properties"][number], { type: "ObjectProperty" }>;
type Value = ObjectProperty["value"] | NonNullable<ArrayExpression["elements"][number]>;

interface Positioned {
	start?: number | null;
	end?: number | null;
	loc?: { start: { line: number } } | null;
}

interface Edit {
	start: number;
	end: number;
	text: string;
}

interface Source {
	text: string;
	file: string;
	comments: Positioned[];
	/** The names imported from `cf/config`, by the name the file uses for each. */
	imported: Map<string, string>;
	/** The import from `cf/config` that a missing name is added to. */
	imports: ImportDeclaration;
	root: ObjectExpression;
	worker: ObjectExpression;
	env: ObjectExpression;
}

interface DeclaredBinding {
	binding: string;
	/** The binding's type as a Worker config names it, such as `d1` or `durable-object`. */
	type: string;
	call: CallExpression;
	property: ObjectProperty;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storageType(type: string): StorageType | undefined {
	return type === "d1" || type === "r2" || type === "kv" ? type : undefined;
}

function startOf(node: Positioned): number {
	return node.start ?? 0;
}

function endOf(node: Positioned): number {
	return node.end ?? 0;
}

function refuse(file: string, node: Positioned | undefined, reason: string): never {
	const line = node?.loc ? `, line ${node.loc.start.line}` : "";
	throw new FleetProviderError("BUILD_INVALID", `${file}${line}: ${reason}`);
}

/** The `key: value` entries of an object the tool edits. Any other entry could replace what the tool writes. */
function properties(file: string, object: ObjectExpression): Map<string, ObjectProperty> {
	const found = new Map<string, ObjectProperty>();
	for (const property of object.properties) {
		if (property.type === "SpreadElement") {
			refuse(file, property, "The tool can't edit an object that spreads another one.");
		}
		const key = property.key;
		const name =
			key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : undefined;
		if (
			property.type !== "ObjectProperty" ||
			property.computed ||
			property.shorthand ||
			name === undefined
		) {
			refuse(file, property, "The tool edits only entries written as `key: value`.");
		}
		if (found.has(name)) refuse(file, property, `The key \`${name}\` is there twice.`);
		found.set(name, property);
	}
	return found;
}

function readSource(text: string, file: string): Source {
	let parsed: Parsed;
	try {
		parsed = parse(text, { sourceType: "module", plugins: ["typescript"] });
	} catch (error) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${file} in the site's repository isn't a Cloudflare config the tool can read.`,
			{ cause: error },
		);
	}
	const body = parsed.program.body;

	const imported = new Map<string, string>();
	let imports: ImportDeclaration | undefined;
	for (const statement of body) {
		if (statement.type !== "ImportDeclaration" || statement.source.value !== CONFIG_MODULE)
			continue;
		if (statement.importKind === "type") continue;
		for (const specifier of statement.specifiers) {
			if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
			imports ??= statement;
			const name = specifier.imported;
			imported.set(specifier.local.name, name.type === "Identifier" ? name.name : name.value);
		}
	}

	const exported = body.find((statement) => statement.type === "ExportDefaultDeclaration");
	const call = exported?.type === "ExportDefaultDeclaration" ? exported.declaration : undefined;
	if (
		!imports ||
		call?.type !== "CallExpression" ||
		call.callee.type !== "Identifier" ||
		imported.get(call.callee.name) !== "defineConfig"
	) {
		refuse(
			file,
			exported,
			`The tool edits a config whose default export is \`defineConfig({ … })\`, with \`defineConfig\` imported from "${CONFIG_MODULE}".`,
		);
	}
	const root = call.arguments[0];
	if (root?.type !== "ObjectExpression") {
		refuse(
			file,
			call,
			"`defineConfig` has to get the config as an object, not as a function, a variable or a promise.",
		);
	}
	const worker = properties(file, root).get("worker")?.value;
	if (worker?.type !== "ObjectExpression") {
		refuse(file, root, "`worker` has to be written as an object in this file.");
	}
	const env = properties(file, worker).get("env")?.value;
	if (env?.type !== "ObjectExpression") {
		refuse(file, worker, "`worker.env` has to be written as an object in this file.");
	}
	return { text, file, comments: parsed.comments ?? [], imported, imports, root, worker, env };
}

/** The helper a value calls, as in `bindings.d1({ … })` for the namespace `bindings`. */
function helperCall(
	source: Source,
	value: Value,
	namespace: string,
): { helper: string; call: CallExpression } | undefined {
	if (value.type !== "CallExpression") return undefined;
	const callee = value.callee;
	if (callee.type !== "MemberExpression" || callee.computed) return undefined;
	if (callee.object.type !== "Identifier" || callee.property.type !== "Identifier")
		return undefined;
	if (source.imported.get(callee.object.name) !== namespace) return undefined;
	return { helper: callee.property.name, call: value };
}

/** A value that turns the binding off, as the config's types allow. */
function isAbsent(value: Value): boolean {
	return (
		value.type === "NullLiteral" ||
		(value.type === "BooleanLiteral" && !value.value) ||
		(value.type === "Identifier" && value.name === "undefined")
	);
}

function envBindings(source: Source): DeclaredBinding[] {
	return [...properties(source.file, source.env)].flatMap(([binding, property]) => {
		if (isAbsent(property.value)) return [];
		const found = helperCall(source, property.value, "bindings");
		if (!found) {
			refuse(
				source.file,
				property,
				`The tool can't tell what \`${binding}\` binds. Write it as a call of \`bindings\` from "${CONFIG_MODULE}".`,
			);
		}
		// `bindings.durableObject()` gives the type `durable-object`, and so on for every helper.
		const type = found.helper.replace(UPPER_CASE_PATTERN, (letter) => `-${letter.toLowerCase()}`);
		return [{ binding, type, call: found.call, property }];
	});
}

function stringValue(property: ObjectProperty | undefined): string | undefined {
	return property?.value.type === "StringLiteral" ? property.value.value : undefined;
}

/** The options object of a helper call, or `undefined` for a call without arguments. */
function options(source: Source, call: CallExpression): ObjectExpression | undefined {
	const first = call.arguments[0];
	if (first === undefined) return undefined;
	if (first.type !== "ObjectExpression" || call.arguments.length > 1) {
		refuse(source.file, call, "The tool edits a binding whose options are written as one object.");
	}
	return first;
}

/**
 * What a `cloudflare.config.ts` declares, read without running it, in the
 * shape of the Worker config its build writes: the Worker's name, and each
 * binding with its type and the options that name its resource.
 */
export function readCloudflareConfig(text: string, file: string): WorkerConfig {
	const source = readSource(text, file);
	const env: Record<string, Record<string, string>> = {};
	for (const { binding, type, call } of envBindings(source)) {
		env[binding] = { type };
		// Other helpers take what they bind in any form, such as `bindings.text("…")`.
		if (!storageType(type) && type !== DURABLE_OBJECT) continue;
		const declared = options(source, call);
		const written = declared ? properties(file, declared) : undefined;
		for (const option of RESOURCE_OPTIONS) {
			const value = stringValue(written?.get(option));
			if (value !== undefined) env[binding][option] = value;
		}
	}
	return { name: stringValue(properties(file, source.worker).get("name")), env };
}

/** Whether `worker.triggers` holds a schedule. `siteCloudflareConfig` writes the default one into a file without. */
export function declaresSchedule(text: string, file: string): boolean {
	const source = readSource(text, file);
	const list = properties(file, source.worker).get("triggers")?.value;
	return (
		list?.type === "ArrayExpression" &&
		triggerKinds(source, list).some(({ helper }) => helper === "scheduled")
	);
}

/** A value whose every part is in the file, so replacing it loses nothing the file computes. */
function isWrittenOut(value: Value): boolean {
	switch (value.type) {
		case "StringLiteral":
		case "BooleanLiteral":
		case "NumericLiteral":
		case "NullLiteral":
			return true;
		case "TemplateLiteral":
			return value.expressions.length === 0;
		case "ArrayExpression":
			return value.elements.every((element) => element !== null && isWrittenOut(element));
		case "ObjectExpression":
			return value.properties.every(
				(property) =>
					property.type === "ObjectProperty" &&
					!property.computed &&
					!property.shorthand &&
					isWrittenOut(property.value),
			);
		default:
			return false;
	}
}

function skipTrivia(source: Source, from: number, sameLine: boolean): number {
	let position = from;
	for (;;) {
		const character = source.text[position] ?? "";
		if (
			character === " " ||
			character === "\t" ||
			(!sameLine && WHITESPACE_PATTERN.test(character))
		) {
			position++;
			continue;
		}
		const comment = source.comments.find((candidate) => startOf(candidate) === position);
		if (!comment) return position;
		if (sameLine && source.text.slice(position, endOf(comment)).includes("\n")) return position;
		position = endOf(comment);
	}
}

function lineStart(source: Source, position: number): number {
	return source.text.lastIndexOf("\n", position - 1) + 1;
}

/** The indentation before a position, or `undefined` when code precedes it on its line. */
function indentAt(source: Source, position: number): string | undefined {
	const before = source.text.slice(lineStart(source, position), position);
	return BLANK_PATTERN.test(before) ? before : undefined;
}

/** A string literal in the quotes the file's `cf/config` import uses. */
function quoted(source: Source, value: string): string {
	const single = source.text[startOf(source.imports.source)] === "'";
	return single && !SINGLE_QUOTE_UNSAFE_PATTERN.test(value) ? `'${value}'` : JSON.stringify(value);
}

/** Adds an item after the last one of a list: an object's entries, an array's elements or an import's names. */
function append(
	source: Source,
	list: Positioned,
	items: (Positioned | null)[],
	code: string,
): Edit[] {
	const last = items.findLast((item) => item !== null);
	if (!last) {
		const open = list === source.imports ? source.text.indexOf("{", startOf(list)) : startOf(list);
		const empty = CLOSING_PATTERN.test(source.text[open + 1] ?? "");
		return [{ start: open + 1, end: open + 1, text: empty ? ` ${code} ` : ` ${code},` }];
	}
	const afterLast = skipTrivia(source, endOf(last), false);
	const hasComma = source.text[afterLast] === ",";
	const indent = indentAt(source, startOf(last));
	if (indent === undefined) {
		return hasComma
			? [{ start: afterLast + 1, end: afterLast + 1, text: ` ${code},` }]
			: [{ start: endOf(last), end: endOf(last), text: `, ${code}` }];
	}
	const lineEnd = skipTrivia(source, hasComma ? afterLast + 1 : endOf(last), true);
	const line = { start: lineEnd, end: lineEnd, text: `\n${indent}${code},` };
	if (hasComma) return [line];
	if (lineEnd === endOf(last)) return [{ ...line, text: `,${line.text}` }];
	return [{ start: endOf(last), end: endOf(last), text: "," }, line];
}

/** Removes an item of a list with its comma, and with its lines when it has them to itself. */
function remove(source: Source, items: (Positioned | null)[], item: Positioned): Edit[] {
	const afterItem = skipTrivia(source, endOf(item), false);
	const hasComma = source.text[afterItem] === ",";
	const end = hasComma ? afterItem + 1 : endOf(item);
	const lineEnd = skipTrivia(source, end, true);
	const ownLines =
		indentAt(source, startOf(item)) !== undefined &&
		(source.text[lineEnd] === "\n" || source.text[lineEnd] === "\r");
	if (ownLines) {
		const next = source.text.indexOf("\n", lineEnd);
		return [{ start: lineStart(source, startOf(item)), end: next + 1, text: "" }];
	}
	if (hasComma) return [{ start: startOf(item), end: lineEnd, text: "" }];
	const previous = items.slice(0, items.indexOf(item)).findLast((candidate) => candidate !== null);
	return [{ start: previous ? endOf(previous) : startOf(item), end: endOf(item), text: "" }];
}

function setEntry(source: Source, object: ObjectExpression, key: string, code: string): Edit[] {
	const property = properties(source.file, object).get(key);
	if (!property) return append(source, object, object.properties, `${key}: ${code}`);
	const current = source.text.slice(startOf(property.value), endOf(property.value));
	if (current === code) return [];
	if (!isWrittenOut(property.value)) {
		refuse(
			source.file,
			property,
			`\`${key}\` is computed, and the tool replaces only a value that's written out in this file.`,
		);
	}
	return [{ start: startOf(property.value), end: endOf(property.value), text: code }];
}

function setString(source: Source, object: ObjectExpression, key: string, value: string): Edit[] {
	if (stringValue(properties(source.file, object).get(key)) === value) return [];
	return setEntry(source, object, key, quoted(source, value));
}

function removeEntry(source: Source, object: ObjectExpression, key: string): Edit[] {
	const property = properties(source.file, object).get(key);
	return property ? remove(source, object.properties, property) : [];
}

/** The name the file uses for an export of `cf/config`, and the edit that imports it when the file doesn't yet. */
function importedName(source: Source, name: string): { name: string; edits: Edit[] } {
	for (const [local, original] of source.imported) {
		if (original === name) return { name: local, edits: [] };
	}
	const named = source.imports.specifiers.filter(
		(specifier) => specifier.type === "ImportSpecifier",
	);
	return { name, edits: append(source, source.imports, named, name) };
}

function declaredBinding(source: Source, name: string): DeclaredBinding | undefined {
	return envBindings(source).find((candidate) => candidate.binding === name);
}

function setResource(
	source: Source,
	name: string,
	type: StorageType,
	resource: SiteResource,
): Edit[] {
	const found = declaredBinding(source, name);
	if (!found) return [];
	const values: [key: string, value: string | undefined][] =
		type === "d1"
			? [
					["id", resource.id],
					["name", resource.name],
				]
			: type === "r2"
				? [["name", resource.name]]
				: [["id", resource.id]];
	const declared = options(source, found.call);
	if (!declared) {
		const entries = values.flatMap(([key, value]) =>
			value === undefined ? [] : [`${key}: ${quoted(source, value)}`],
		);
		const open = source.text.indexOf("(", endOf(found.call.callee));
		return [{ start: open + 1, end: open + 1, text: `{ ${entries.join(", ")} }` }];
	}
	for (const [key, value] of values) {
		if (value === undefined) continue;
		const edits = setString(source, declared, key, value);
		if (edits.length > 0) return edits;
	}
	return [];
}

function triggerKinds(
	source: Source,
	list: ArrayExpression,
): { helper: string; element: Positioned }[] {
	return list.elements.map((element) => {
		const found = element ? helperCall(source, element, "triggers") : undefined;
		if (!element || !found) {
			refuse(
				source.file,
				element ?? list,
				`The tool can't tell what this trigger is. Write it as a call of \`triggers\` from "${CONFIG_MODULE}".`,
			);
		}
		return { helper: found.helper, element };
	});
}

function apply(text: string, edits: Edit[]): string {
	let next = text;
	for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
		next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
	}
	return next;
}

/**
 * A site's Cloudflare config as its repository holds it: the project's own
 * file with the site's Worker name and resources written into it, and without
 * a public URL until the custom domain is attached. It changes only those
 * values, so comments and every other setting stay as they are, and a config
 * that already says all of this comes back unchanged. It stops at a file in
 * which what it would write could be replaced by code it doesn't read.
 */
export function siteCloudflareConfig(text: string, input: SiteRepositoryConfigInput): string {
	const original = readSource(text, input.file);
	const projectName = stringValue(properties(input.file, original.worker).get("name"));
	const declared = envBindings(original);

	let next = text;
	// Each round reads the file again, so no edit works with a position an earlier one moved.
	const write = (edit: (source: Source) => Edit[]) => {
		for (let round = 0; round < MAX_ROUNDS; round++) {
			const edits = edit(readSource(next, input.file));
			if (edits.length === 0) return;
			next = apply(next, edits);
		}
		throw new FleetProviderError(
			"BUILD_INVALID",
			`The tool can't write the site's settings into ${input.file}.`,
		);
	};

	write((source) => setString(source, source.worker, "name", input.workerName));
	write((source) => removeEntry(source, source.root, "accountId"));

	for (const { binding: name, type, call, property } of declared) {
		const storage = storageType(type);
		if (storage) {
			const written = options(original, call);
			const resource = input.resource({ type: storage, binding: name });
			if (resource) {
				write((source) => setResource(source, name, storage, resource));
			} else if (
				storage !== "r2" &&
				!stringValue(written && properties(input.file, written).get("id"))
			) {
				// Without an ID the deploy would have to create a resource, and it runs without provisioning.
				throw new FleetProviderError(
					"BUILD_INVALID",
					`The binding ${name} has no resource ID. A binding listed in sharedBindings needs its ID in ${input.file}.`,
				);
			}
		} else if (type === DURABLE_OBJECT) {
			const written = options(original, call);
			const worker = written && properties(input.file, written).get("worker");
			if (worker && worker.value.type !== "StringLiteral") {
				refuse(
					input.file,
					property,
					`The tool can't tell which Worker \`${name}\` names. Write its \`worker\` out as a string.`,
				);
			}
			// The class is the Worker's own, so the binding follows the Worker's name.
			if (projectName === undefined || stringValue(worker) !== projectName) continue;
			write((source) => {
				const found = declaredBinding(source, name);
				const current = found && options(source, found.call);
				return current ? setString(source, current, "worker", input.workerName) : [];
			});
		}
	}

	if (!declared.some(({ binding: name }) => name === input.sessionBinding)) {
		// The adapter adds the session binding at build time, without an ID, when the config leaves it out.
		const session = input.resource({ type: "kv", binding: input.sessionBinding });
		const id = session?.id;
		if (id !== undefined) {
			write((source) => {
				if (declaredBinding(source, input.sessionBinding)) return [];
				const bindings = importedName(source, "bindings");
				if (bindings.edits.length > 0) return bindings.edits;
				const code = `${bindings.name}.kv({ id: ${quoted(source, id)} })`;
				return setEntry(source, source.env, input.sessionBinding, code);
			});
		}
	}

	write((source) => {
		const metadata = envBindings(source).filter(({ type }) => type === "version-metadata");
		if (metadata.some(({ binding: name }) => name === VERSION_METADATA_BINDING)) return [];
		const taken = properties(source.file, source.env).get(VERSION_METADATA_BINDING);
		if (taken) {
			refuse(
				source.file,
				taken,
				`\`${VERSION_METADATA_BINDING}\` has to be the Worker's version metadata, which EmDash reads the deployment from.`,
			);
		}
		const [other] = metadata;
		if (other) {
			const key = other.property.key;
			return [{ start: startOf(key), end: endOf(key), text: VERSION_METADATA_BINDING }];
		}
		const bindings = importedName(source, "bindings");
		if (bindings.edits.length > 0) return bindings.edits;
		const code = `${bindings.name}.versionMetadata()`;
		return setEntry(source, source.env, VERSION_METADATA_BINDING, code);
	});

	write((source) => {
		const triggers = importedName(source, "triggers");
		const property = properties(source.file, source.worker).get("triggers");
		const scheduled = `${triggers.name}.scheduled({ schedule: ${quoted(source, DEFAULT_CRON)} })`;
		if (!property) {
			if (triggers.edits.length > 0) return triggers.edits;
			return setEntry(source, source.worker, "triggers", `[${scheduled}]`);
		}
		const list = property.value;
		if (list.type !== "ArrayExpression") {
			refuse(source.file, property, "`worker.triggers` has to be written as a list in this file.");
		}
		const kinds = triggerKinds(source, list);
		const route = kinds.find(({ helper }) => helper === "fetch");
		if (route) return remove(source, list.elements, route.element);
		if (kinds.some(({ helper }) => helper === "scheduled")) return [];
		if (triggers.edits.length > 0) return triggers.edits;
		return append(source, list, list.elements, scheduled);
	});

	write((source) => setEntry(source, source.worker, "workersDev", "false"));
	write((source) => setEntry(source, source.worker, "previewUrls", "false"));
	write((source) => {
		if (input.customDomain === undefined) return removeEntry(source, source.worker, "domains");
		const list = properties(source.file, source.worker).get("domains")?.value;
		if (
			list?.type === "ArrayExpression" &&
			list.elements.length === 1 &&
			list.elements[0]?.type === "StringLiteral" &&
			list.elements[0].value === input.customDomain
		) {
			return [];
		}
		return setEntry(source, source.worker, "domains", `[${quoted(source, input.customDomain)}]`);
	});
	return next;
}

function shown(value: unknown): string {
	return value === undefined ? "not set" : JSON.stringify(value);
}

/**
 * The first setting in which the Worker config of a build isn't the site's, or
 * `undefined` when the build deploys what `site` says. A binding can carry
 * more options than the site's config sets.
 */
export function workerConfigDifference(
	built: WorkerConfig,
	site: WorkerConfig,
): string | undefined {
	const differs = (setting: string, ours: unknown, theirs: unknown) =>
		isDeepStrictEqual(ours, theirs)
			? undefined
			: `\`${setting}\` is ${shown(theirs)} in the build, and the site's is ${shown(ours)}`;
	for (const setting of ["name", "triggers", "workersDev", "previewUrls", "domains"]) {
		const difference = differs(setting, site[setting], built[setting]);
		if (difference) return difference;
	}
	const ours = isRecord(site.env) ? site.env : {};
	const theirs = isRecord(built.env) ? built.env : {};
	for (const [name, binding] of Object.entries(theirs)) {
		if (isRecord(binding) && !isRecord(ours[name]))
			return differs(`env.${name}`, undefined, binding);
	}
	for (const [name, binding] of Object.entries(ours)) {
		const builtBinding = theirs[name];
		if (!isRecord(binding) || !isRecord(builtBinding)) {
			const difference = differs(`env.${name}`, binding, builtBinding);
			if (difference) return difference;
			continue;
		}
		for (const [option, value] of Object.entries(binding)) {
			const difference = differs(`env.${name}.${option}`, value, builtBinding[option]);
			if (difference) return difference;
		}
	}
	return undefined;
}
