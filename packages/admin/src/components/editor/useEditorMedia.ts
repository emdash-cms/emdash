import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { fetchMediaItem } from "../../lib/api/media.js";
import { getMediaPreviewUrl } from "../../lib/media-utils.js";

/**
 * A transparent pixel for an image that isn't ready to load. An `<img>` with
 * alt text and no `src` is drawn as a broken image and ignores its
 * `aspect-ratio`, which would move the text around it.
 */
export const BLANK_IMAGE_SRC =
	"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const SCROLLING_OVERFLOW_REGEX = /auto|scroll|overlay/;

function scrollContainer(element: Element): Element | null {
	for (let node = element.parentElement; node; node = node.parentElement) {
		if (SCROLLING_OVERFLOW_REGEX.test(getComputedStyle(node).overflowY)) return node;
	}
	return null;
}

/**
 * True once the element has come within a screen of where its scroll
 * container, or else the viewport, is showing. The editor scrolls inside its
 * own container, and a margin on the viewport doesn't reach past that.
 */
function useNearViewport(ref: React.RefObject<Element | null>): boolean {
	const [near, setNear] = React.useState(false);
	React.useEffect(() => {
		const element = ref.current;
		if (!element || near) return;
		if (typeof IntersectionObserver === "undefined") {
			setNear(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ root: scrollContainer(element), rootMargin: "100% 0px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, near]);
	return near;
}

/**
 * The address to show for a local media node, and whether the node has come
 * near the viewport.
 *
 * The media item carries the content hash that makes a replaced file show its
 * new bytes, so `url` stays null until the item arrives, rather than loading
 * the file once without the hash and again with it. The lookup starts only
 * once the node is near the viewport. If it fails, `url` is the stored address.
 */
export function useEditorMedia(
	ref: React.RefObject<Element | null>,
	mediaId: string | null,
	storedSrc: string,
): { near: boolean; url: string | null } {
	const near = useNearViewport(ref);
	const query = useQuery({
		queryKey: ["media", mediaId],
		queryFn: ({ signal }) => fetchMediaItem(mediaId!, { signal }),
		enabled: mediaId !== null && near,
	});
	// A first failure is enough; waiting out the retries would hold the image back.
	const settled = mediaId === null || query.isSuccess || query.isError || query.failureCount > 0;
	const url = settled
		? getMediaPreviewUrl(query.data?.url || storedSrc, query.data?.contentHash)
		: null;
	return { near, url };
}
