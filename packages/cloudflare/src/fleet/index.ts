import type { FleetProvider } from "@emdash-cms/fleet";

import { createCloudflareProvider, type CloudflareFleetOptions } from "./provider.js";

export type { RequestBudget } from "./api.js";
export type { CloudflareFleetOptions } from "./provider.js";

/**
 * The fleet provider for Cloudflare: a Worker, a D1 database, an R2 bucket, a
 * KV namespace for sessions, a Cron Trigger and a custom domain per site. It
 * reads its token from `CLOUDFLARE_API_TOKEN`.
 */
export function cloudflare(options: CloudflareFleetOptions): FleetProvider {
	return createCloudflareProvider(options);
}
