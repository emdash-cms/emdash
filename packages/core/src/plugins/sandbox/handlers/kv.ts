import { OptionsRepository } from "../../../database/repositories/options.js";
import { PluginStorageRepository } from "../../../database/repositories/plugin-storage.js";
import { createKVAccess } from "../../context.js";
import { createSettingsAccess } from "../../settings.js";
import { optionalString, requireExpectedRevision, requireString } from "./args.js";
import type { PluginOperationContext, PluginOperationHandler } from "./types.js";

const SETTINGS_KEY_PREFIX = "settings:";

function isSettingsKey(key: string): boolean {
	return key.startsWith(SETTINGS_KEY_PREFIX);
}

function settingName(key: string): string {
	return key.slice(SETTINGS_KEY_PREFIX.length);
}

function kvAccess({ plugin, host }: PluginOperationContext) {
	return createKVAccess(new OptionsRepository(host.db), plugin.pluginId);
}

async function settingsAccess({ plugin, host }: PluginOperationContext) {
	const keys = await host.settingsEncryptionKeys?.();
	return createSettingsAccess(
		new OptionsRepository(host.db),
		plugin.pluginId,
		plugin.settingsSchema ?? {},
		keys,
		plugin.secretRedactor.add,
	);
}

function observeSecretSetting(context: PluginOperationContext, key: string, value: unknown): void {
	const name = settingName(key);
	if (context.plugin.settingsSchema?.[name]?.type === "secret" && typeof value === "string") {
		context.plugin.secretRedactor.add(name, value);
	}
}

async function deleteLegacySetting({ plugin, host }: PluginOperationContext, key: string) {
	const result = await host.db
		.deleteFrom("_plugin_storage")
		.where("plugin_id", "=", plugin.pluginId)
		.where("collection", "=", "__kv")
		.where("id", "=", key)
		.executeTakeFirst();
	return BigInt(result.numDeletedRows) > 0n;
}

async function kvGet(context: PluginOperationContext, key: string): Promise<unknown> {
	if (!isSettingsKey(key)) return kvAccess(context).get(key);
	const settingValue = await (await settingsAccess(context)).get(settingName(key));
	if (settingValue !== null) return settingValue;
	const row = await context.host.db
		.selectFrom("_plugin_storage")
		.where("plugin_id", "=", context.plugin.pluginId)
		.where("collection", "=", "__kv")
		.where("id", "=", key)
		.select("data")
		.executeTakeFirst();
	if (!row) return null;
	try {
		const value: unknown = JSON.parse(row.data);
		observeSecretSetting(context, key, value);
		return value;
	} catch {
		observeSecretSetting(context, key, row.data);
		return row.data;
	}
}

async function kvSet(context: PluginOperationContext, key: string, value: unknown): Promise<void> {
	if (isSettingsKey(key)) {
		await (await settingsAccess(context)).set(settingName(key), value);
		await deleteLegacySetting(context, key);
		return;
	}
	await kvAccess(context).set(key, value);
}

async function kvGetVersioned(context: PluginOperationContext, key: string) {
	if (!isSettingsKey(key)) return kvAccess(context).getVersioned(key);
	const value = await (await settingsAccess(context)).getVersioned(settingName(key));
	if (value !== null) return value;
	const legacy = await new PluginStorageRepository(
		context.host.db,
		context.plugin.pluginId,
		"__kv",
		[],
	).getVersioned(key);
	if (legacy) observeSecretSetting(context, key, legacy.value);
	return legacy;
}

async function kvCompareAndSet(
	context: PluginOperationContext,
	key: string,
	expectedRevision: string | null,
	value: unknown,
) {
	if (!isSettingsKey(key)) return kvAccess(context).compareAndSet(key, expectedRevision, value);
	const result = await (
		await settingsAccess(context)
	).compareAndSet(settingName(key), expectedRevision, value);
	if (result.applied) await deleteLegacySetting(context, key);
	return result;
}

async function kvCompareAndDelete(
	context: PluginOperationContext,
	key: string,
	expectedRevision: string,
) {
	if (!isSettingsKey(key)) return kvAccess(context).compareAndDelete(key, expectedRevision);
	const result = await (
		await settingsAccess(context)
	).compareAndDelete(settingName(key), expectedRevision);
	if (result.applied) await deleteLegacySetting(context, key);
	return result;
}

async function kvDelete(context: PluginOperationContext, key: string): Promise<boolean> {
	if (!isSettingsKey(key)) return kvAccess(context).delete(key);
	const optionDeleted = await (await settingsAccess(context)).delete(settingName(key));
	const legacyDeleted = await deleteLegacySetting(context, key);
	return optionDeleted || legacyDeleted;
}

async function kvList(
	context: PluginOperationContext,
	prefix: string,
): Promise<Array<{ key: string; value: unknown }>> {
	const includesSettings =
		SETTINGS_KEY_PREFIX.startsWith(prefix) || prefix.startsWith(SETTINGS_KEY_PREFIX);
	if (!includesSettings) return kvAccess(context).list(prefix);
	const rows = await context.host.db
		.selectFrom("_plugin_storage")
		.where("plugin_id", "=", context.plugin.pluginId)
		.where("collection", "=", "__kv")
		.where("id", "like", "settings:%")
		.select(["id", "data"])
		.execute();
	const entries = new Map<string, unknown>(
		rows
			.filter((row) => isSettingsKey(row.id) && row.id.startsWith(prefix))
			.map((row): [string, unknown] => [row.id, JSON.parse(row.data)]),
	);
	const kv = createKVAccess(
		new OptionsRepository(context.host.db),
		context.plugin.pluginId,
		await settingsAccess(context),
	);
	for (const { key, value } of await kv.list(prefix)) entries.set(key, value);
	for (const [key, value] of entries) {
		if (isSettingsKey(key)) observeSecretSetting(context, key, value);
	}
	return Array.from(entries, ([key, value]) => ({ key, value }));
}

function settingsKey(args: Record<string, unknown>): string {
	return `${SETTINGS_KEY_PREFIX}${requireString(args, "key")}`;
}

export const kvHandlers = {
	"kv/get": (args, context) => kvGet(context, requireString(args, "key")),
	"kv/set": (args, context) => kvSet(context, requireString(args, "key"), args.value),
	"kv/getVersioned": (args, context) => kvGetVersioned(context, requireString(args, "key")),
	"kv/compareAndSet": (args, context) =>
		kvCompareAndSet(context, requireString(args, "key"), requireExpectedRevision(args), args.value),
	"kv/compareAndDelete": (args, context) =>
		kvCompareAndDelete(
			context,
			requireString(args, "key"),
			requireString(args, "expectedRevision"),
		),
	"kv/delete": (args, context) => kvDelete(context, requireString(args, "key")),
	"kv/list": (args, context) => kvList(context, optionalString(args, "prefix") ?? ""),

	"settings/get": (args, context) => kvGet(context, settingsKey(args)),
	"settings/set": (args, context) => kvSet(context, settingsKey(args), args.value),
	"settings/getVersioned": (args, context) => kvGetVersioned(context, settingsKey(args)),
	"settings/compareAndSet": (args, context) =>
		kvCompareAndSet(context, settingsKey(args), requireExpectedRevision(args), args.value),
	"settings/compareAndDelete": (args, context) =>
		kvCompareAndDelete(context, settingsKey(args), requireString(args, "expectedRevision")),
	"settings/delete": (args, context) => kvDelete(context, settingsKey(args)),
	"settings/list": async (args, context) => {
		const entries = await kvList(
			context,
			`${SETTINGS_KEY_PREFIX}${optionalString(args, "prefix") ?? ""}`,
		);
		return entries.map(({ key, value }) => ({ key: settingName(key), value }));
	},
} satisfies Record<string, PluginOperationHandler>;
