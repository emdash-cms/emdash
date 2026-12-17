import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/cli.ts", "src/conformance/index.ts"],
	format: ["esm"],
	dts: true,
	clean: true,
	platform: "node",
	target: "node22",
});
