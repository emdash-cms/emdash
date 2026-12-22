/**
 * emdash schema
 *
 * Manage collections and fields via the remote API
 */

import { defineCommand } from "citty";
import { consola } from "consola";

import type {
	EmDashClient,
	ResolvedEditorLayout,
	UpdateCollectionInput,
} from "../../client/index.js";
import { connectionArgs as commonArgs, createClientFromArgs } from "../client-factory.js";
import { configureOutputMode, escapeForTerminal, output } from "../output.js";

/** Says which header parts a collection's editor layout lists without effect, and why. */
function warnAboutHiddenParts(collection: { resolvedEditorLayout?: ResolvedEditorLayout }): void {
	for (const { item, reason } of collection.resolvedEditorLayout?.notShown ?? []) {
		consola.warn(escapeForTerminal(`"${item}" doesn't show in the editor's header. ${reason}`));
	}
}

const listCommand = defineCommand({
	meta: {
		name: "list",
		description: "List all collections",
	},
	args: {
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			const client = createClientFromArgs(args);
			const collections = await client.collections();
			output(collections, args);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

const getCommand = defineCommand({
	meta: {
		name: "get",
		description: "Get a collection with its fields, editor layout and resolved editor layout",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			const client = createClientFromArgs(args);
			const collection = await client.collection(args.collection);
			output(collection, args);
			warnAboutHiddenParts(collection);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

const createCommand = defineCommand({
	meta: {
		name: "create",
		description: "Create a collection",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		label: {
			type: "string",
			description: "Collection label",
			required: true,
		},
		"label-singular": {
			type: "string",
			description: "Singular label (defaults to label)",
		},
		description: {
			type: "string",
			description: "Collection description",
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			const client = createClientFromArgs(args);
			const data = await client.createCollection({
				slug: args.collection,
				label: args.label,
				labelSingular: args["label-singular"] || args.label,
				description: args.description,
			});
			consola.success(`Created collection "${args.collection}"`);
			output(data, args);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

function isObjectOrNull(value: unknown): value is Record<string, unknown> | null {
	return value === null || (typeof value === "object" && !Array.isArray(value));
}

const updateCommand = defineCommand({
	meta: {
		name: "update",
		description: "Update a collection's editor layout or title field",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		"editor-layout": {
			type: "string",
			description:
				"Where each field shows in the content editor, as JSON with any of these keys: " +
				'{"header":["terms:tag","title","bylines","publishedAt","readingTime"],"page":["content"],"panel":["featured",{"id":"inventory","label":"Inventory","fields":["sku"]}],"body":"content"}. ' +
				"A key set to null returns to its default; null removes the whole setting",
		},
		"title-field": {
			type: "string",
			description: 'Field slug to use as the title; pass "" to return to the default',
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		const input: UpdateCollectionInput = {};
		if (args["editor-layout"] !== undefined) {
			let editorLayout: unknown;
			try {
				editorLayout = JSON.parse(args["editor-layout"]);
			} catch {
				consola.error("--editor-layout must be valid JSON");
				process.exit(1);
			}
			if (!isObjectOrNull(editorLayout)) {
				consola.error("--editor-layout must be a JSON object or null");
				process.exit(1);
			}
			input.editorLayout = editorLayout;
		}
		if (args["title-field"] !== undefined) input.titleField = args["title-field"] || null;
		if (Object.keys(input).length === 0) {
			consola.error("Nothing to update. Pass --editor-layout or --title-field.");
			process.exit(1);
		}
		let updated: Awaited<ReturnType<EmDashClient["updateCollection"]>>;
		try {
			updated = await createClientFromArgs(args).updateCollection(args.collection, input);
		} catch (error) {
			consola.error(error instanceof Error ? escapeForTerminal(error.message) : "Unknown error");
			process.exit(1);
		}
		if (input.editorLayout !== undefined && !updated.resolvedEditorLayout) {
			consola.error("This site's EmDash version does not support editor layouts.");
			process.exit(1);
		}
		consola.success(`Updated collection "${args.collection}"`);
		output(updated, args);
		warnAboutHiddenParts(updated);
	},
});

const deleteCommand = defineCommand({
	meta: {
		name: "delete",
		description: "Delete a collection",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		force: {
			type: "boolean",
			description: "Skip confirmation and delete even if the collection has content",
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			if (!args.force) {
				const confirmed = await consola.prompt(`Delete collection "${args.collection}"?`, {
					type: "confirm",
				});
				if (!confirmed) {
					consola.info("Cancelled");
					return;
				}
			}
			const client = createClientFromArgs(args);
			await client.deleteCollection(args.collection, { force: args.force });
			consola.success(`Deleted collection "${args.collection}"`);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

const addFieldCommand = defineCommand({
	meta: {
		name: "add-field",
		description: "Add a field to a collection",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		field: {
			type: "positional",
			description: "Field slug",
			required: true,
		},
		type: {
			type: "string",
			description:
				"Field type (string, text, number, integer, boolean, datetime, image, reference, portableText, json)",
			required: true,
		},
		label: {
			type: "string",
			description: "Field label",
		},
		required: {
			type: "boolean",
			description: "Whether the field is required",
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			const client = createClientFromArgs(args);
			const data = await client.createField(args.collection, {
				slug: args.field,
				type: args.type,
				label: args.label || args.field,
				required: args.required,
			});
			consola.success(`Added field "${args.field}" to "${args.collection}"`);
			output(data, args);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

const removeFieldCommand = defineCommand({
	meta: {
		name: "remove-field",
		description: "Remove a field from a collection",
	},
	args: {
		collection: {
			type: "positional",
			description: "Collection slug",
			required: true,
		},
		field: {
			type: "positional",
			description: "Field slug",
			required: true,
		},
		...commonArgs,
	},
	async run({ args }) {
		configureOutputMode(args);
		try {
			const client = createClientFromArgs(args);
			await client.deleteField(args.collection, args.field);
			consola.success(`Removed field "${args.field}" from "${args.collection}"`);
		} catch (error) {
			consola.error(error instanceof Error ? error.message : "Unknown error");
			process.exit(1);
		}
	},
});

export const schemaCommand = defineCommand({
	meta: {
		name: "schema",
		description: "Manage collections and fields",
	},
	subCommands: {
		list: listCommand,
		get: getCommand,
		create: createCommand,
		update: updateCommand,
		delete: deleteCommand,
		"add-field": addFieldCommand,
		"remove-field": removeFieldCommand,
	},
});
