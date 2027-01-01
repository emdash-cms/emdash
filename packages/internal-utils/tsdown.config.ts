import { defineConfig } from "tsdown";

export default defineConfig({
	entry: [
		"src/slugify.ts",
		"src/slugify-identifier.ts",
		"src/html-block.ts",
		"src/portable-text-table.ts",
		"src/video-block.ts",
		"src/editorial-anchors.ts",
		"src/portable-text-links.ts",
		"src/co-editing-types.ts",
		"src/json-values.ts",
		"src/portable-text-marks.ts",
		"src/api-path.ts",
		"src/profile-link-validation.ts",
	],
	format: ["esm"],
	dts: true,
	clean: true,
});
