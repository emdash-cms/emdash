import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { transformAsync } from "@babel/core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const localesDir = resolve(__dirname, "..", "src", "locales");
// Every module that defines server-side Lingui message descriptors must be listed here.
const SERVER_SOURCE_FILES = [resolve(localesDir, "server.ts"), resolve(localesDir, "emails.ts")];

const MESSAGE_ID_RE = /\bid:\s*"([^"]+)"/g;

async function collectServerMessageIds() {
	const ids = new Set();
	for (const file of SERVER_SOURCE_FILES) {
		const code = readFileSync(file, "utf8");
		const result = await transformAsync(code, {
			filename: file,
			babelrc: false,
			configFile: false,
			plugins: ["@lingui/babel-plugin-lingui-macro"],
			parserOpts: { plugins: ["jsx", "typescript"] },
		});
		if (!result?.code) {
			throw new Error(`Failed to transform ${file} with Lingui macro plugin.`);
		}
		for (const match of result.code.matchAll(MESSAGE_ID_RE)) {
			const id = match[1];
			if (id) ids.add(id);
		}
	}
	if (ids.size === 0) {
		throw new Error("No server message IDs were extracted from server locale modules.");
	}
	return [...ids].toSorted((a, b) => a.localeCompare(b));
}

const serverIds = await collectServerMessageIds();
let generatedCount = 0;

for (const entry of readdirSync(localesDir, { withFileTypes: true })) {
	if (!entry.isDirectory()) continue;
	const fullCatalogPath = join(localesDir, entry.name, "messages.mjs");
	const { messages } = await import(pathToFileURL(fullCatalogPath).href);
	const subset = {};
	for (const id of serverIds) {
		if (Object.hasOwn(messages, id)) {
			subset[id] = messages[id];
		}
	}
	const output = `/*eslint-disable*/export const messages=${JSON.stringify(subset)};\n`;
	writeFileSync(join(localesDir, entry.name, "server-messages.mjs"), output, "utf8");
	generatedCount += 1;
}

if (generatedCount === 0) {
	throw new Error("No locale directories found under src/locales.");
}
