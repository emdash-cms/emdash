import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import { runWithContext } from "../../../src/request-context.js";
import { getSiteSettings } from "../../../src/settings/index.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("site settings and plugin generation", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await waitForDeferredTasks();
		await teardownForDialect(ctx);
	});

	it("reads JSON settings and the plugin marker together without exposing the marker", async () => {
		const options = new OptionsRepository(ctx.db);
		await options.set("site:title", "你好 — EmDash");
		await options.set("site:social", { github: "https://example.test/emdash" });
		await options.set("not-site:title", "Not a site setting");
		await new PluginStateRepository(ctx.db).enable("settings-observer", "1.0.0");
		const callback = vi.fn(async (_generation: bigint) => {});

		const settings = await runWithContext(
			{ editMode: false, db: ctx.db, dbIsIsolated: true, onPluginStateGeneration: callback },
			() => getSiteSettings(),
		);
		await waitForDeferredTasks();

		expect(settings).toEqual({
			title: "你好 — EmDash",
			social: { github: "https://example.test/emdash" },
		});
		expect(callback).toHaveBeenCalledWith(1n);
	});
});
