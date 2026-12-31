import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { definePlugin } from "../../../src/plugins/define-plugin.js";
import type { PublicPageContext } from "../../../src/plugins/types.js";
import { freezeSite, SITE_READ_ONLY_ERROR } from "../../utils/read-only.js";
import { createSandboxTestRuntime } from "../../utils/sandbox-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const page: PublicPageContext = {
	url: "https://example.com/blog/hello",
	path: "/blog/hello",
	locale: null,
	kind: "content",
	pageType: "post",
	title: "Hello World",
	description: null,
	canonical: null,
	image: null,
};

describeEachDialect("page hooks while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await freezeSite(ctx.db);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	it("refuses a page:metadata hook's write and still renders the other contributions", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const { runtime } = createSandboxTestRuntime(ctx.db, {
			plugins: [
				definePlugin({
					id: "view-counter",
					version: "1.0.0",
					hooks: {
						"page:metadata": async (_event, pluginCtx) => {
							await pluginCtx.kv.set(`views:${page.path}`, 1);
							return { kind: "meta", name: "views", content: "1" };
						},
					},
				}),
				definePlugin({
					id: "verification",
					version: "1.0.0",
					hooks: {
						"page:metadata": async () => ({ kind: "meta", name: "verify", content: "token" }),
					},
				}),
			],
		});

		const metadata = await runtime.collectPageMetadata(page);

		expect(metadata).toEqual([{ kind: "meta", name: "verify", content: "token" }]);
		expect(error).toHaveBeenCalledWith(
			'[page:metadata] Plugin "view-counter" error:',
			SITE_READ_ONLY_ERROR.message,
		);
		const stored = await ctx.db
			.selectFrom("options")
			.select("name")
			.where("name", "like", "plugin:view-counter:%")
			.execute();
		expect(stored).toEqual([]);
	});
});
