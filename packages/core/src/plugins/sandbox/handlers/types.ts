import type { CompiledQuery, Kysely } from "kysely";

import type { ParsedEncryptionKey } from "../../../config/secrets.js";
import type { Database } from "../../../database/types.js";
import type { I18nConfig } from "../../../i18n/config.js";
import type { ContentActionCallbacks, ContentWriteGuard } from "../../context.js";
import type { PluginSecretRedactor } from "../../secret-redactor.js";
import type { SettingField, SiteInfo, TaxonomyAccessWithWrite } from "../../types.js";
import type { PluginOperationInput, PluginOperationName } from "../operations.js";
import type {
	SandboxCommentModerateCallback,
	SandboxContentCreateCallback,
	SandboxEmailMessage,
} from "../types.js";

/** The plugin calling an operation, as authenticated by its transport. */
export interface PluginOperationCaller {
	pluginId: string;
	capabilities: readonly string[];
	allowedHosts: readonly string[];
	storageCollections: readonly string[];
	storageConfig?: Record<
		string,
		{ indexes?: Array<string | string[]>; uniqueIndexes?: Array<string | string[]> }
	>;
	settingsSchema?: Record<string, SettingField>;
	secretRedactor: PluginSecretRedactor;
	i18nConfig?: I18nConfig | null;
	siteInfo?: SiteInfo;
	basePath?: string;
	/**
	 * The invocation the call belongs to, when the transport knows it. When
	 * unset, an operation that takes an `invocationId` argument uses that.
	 */
	invocationId?: string;
}

/** Media object storage as the operations need it. */
export interface PluginMediaStorage {
	download(key: string): Promise<{
		body: ReadableStream<Uint8Array>;
		contentType: string;
		size: number;
	}>;
	upload?(options: { key: string; body: Uint8Array; contentType: string }): Promise<unknown>;
	delete?(key: string): Promise<unknown>;
}

/** What differs between the platforms that run sandboxed plugins. */
export interface PluginOperationHost {
	db: Kysely<Database>;
	/** Runs the queries as one database round trip, where the database supports it. */
	batch?: (queries: CompiledQuery[]) => Promise<void>;
	/** Keys for encrypted plugin settings; `undefined` resolves them from the environment. */
	settingsEncryptionKeys?: () => Promise<ParsedEncryptionKey[] | null | undefined>;
	mediaStorage: PluginMediaStorage | null;
	/** Error message when an upload finds no media storage. */
	missingMediaStorageMessage: string;
	/** The outbound HTTP transport; `undefined` uses plugin HTTP access's address-checked transport. Throws when it is unavailable. */
	httpFetch?: () => typeof globalThis.fetch | undefined;
	/** Sends the message; resolves `false` when no email provider is configured. */
	sendEmail: (message: SandboxEmailMessage, pluginId: string) => Promise<boolean>;
	cronReschedule?: () => void;
	now?: () => Date;
	beforeContentWrite?: ContentWriteGuard;
	contentCreate: () => SandboxContentCreateCallback | null;
	contentActions: () => ContentActionCallbacks | null;
	taxonomyWrite: () => TaxonomyAccessWithWrite | null;
	commentModerate: () => SandboxCommentModerateCallback | null;
}

export interface PluginOperationContext {
	plugin: PluginOperationCaller;
	host: PluginOperationHost;
}

export type PluginOperationArgs = Record<string, unknown>;

/** Runs an operation on input the dispatcher has already parsed. */
export type PluginOperationHandler<N extends PluginOperationName = PluginOperationName> = (
	input: PluginOperationInput<N>,
	context: PluginOperationContext,
) => unknown;

export type PluginOperationHandlers = {
	[N in PluginOperationName]: PluginOperationHandler<N>;
};
