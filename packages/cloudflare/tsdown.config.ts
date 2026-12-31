import { defineConfig } from "tsdown";

export default defineConfig({
	entry: [
		"src/index.ts",
		"src/db/d1.ts",
		"src/db/d1-migrations.ts",
		"src/db/hyperdrive.ts",
		"src/db/hyperdrive-migrations.ts",
		"src/db/do.ts",
		"src/db/do-sql.ts",
		"src/db/playground.ts",
		"src/db/playground-middleware.ts",
		"src/storage/r2.ts",
		"src/image-endpoint.ts",
		"src/auth/index.ts",
		"src/sandbox/index.ts",
		"src/sandbox/bridge.ts",
		"src/worker.ts",
		// Co-editing room host (loaded via virtual:emdash/rooms)
		"src/rooms/host.ts",
		// Its own module, so in development `EmDashRoom` stays the same class when Astro re-evaluates
		// the Worker entry. The Cloudflare Vite plugin replaces a Durable Object's instance, and the
		// tokens it holds in memory, whenever its class changes.
		"src/rooms/object.ts",
		"src/plugins/index.ts",
		// Standalone entry: cloudflareEmail() descriptors reference this module
		// as their `entrypoint`, so the astro integration can statically import
		// `createPlugin` from it (#1721).
		"src/plugins/cloudflare-email.ts",
		"src/plugins/cloudflare-email-env.ts",
		"src/plugins/ai-search.ts",
		"src/plugins/ai-search-admin.tsx",

		// Media provider runtimes
		"src/media/images-runtime.ts",
		"src/media/stream-runtime.ts",
		// Object cache backend (KV)
		"src/cache/kv.ts",
		// Provider for `emdash-fleet`; runs on the operator's machine, not in a Worker
		"src/fleet/index.ts",
	],
	format: ["esm"],
	dts: true,
	clean: true,
	// @astrojs/cloudflare's server entrypoint and `astro/app/entrypoint` both
	// resolve the build-time `virtual:astro:app` module — only available in the
	// consuming app's Astro build, never here. Keep them external so the bare
	// imports survive to be resolved downstream.
	external: [
		"cloudflare:workers",
		"cloudflare:email",
		/^@astrojs\/cloudflare/,
		/^astro($|\/)/,
		/^astro:/,
		/^virtual:emdash\//,
	],
});
