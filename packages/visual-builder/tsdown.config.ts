import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/document.ts"],
	format: ["esm"],
	dts: true,
	clean: true,
});
