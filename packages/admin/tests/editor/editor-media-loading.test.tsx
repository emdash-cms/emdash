import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/api/media.js", async () => {
	const actual = await vi.importActual<typeof import("../../src/lib/api/media.js")>(
		"../../src/lib/api/media.js",
	);
	return { ...actual, fetchMediaItem: vi.fn() };
});

import "../../dist/styles.css";
import { TopBlockDocument } from "../../src/components/editor/EmbedBlockShell.js";
import { ImageExtension } from "../../src/components/editor/ImageNode.js";
import { VideoExtension } from "../../src/components/editor/VideoNode.js";
import { fetchMediaItem, type LocalMediaItem } from "../../src/lib/api/media.js";
import { render } from "../utils/render.js";

const storedUrl = (index: number) => `/_emdash/api/media/file/photo-${index}.jpg`;
const hashedUrl = (index: number) => `${storedUrl(index)}?_emdash_media=sha1%3Ahash-${index}`;

function mediaItem(index: number, contentHash = `sha1:hash-${index}`): LocalMediaItem {
	return {
		id: `media-${index}`,
		filename: `photo-${index}.jpg`,
		mimeType: "image/jpeg",
		url: storedUrl(index),
		storageKey: `photo-${index}.jpg`,
		size: 1024,
		width: 600,
		height: 400,
		status: "ready",
		authorId: null,
		folderId: null,
		createdAt: "2026-09-03T10:00:00.000Z",
		contentHash,
	};
}

function imageNode(index: number) {
	return {
		type: "image",
		attrs: {
			src: storedUrl(index),
			alt: `Photo ${index}`,
			mediaId: `media-${index}`,
			provider: "local",
			width: 600,
			height: 400,
		},
	};
}

function TestEditor({
	count,
	queryClient,
	content,
	scrollHeight,
}: {
	count?: number;
	queryClient: QueryClient;
	content?: object[];
	/** Puts the editor in a scroll container of this height, as the admin does. */
	scrollHeight?: number;
}) {
	const editor = useEditor({
		extensions: [
			StarterKit.configure({ document: false }),
			TopBlockDocument,
			ImageExtension,
			VideoExtension,
		],
		content: {
			type: "doc",
			content: content ?? Array.from({ length: count ?? 1 }, (_, index) => imageNode(index)),
		},
		immediatelyRender: true,
	});
	if (!editor) return null;
	return (
		<QueryClientProvider client={queryClient}>
			<div
				style={{ width: 640, height: scrollHeight, overflowY: scrollHeight ? "auto" : undefined }}
			>
				<EditorContent editor={editor} />
			</div>
		</QueryClientProvider>
	);
}

function newQueryClient(retry: number | false = false) {
	return new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 60_000 } } });
}

const image = (index: number) => {
	const element = document.querySelector<HTMLImageElement>(`img[alt="Photo ${index}"]`);
	if (!element) throw new Error(`No image for Photo ${index}`);
	return element;
};

describe("Editor media loading", () => {
	beforeEach(() => {
		vi.mocked(fetchMediaItem).mockReset();
	});

	it("loads an image's file once, with its content hash, not once without it and again with it", async () => {
		let resolve: (item: LocalMediaItem) => void = () => {};
		vi.mocked(fetchMediaItem).mockReturnValue(
			new Promise<LocalMediaItem>((done) => {
				resolve = done;
			}),
		);

		void render(<TestEditor queryClient={newQueryClient()} />);
		await vi.waitFor(() => expect(fetchMediaItem).toHaveBeenCalledTimes(1));

		// While the media item is on its way, the plain file address must not be requested.
		expect(image(0).getAttribute("src")).not.toBe(storedUrl(0));
		expect(image(0).getAttribute("src")).toMatch(/^data:/);

		resolve(mediaItem(0));
		await vi.waitFor(() => expect(image(0).getAttribute("src")).toBe(hashedUrl(0)));
		expect(fetchMediaItem).toHaveBeenCalledTimes(1);
	});

	it("keeps the box an image's attributes give it while it waits for its media item", async () => {
		vi.mocked(fetchMediaItem).mockReturnValue(new Promise<LocalMediaItem>(() => {}));

		void render(<TestEditor queryClient={newQueryClient()} />);
		await vi.waitFor(() => expect(fetchMediaItem).toHaveBeenCalledTimes(1));

		const box = image(0).getBoundingClientRect();
		expect(box.width).toBeCloseTo(600, 0);
		expect(box.height).toBeCloseTo(400, 0);
	});

	it("does not look up or load the images below the fold until they come near", async () => {
		vi.mocked(fetchMediaItem).mockImplementation(async (id) =>
			mediaItem(Number(id.replace("media-", ""))),
		);

		void render(<TestEditor queryClient={newQueryClient()} count={30} />);
		await vi.waitFor(() => expect(image(0).getAttribute("src")).toBe(hashedUrl(0)));

		const looked = vi.mocked(fetchMediaItem).mock.calls.length;
		expect(looked).toBeGreaterThan(0);
		expect(looked).toBeLessThan(12);
		expect(vi.mocked(fetchMediaItem)).not.toHaveBeenCalledWith("media-29", expect.anything());
		expect(image(29).getAttribute("src")).toMatch(/^data:/);

		image(29).scrollIntoView();
		await vi.waitFor(() => expect(image(29).getAttribute("src")).toBe(hashedUrl(29)));
		expect(vi.mocked(fetchMediaItem)).toHaveBeenCalledWith("media-29", expect.anything());
		expect(vi.mocked(fetchMediaItem).mock.calls.filter(([id]) => id === "media-29")).toHaveLength(
			1,
		);
	});

	it("looks a screen ahead inside the editor's own scroll container", async () => {
		vi.mocked(fetchMediaItem).mockImplementation(async (id) =>
			mediaItem(Number(id.replace("media-", ""))),
		);

		void render(<TestEditor queryClient={newQueryClient()} count={30} scrollHeight={600} />);

		// Two images fill the 600px container; a screen ahead of it reaches a third.
		await vi.waitFor(() => expect(image(2).getAttribute("src")).toBe(hashedUrl(2)));
		expect(vi.mocked(fetchMediaItem).mock.calls.length).toBeLessThan(8);
		expect(vi.mocked(fetchMediaItem)).not.toHaveBeenCalledWith("media-29", expect.anything());
	});

	it("shows the new file when a replaced media item's content hash changes", async () => {
		const queryClient = newQueryClient();
		vi.mocked(fetchMediaItem).mockResolvedValue(mediaItem(0));

		void render(<TestEditor queryClient={queryClient} />);
		await vi.waitFor(() => expect(image(0).getAttribute("src")).toBe(hashedUrl(0)));

		queryClient.setQueryData(["media", "media-0"], mediaItem(0, "sha1:replaced"));
		await vi.waitFor(() =>
			expect(image(0).getAttribute("src")).toBe(`${storedUrl(0)}?_emdash_media=sha1%3Areplaced`),
		);
	});

	it("falls back to the stored address when the media item can't be fetched", async () => {
		vi.mocked(fetchMediaItem).mockRejectedValue(new Error("Not found"));

		void render(<TestEditor queryClient={newQueryClient()} />);

		await vi.waitFor(() => expect(image(0).getAttribute("src")).toBe(storedUrl(0)));
	});

	it("falls back at the first failure, without waiting for the retries", async () => {
		vi.mocked(fetchMediaItem).mockRejectedValue(new Error("Not found"));

		void render(<TestEditor queryClient={newQueryClient(1)} />);

		await vi.waitFor(() => expect(image(0).getAttribute("src")).toBe(storedUrl(0)));
		expect(fetchMediaItem).toHaveBeenCalledTimes(1);
	});

	it("gives a video no address, and no error message, until its media item arrives", async () => {
		let resolve: (item: LocalMediaItem) => void = () => {};
		vi.mocked(fetchMediaItem).mockReturnValue(
			new Promise<LocalMediaItem>((done) => {
				resolve = done;
			}),
		);
		const video = {
			type: "videoBlock",
			attrs: { src: storedUrl(0), mediaId: "media-0", provider: "local" },
		};

		void render(<TestEditor queryClient={newQueryClient()} content={[video]} />);
		await vi.waitFor(() => expect(fetchMediaItem).toHaveBeenCalledTimes(1));

		const player = document.querySelector("video")!;
		expect(player.hasAttribute("src")).toBe(false);
		expect(document.body.textContent).not.toContain("This video can't be played.");

		resolve(mediaItem(0));
		await vi.waitFor(() => expect(player.getAttribute("src")).toBe(hashedUrl(0)));
		expect(fetchMediaItem).toHaveBeenCalledTimes(1);
	});

	it("still reports a video that can't be played once its media item has failed to load", async () => {
		vi.mocked(fetchMediaItem).mockRejectedValue(new Error("Not found"));
		const video = {
			type: "videoBlock",
			attrs: { src: "", mediaId: "media-0", provider: "local" },
		};

		void render(<TestEditor queryClient={newQueryClient()} content={[video]} />);

		await vi.waitFor(() =>
			expect(document.body.textContent).toContain("This video can't be played."),
		);
	});
});
