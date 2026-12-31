import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		globalSetup: ["./tests/helpers/cache-home.ts"],
		include: ["tests/**/*.test.ts"],
	},
});
