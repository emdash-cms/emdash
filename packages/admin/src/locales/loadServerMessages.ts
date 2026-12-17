import type { Messages } from "@lingui/core";

import { DEFAULT_LOCALE } from "./config.js";

const SERVER_LOCALE_LOADERS = import.meta.glob<{ messages: Messages }>("./**/server-messages.mjs");

export async function loadServerMessages(locale: string): Promise<Messages> {
	const key = `./${locale}/server-messages.mjs`;
	const fallbackKey = `./${DEFAULT_LOCALE}/server-messages.mjs`;
	const loader = SERVER_LOCALE_LOADERS[key] ?? SERVER_LOCALE_LOADERS[fallbackKey];
	if (!loader) {
		throw new Error(
			`No server locale catalog found for "${locale}" or "${DEFAULT_LOCALE}". Run \`pnpm locale:compile\` to generate catalogs.`,
		);
	}
	const { messages } = await loader();
	return messages;
}
