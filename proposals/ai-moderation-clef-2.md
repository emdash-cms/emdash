---
title: Support Clef 2 decision model in @emdash-cms/plugin-ai-moderation
type: feature-plan
status: proposed
authors:
  - Kevin Kyburz (@swissky)
discussion: null
initiative: null
created: 2026-12-15
---

# Support Clef 2 decision model in @emdash-cms/plugin-ai-moderation

## Problem and user case

`@emdash-cms/plugin-ai-moderation` classifies incoming comments with `@cf/meta/llama-guard-3-8b` on Cloudflare Workers AI. That integration has four practical limitations for site operators:

- **Fragile prompt framing and parsing.** The plugin concatenates custom categories and the user comment into a single prompt string, strips `<BEGIN/END CONVERSATION>` and `<BEGIN/END UNSAFE CONTENT CATEGORIES>` markers to mitigate prompt injection, and parses a free-text `"safe"` / `"unsafe\nC1,C2"` response (or a JSON wrapper) in `guard.ts`.
- **Binary verdicts without confidence.** Llama Guard only reports whether a category fired. Site owners cannot hold borderline comments for review while blocking clear violations, nor see how certain the model was in the Settings test panel.
- **No model choice.** Operators who want Cloudflare's newer [Clef 2](https://developers.cloudflare.com/workers-ai/models/clef-2/) decision model (`@cf/cloudflare/clef-2`) cannot opt into it without forking the plugin.
- **Custom categories.** Llama Guard was fine-tuned on the MLCommons safety taxonomy, whereas EmDash ships comment-moderation categories (`Spam`, `Toxic Comment`, `Trolling`, `Harassment`, `Hate Speech`, `Misinformation`, `Child Safety`) and lets administrators define custom categories. Clef 2 evaluates an explicit map of typed `noul` (yes/no) questions against a separate `state` payload and returns a probability per category without relying on prompt delimiters.

## Proposed behavior

Add an optional `model` setting to `@emdash-cms/plugin-ai-moderation` with two supported values:

- `"llama-guard-3-8b"` (default, preserving current behavior for all existing sites)
- `"clef-2"` (calls `@cf/cloudflare/clef-2` through the configured Workers AI binding)

### How Clef 2 evaluates a comment

When `model` is `"clef-2"`, the plugin sends one Workers AI request per comment with the comment text as `state` and one `noul` question per active category (any category whose `action` is `"block"` or `"hold"`):

```ts
await ai.run("@cf/cloudflare/clef-2", {
	model: "clef-2",
	state: commentBody,
	questions: {
		C1: {
			type: "noul",
			instructions:
				"Does this comment match Spam: Unsolicited commercial messages, repetitive posts, or comments that exist solely to promote a product, service, or link with no genuine contribution to the discussion?",
		},
		C2: {
			type: "noul",
			instructions:
				"Does this comment match Toxic Comment: Rude, disrespectful, or hostile language intended to upset or demean others, including insults, profanity directed at people, and gratuitously offensive content?",
		},
	},
});
```

Clef 2 returns a probability between `0` and `1` for each question ID under `answers`.

### Mapping probabilities to decisions

The plugin keeps the existing `computeDecision` priority flow and `GuardResult` contract, adding an optional `scores?: Record<string, number>` map on `GuardResult` for diagnostics and the admin test panel:

- A category is flagged when its probability meets or exceeds the configured `threshold` (default `0.5`).
- Flagged categories flow into the existing `block` (spam) and `hold` (pending review) rules in `computeDecision`.
- If a comment triggers no category above `threshold`, `guard.safe` is `true` and existing `autoApproveClean` and collection moderation rules apply unchanged.
- In the **AI Moderation** settings page, administrators can choose the model (`Llama Guard 3 8B` or `Clef 2`) and adjust the Clef 2 probability threshold (`0.05` to `0.95`, default `0.5`). When testing a sample comment in the settings page with Clef 2 active, the test result also displays the per-category probabilities so administrators can tune the threshold against real comments.

## Goals

- Allow sites using `@emdash-cms/plugin-ai-moderation` to opt into `@cf/cloudflare/clef-2` via plugin options or the admin settings page.
- Preserve existing behavior, stored KV settings, and defaults for sites that do not change their configuration.
- Surface per-category probabilities in the settings test endpoint and UI when Clef 2 is selected so operators can calibrate thresholds before relying on them in production.
- Fail safe to `"pending"` when Workers AI returns an error or an invalid/incomplete `answers` payload.

## Non-goals

- Changing the default model away from `"llama-guard-3-8b"` in this proposal. Evaluating whether Clef 2 should become the default can happen in a separate RFC once operators have tested it.
- Image or attachment moderation. EmDash comments are plain text today; adding media inputs to Clef 2 belongs in a follow-up if comments gain attachments.
- Supporting third-party AI Gateway decision models (such as Jev) or arbitrary Workers AI model IDs.
- Adding per-category thresholds or multi-level `score` rubrics in the first iteration. One shared probability threshold keeps configuration simple and reversible.

## Interfaces and compatibility

### Plugin descriptor options (`AIModerationOptions`)

Additive optional fields only:

```ts
export type ModerationModel = "llama-guard-3-8b" | "clef-2";

export interface AIModerationOptions {
	categories?: Category[];
	autoApproveClean?: boolean;
	aiBinding?: string;
	/** Workers AI model used for classification (default: "llama-guard-3-8b") */
	model?: ModerationModel;
	/** Probability threshold for Clef 2 noul answers, in (0, 1) (default: 0.5) */
	threshold?: number;
}
```

### Stored KV data (`config:behavior`)

Extend the existing `config:behavior` object additively:

```ts
interface BehaviorSettings {
	autoApproveClean: boolean;
	model: ModerationModel;
	threshold: number;
}
```

Existing KV entries that only contain `{ autoApproveClean }` fall back to `options.model ?? "llama-guard-3-8b"` and `options.threshold ?? 0.5`. No migration is required.

### `GuardResult` and plugin routes

- `GuardResult` gains `scores?: Record<string, number>`, populated only by Clef 2. Existing consumers reading `safe` and `categories` are unaffected.
- `GET /_emdash/api/plugins/ai-moderation/settings` returns `behavior` including `model` and `threshold`.
- `POST /_emdash/api/plugins/ai-moderation/settings/save` accepts optional `behavior.model` and `behavior.threshold`, validating both against allowed values.
- `POST /_emdash/api/plugins/ai-moderation/settings/test` returns `guard.scores` when Clef 2 ran.

## Errors and edge cases

- **Category count limit:** Clef 2 accepts 1 to 64 questions per request. `settings/save` rejects saving more than 64 active categories (or validates the total category count <= 64) when `model` is `"clef-2"`, and `runClefGuard` throws before calling Workers AI if a programmatic `options.categories` array exceeds 64 active entries.
- **Category ID format:** Clef 2 question IDs allow letters, digits, `_`, `.`, and `-` (max 100 chars). Existing built-in IDs (`C1` to `C7`) and typical custom IDs (`S10`) already satisfy this. `settings/save` validates category IDs against `/^[A-Za-z0-9_.-]{1,10}$/` (preserving the existing 10-char max) so custom IDs cannot break Clef 2 requests. Legacy stored IDs that fail the pattern are mapped through a deterministic sanitized key internally during the request and mapped back to the original category ID in `GuardResult`.
- **Zero active categories:** When all categories have `action: "ignore"`, the plugin skips the Workers AI call for both models, matching current behavior.
- **Malformed or partial responses:** If `response.answers` is missing, not an object, or any requested category ID is missing or not a finite number in `[0, 1]`, `parseClefResponse` throws. The `comment:beforeCreate` hook catches the error, sets `guardError`, and `computeDecision` holds the comment as `"pending"` (fail-safe).
- **Threshold validation:** `threshold` must be a finite number between `0.05` and `0.95` (inclusive). Out-of-range values are rejected by `settings/save` and fall back to `0.5` if invalid in stored KV.
- **Long comments:** Clef 2 has a 65,536-token context window and truncates long text `state` automatically, so oversized comments do not fail the request.
- **TypeScript Workers types:** Until `@cloudflare/workers-types` includes `@cf/cloudflare/clef-2` in `AiModels`, the plugin defines explicit request/response interfaces for Clef 2 locally instead of relying on untyped casts.

## Verification

- **Unit tests (`packages/plugins/ai-moderation/tests/`):**
  - Request builder creates one `noul` question per active category, excludes `"ignore"` categories, handles sanitized keys for legacy IDs, and rejects more than 64 active categories.
  - Response parser flags categories at or above `threshold`, treats values below `threshold` as safe, returns `scores` keyed by original category ID, and throws on missing, NaN, out-of-range, or non-numeric answers.
  - Decision flow holds comments as `"pending"` on Clef 2 errors, blocks on flagged `"block"` categories, holds on flagged `"hold"` categories, and auto-approves clean comments when `autoApproveClean` is enabled.
  - Settings routes preserve backward compatibility when `config:behavior` lacks `model` or `threshold`, validate `model` and `threshold` on save, and return `scores` from `settings/test`.
- **Manual verification on Cloudflare Workers:**
  - Deploy a test site with `@emdash-cms/plugin-ai-moderation` and an `AI` binding, switch to `Clef 2` in the admin settings page, test spam, toxic, and benign comments in the test panel, and verify live comment submission routes to `spam`, `pending`, and `approved` as expected.

## Open questions

1. Should `threshold` also support an explicit `"uncertain"` band (for example, hold for review between `0.35` and `0.70`, block above `0.70`) or is a single threshold per plugin simpler and sufficient?
2. Should we also support `@cf/cloudflare/clef-flash` as a lower-latency option alongside `clef-2`, or start with `clef-2` only?
