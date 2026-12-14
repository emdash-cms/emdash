import { describe, expect, it, vi } from "vitest";

type Face = { style: string; meta: { subset: string } };

const googleFaces: Record<string, Face[]> = {
	"Noto Sans": ["italic", "normal"].flatMap((style) =>
		["cyrillic-ext", "cyrillic", "greek", "latin-ext", "latin"].map((subset) => ({
			style,
			meta: { subset },
		})),
	),
	"Noto Sans Arabic": [
		{ style: "normal", meta: { subset: "arabic" } },
		{ style: "normal", meta: { subset: "latin" } },
	],
};

vi.mock("astro/config", () => ({
	fontProviders: {
		google: () => ({
			name: "google",
			resolveFont: async ({ familyName }: { familyName: string }) => ({
				fonts: googleFaces[familyName] ?? [],
			}),
		}),
	},
}));

const { notoSans } = await import("../../../../src/astro/integration/font-provider.js");

async function resolvedFaces(scripts?: string[]) {
	const result = await notoSans({ scripts }).resolveFont({
		familyName: "Noto Sans",
		weights: ["100 900"],
		styles: ["normal", "italic"],
		subsets: ["latin"],
		formats: ["woff2"],
		options: undefined,
	} as never);
	return (result?.fonts ?? []) as Face[];
}

describe("notoSans font provider", () => {
	it.each([
		["Noto Sans alone", undefined, googleFaces["Noto Sans"]!],
		[
			"extra scripts",
			["arabic"],
			[...googleFaces["Noto Sans"]!, googleFaces["Noto Sans Arabic"]![0]!],
		],
	])(
		"lists the upright Latin face first, which Astro measures for the fallback, with %s",
		async (_, scripts, faces) => {
			const resolved = await resolvedFaces(scripts);

			expect(resolved[0]).toEqual({ style: "normal", meta: { subset: "latin" } });
			expect(resolved.slice(1)).toEqual(faces);
		},
	);
});
