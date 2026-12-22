import { afterEach, describe, expect, it, vi } from "vitest";
import { cdp, type Locator } from "vitest/browser";

import "../../dist/styles.css";
import { ContentSettingsPanel } from "../../src/components/ContentSettingsPanel.js";
import { render } from "../utils/render.js";

vi.mock("../../src/lib/api.js", async () => {
	const actual = await vi.importActual("../../src/lib/api.js");
	return {
		...actual,
		fetchBylines: vi.fn(async () => ({ items: [], nextCursor: null })),
	};
});

vi.mock("../../src/components/RouterLinkButton.js", () => ({ RouterLinkButton: () => null }));

afterEach(async () => {
	await cdp().send("Emulation.setEmulatedMedia", { features: [] });
});

async function heightTransitionsOnToggle(trigger: Locator) {
	const transitions = new Set<Animation>();
	trigger.element().click();
	const start = performance.now();
	await new Promise<void>((resolve) => {
		function sample() {
			const id = trigger.element().getAttribute("aria-controls");
			const panel = id ? document.getElementById(id) : null;
			for (const animation of panel?.getAnimations() ?? []) {
				if (animation instanceof CSSTransition && animation.transitionProperty === "height")
					transitions.add(animation);
			}
			if (performance.now() - start < 250) requestAnimationFrame(sample);
			else resolve();
		}
		requestAnimationFrame(sample);
	});
	return transitions.size;
}

async function renderContentDates() {
	const screen = await render(
		<ContentSettingsPanel
			tab={null}
			onTabSelect={vi.fn()}
			collection="posts"
			item={{
				id: "item-1",
				type: "posts",
				slug: "my-post",
				status: "draft",
				data: { title: "My Post" },
				authorId: null,
				createdAt: "2025-01-15T10:30:00Z",
				updatedAt: "2025-01-15T10:30:00Z",
				publishedAt: null,
				scheduledAt: null,
				liveRevisionId: null,
				draftRevisionId: null,
			}}
			slug="my-post"
			onSlugChange={vi.fn()}
			status="draft"
			supportsDrafts
			isLive={false}
			hasPendingChanges={false}
			supportsRevisions={false}
			activeBylines={[]}
			onBylinesChange={vi.fn()}
			hasSeo={false}
			portableTextEditor={null}
			blockSidebarPanel={null}
			onBlockSidebarClose={vi.fn()}
			onBlockSidebarDelete={vi.fn()}
		/>,
	);
	const trigger = screen.getByRole("button", { name: "Created and updated" });
	return { trigger, opened: screen.getByText("Created", { exact: true }) };
}

describe("sidebar disclosure motion", () => {
	it("content dates open without a height transition when reduced motion is requested", async () => {
		await cdp().send("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-motion", value: "reduce" }],
		});
		const { trigger, opened } = await renderContentDates();

		expect(await heightTransitionsOnToggle(trigger)).toBe(0);
		await expect.element(opened).toBeVisible();
	});

	it("content dates animate their height when motion is allowed", async () => {
		await cdp().send("Emulation.setEmulatedMedia", {
			features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
		});
		const { trigger } = await renderContentDates();

		expect(await heightTransitionsOnToggle(trigger)).toBeGreaterThan(0);
	});
});
