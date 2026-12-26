import { afterEach, expect, it, vi } from "vitest";

import { updateContent } from "../../src/lib/api/content";

afterEach(() => {
	vi.unstubAllGlobals();
});

async function sentBy(input: Parameters<typeof updateContent>[2]) {
	const fetchSpy = vi.fn().mockResolvedValue(
		new Response(JSON.stringify({ data: { item: { id: "01ABC" } } }), {
			headers: { "Content-Type": "application/json" },
		}),
	);
	vi.stubGlobal("fetch", fetchSpy);
	await updateContent("posts", "01ABC", input);
	return JSON.parse(fetchSpy.mock.calls[0]![1].body as string);
}

it("asks the server to keep credits the editor didn't show, also when the last shown one goes", async () => {
	expect(await sentBy({ bylines: [{ bylineId: "sam" }] })).toEqual({
		bylines: [{ bylineId: "sam" }],
		keepHiddenBylines: true,
	});
	expect(await sentBy({ bylines: [] })).toEqual({ bylines: [], keepHiddenBylines: true });
	expect(await sentBy({ slug: "hello" })).toEqual({ slug: "hello" });
});
