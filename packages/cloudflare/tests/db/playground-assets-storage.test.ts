import { describe, expect, it, vi } from "vitest";

import {
	PLAYGROUND_MEDIA_ASSETS,
	PlaygroundAssetsStorage,
} from "../../src/db/playground-assets-storage.js";

function assetResponse() {
	return new Response(new Uint8Array([1]), {
		headers: { "Content-Type": "image/jpeg" },
	});
}

describe("PlaygroundAssetsStorage", () => {
	it("streams an allowlisted Worker Asset through the media storage contract", async () => {
		const fetch = vi.fn().mockResolvedValue(assetResponse());
		const storage = new PlaygroundAssetsStorage({ fetch });
		const asset = PLAYGROUND_MEDIA_ASSETS[0]!;

		const download = await storage.download(asset.storageKey);

		expect(download).toMatchObject({ contentType: asset.mimeType, size: asset.size });
		expect(fetch).toHaveBeenCalledOnce();
		const request = fetch.mock.calls[0]![0] as Request;
		expect(new URL(request.url).pathname).toBe(`/playground-media/${asset.storageKey}`);
		await download.body.cancel();
	});

	it.each(PLAYGROUND_MEDIA_ASSETS.map((asset) => [asset.storageKey]))(
		"requests %s at its own path for download and exists",
		async (storageKey) => {
			const fetch = vi.fn(async () => assetResponse());
			const storage = new PlaygroundAssetsStorage({ fetch });

			const download = await storage.download(storageKey);
			await download.body.cancel();
			await expect(storage.exists(storageKey)).resolves.toBe(true);

			const paths = fetch.mock.calls.map((call) => {
				const request = (call as unknown[])[0] as Request;
				return new URL(request.url).pathname;
			});
			expect(paths).toEqual([`/playground-media/${storageKey}`, `/playground-media/${storageKey}`]);
		},
	);

	it("rejects keys outside the bundled manifest without calling Worker Assets", async () => {
		const fetch = vi.fn();
		const storage = new PlaygroundAssetsStorage({ fetch });

		await expect(storage.download("../server.js")).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("keeps uploads and deletes unavailable", async () => {
		const storage = new PlaygroundAssetsStorage({ fetch: vi.fn() });

		await expect(storage.upload()).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
		await expect(storage.delete()).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
	});
});
