import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/document.ts", "src/render.ts"],
	format: ["esm"],
	dts: true,
	clean: true,
});
