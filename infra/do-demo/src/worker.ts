import handler from "@astrojs/cloudflare/entrypoints/server";

export { PluginBridge } from "@emdash-cms/cloudflare/sandbox";
// The Durable Object that holds the CMS database. Exported with SQLite
// storage in cloudflare.config.ts.
export { EmDashDB } from "@emdash-cms/cloudflare/db/do-sql";

export default handler;
