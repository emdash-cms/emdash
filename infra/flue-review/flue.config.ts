import { defineConfig } from "@flue/cli/config";

export default defineConfig({});

export const vite = {
	environments: {
		emdash_flue_review: {
			optimizeDeps: {
				// Without its own entry, the dep optimizer splits zod/v4 core and
				// classic into chunks that import each other, and `flue dev` fails
				// with "(0, __vite_ssr_import_1__.Gn) is not a function".
				include: ["agents > zod"],
			},
		},
	},
};
