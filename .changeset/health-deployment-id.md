---
"emdash": minor
---

Adds a `deploymentId` field to `/_emdash/api/health`, so a deploy script or a monitor can tell which deployment a site is running, including after a deploy that keeps the EmDash version.

On Cloudflare, the field is the Worker's version ID. It appears once the Worker has a version metadata binding named `CF_VERSION_METADATA`. Add it under `worker.env` in `cloudflare.config.ts`:

```ts
CF_VERSION_METADATA: bindings.versionMetadata(),
```

A project that still uses `wrangler.jsonc` adds `"version_metadata": { "binding": "CF_VERSION_METADATA" }` instead.

On other platforms, set the `EMDASH_DEPLOYMENT_ID` environment variable to an identifier of the deployment, such as a commit hash. Without the binding or the variable, the response is the same as before.
