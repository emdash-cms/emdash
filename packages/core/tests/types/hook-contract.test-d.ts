import { expectTypeOf, it } from "vitest";
import { z } from "zod";

import type {
	ActorInfo,
	CommentModerateEvent,
	ContentDeleteEvent,
	ContentHookEvent,
	ContentStateChangeEvent,
	PageMetadataEvent,
	PublicPageContext,
} from "../../src/index.js";
import type { MediaAfterUploadEvent } from "../../src/plugin-types.js";
import { definePluginHook, field, type PayloadOf } from "../../src/plugins/hook-contract.js";

it("makes a field optional only when registering does not grant its capability", () => {
	const declaration = definePluginHook({
		name: "example",
		register: "content:write",
		payload: {
			always: field(z.string()),
			implied: field(z.string(), { requires: "content:read" }),
			registered: field(z.string(), { requires: "content:write" }),
			extra: field(z.string(), { requires: "bylines:read" }),
			maybe: field(z.number().optional()),
		},
		result: null,
	});
	expectTypeOf<PayloadOf<typeof declaration>>().toEqualTypeOf<{
		always: string;
		implied: string;
		registered: string;
		extra?: string;
		maybe?: number;
	}>();
});

it("requires every declaration to state its registration capability", () => {
	// @ts-expect-error -- register is required, even when it is null
	definePluginHook({ name: "example", payload: {}, result: null });
});

it("derives the exported event types from the declarations", () => {
	expectTypeOf<ContentHookEvent["content"]>().toEqualTypeOf<Record<string, unknown>>();
	expectTypeOf<ContentHookEvent["actor"]>().toEqualTypeOf<ActorInfo | undefined>();
	expectTypeOf<ContentDeleteEvent["actor"]>().toEqualTypeOf<ActorInfo | undefined>();
	expectTypeOf<ContentStateChangeEvent["actor"]>().toEqualTypeOf<ActorInfo | undefined>();
	expectTypeOf<MediaAfterUploadEvent["actor"]>().toEqualTypeOf<ActorInfo | undefined>();
	expectTypeOf<CommentModerateEvent["priorApprovedCount"]>().toEqualTypeOf<number>();
	expectTypeOf<PageMetadataEvent["page"]>().toEqualTypeOf<
		PublicPageContext & { preview: boolean }
	>();
});
