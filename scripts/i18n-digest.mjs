#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { createLunaria } from "@lunariajs/core";
import { po } from "gettext-parser";

import { buildMessage, catalogKeys, weekCutoff } from "./i18n-digest-message.mjs";

const SOURCE_CATALOG = "packages/admin/src/locales/en/messages.po";

const keyId = (key) => key.join("\u0004");
const parseKeys = (contents) => catalogKeys(po.parse(contents).translations);

function git(...args) {
	return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}

function resolveBase(since) {
	if (since === "last-release") {
		const tag = git("describe", "--tags", "--abbrev=0", "--match", "emdash@*", "HEAD");
		return { rev: tag, release: tag.slice("emdash@".length) };
	}
	if (since === "week") {
		const cutoff = weekCutoff(Date.now()).toISOString();
		const rev = git("rev-list", "-1", "--first-parent", `--before=${cutoff}`, "HEAD");
		if (!rev)
			throw new Error(`No commit before ${cutoff}. A shallow clone has no history to compare.`);
		return { rev, since: cutoff.slice(0, 10) };
	}
	throw new Error(`Unknown --since value "${since}". Use "week" or "last-release".`);
}

async function main(args) {
	const { values } = parseArgs({ args, options: { since: { type: "string", default: "week" } } });
	const base = resolveBase(values.since);

	const before = new Set(parseKeys(git("show", `${base.rev}:${SOURCE_CATALOG}`)).map(keyId));
	const current = parseKeys(await readFile(SOURCE_CATALOG, "utf8"));
	const newStrings = current.filter((key) => !before.has(keyId(key)));
	if (newStrings.length === 0) {
		console.log(`No new strings since ${base.release ?? base.rev}. Nothing to post.`);
		return;
	}

	const lunaria = await createLunaria({ logLevel: "error" });
	const [entry] = await lunaria.getFullStatus();
	const locales = entry.localizations.map((localization) => ({
		lang: localization.lang,
		path: localization.path,
		missing: localization.status === "missing" ? current.length : localization.missingKeys.length,
	}));

	const roleId = process.env.DISCORD_ROLE_ID || undefined;
	const message = buildMessage({
		count: newStrings.length,
		locales,
		release: base.release,
		since: base.since,
		roleId,
	});
	const [embed] = message.embeds;
	console.log(
		[message.content, `**${embed.title}**`, embed.description].filter(Boolean).join("\n"),
	);

	const webhook = process.env.DISCORD_WEBHOOK_URL;
	if (!webhook) {
		console.log("\nDISCORD_WEBHOOK_URL is not set. Printed the message instead of posting it.");
		return;
	}
	const response = await fetch(webhook, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			...message,
			allowed_mentions: { parse: [], roles: roleId ? [roleId] : [] },
		}),
	});
	if (!response.ok) {
		throw new Error(`Discord webhook returned ${response.status}: ${await response.text()}`);
	}
}

const scriptPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (scriptPath === import.meta.url) {
	process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
	await main(process.argv.slice(2));
}
