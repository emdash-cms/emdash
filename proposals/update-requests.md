---
title: Let a plugin add an update action to the update banner
type: rfc
status: proposed
authors:
  - Daniel Mueller (@danielmlr)
champion: Daniel Mueller (@danielmlr)
sponsor: Daniel Mueller (@danielmlr)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/4540
initiative: https://github.com/emdash-cms/emdash/issues/5544
created: 2026-11-01
---

# Let a plugin add an update action to the update banner

## Summary

A plugin can declare one update action. When a newer EmDash release is available, the update banner on the dashboard shows the action as a button and shows a status line that the plugin reports. Clicking the button calls a private route of the plugin, which does the update in whatever way it supports. Core sends nothing to a repository or a pipeline and holds no secret.

The RFC adds a manifest key, `admin.updateAction`, a host surface for the banner, and the banner states that render it. Nothing changes for a site without such a plugin.

## Problem and user case

Since [#1939](https://github.com/emdash-cms/emdash/pull/1939), the admin dashboard shows a banner when a newer EmDash release is out. The banner tells the admin to update the `emdash` package and redeploy. On Workers or in a container, the running site is a fixed build. It can't install packages, build itself or deploy. [Discussion #1889](https://github.com/emdash-cms/emdash/discussions/1889), which proposed the banner, left out an update button for that reason. For a site owner who isn't the developer, the banner is a dead end.

[Discussion #4540](https://github.com/emdash-cms/emdash/discussions/4540) describes the demand. Someone who had just moved their first site from WordPress to EmDash on Workers asked on Discord how others keep their sites updated, and an agency with many sites wants to start updates without opening a terminal for each one.

How a site gets updated depends on its host and its pipeline, and plugins already cover parts of it. [emdash-updater](https://github.com/swissky/emdash-updater) connects a private GitHub App, commits the new versions, follows the build the hosting reports, and can undo the update. It does this on its own admin page. The banner, meanwhile, still says to update the package and redeploy, so the admin sees two places with two different instructions.

Core shouldn't own the update itself: each host and pipeline needs its own credentials, and status that only the plugin can read. Core can give the plugin the one place where the admin already learns that an update exists.

## Example

A plugin declares the action in its manifest:

```jsonc title="emdash-plugin.jsonc"
"admin": {
	"updateAction": {
		"label": "Update now",
		"route": "update-banner",
		"confirm": {
			"title": "Update EmDash?",
			"text": "This commits the new version to acme/marketing-site. Your hosting deploys it.",
			"confirm": "Update",
			"deny": "Cancel",
		},
	},
}
```

EmDash 1.5.0 is published, and after the update check's release age the banner reads "EmDash 1.5.0 is available (you're running 1.4.0)". The admin calls the plugin's `update-banner` route with `{ type: "update_status" }`. The route answers:

```json
{ "button": "enabled", "status": { "text": "Ready to update from GitHub.", "tone": "info" } }
```

The banner shows Update now next to Release notes and Dismiss, with the status line in place of "Update the emdash package in your project and redeploy". The admin clicks Update now and confirms the dialog. The admin calls the route with `{ type: "update_action" }`, and the plugin commits the update. It answers:

```json
{
	"button": "disabled",
	"status": {
		"text": "Update to 1.5.0 committed. Waiting for the deploy.",
		"tone": "info",
		"link": { "kind": "external", "url": "https://github.com/acme/marketing-site/actions/runs/123" }
	},
	"refreshAfter": 30
}
```

Every 30 seconds the banner asks for the status again while the dashboard is open. Once the deploy finishes and the site runs 1.5.0, the update check no longer reports a newer release and the banner disappears.

## Goals

- A plugin that can update the site offers that update on the banner, where the admin learns about the release.
- The plugin reports what happened after the click, including whether the update is still waiting for a deploy, so the admin isn't left guessing.
- The plugin acts on the version the update check reports, which core passes to it, not on a version from the browser.
- Sandboxed and native plugins can both declare the action, including native plugins with a React admin.
- Nothing changes for a site without such a plugin, and nothing at all with `updateCheck: false`.

## Non-goals

- Doing the update in core: no trigger, no stored request, no secret, no workflow file. The plugin owns all of it.
- Options for `upgrade-emdash` such as installing an exact release, waiting out a release age, or writing a machine-readable summary. They are useful without the banner and go to their own feature plan.
- Knowing before installation whether a release adds migrations or asks for changes to the project. That needs data written at release time and is a separate proposal.
- A CLI command or MCP tool to start an update.
- Showing the banner to some Administrators and not others. See [Open questions](#open-questions).

## Detailed design

### Manifest

`PluginAdminConfig` gains an optional `updateAction`:

```ts
interface PluginUpdateAction {
	/** Button label. */
	label: string;
	/** Name of a private route of this plugin. */
	route: string;
	/** Dialog shown before the action runs. */
	confirm: ConfirmDialog;
}
```

A plugin declares at most one. `confirm` is required, because the action changes the site's code. The manifest schemas in `packages/core/src/plugins/manifest-schema.ts`, `packages/plugin-types` and `packages/plugin-cli` validate it with the same limits as `editorActions`: a label of at most 128 characters, a valid route name, and a confirmation dialog in the existing `ConfirmDialog` shape. `definePlugin()` accepts it for native plugins, with or without `admin.entry`.

The route must be private. EmDash calls it only for a user with `updates:read`, the permission that shows the banner today, and the route's own `permission` applies as for any private route. A plugin that changes the site's code keeps a permission only Administrators hold, such as the default `plugins:manage`.

### Calls

The admin calls the route through the existing plugin route dispatch with one of two inputs:

- `{ type: "update_status" }` when the banner renders with an available update, and again after `refreshAfter`.
- `{ type: "update_action" }` after the admin confirms the dialog.

The host attaches `routeCtx.ui` with a new surface, `core-update-banner`, and the versions from the update check:

```ts
{
	surface: "core-update-banner";
	locale: string;
	direction: "ltr" | "rtl";
	update: {
		current: string;
		latest: string;
	}
}
```

The host reads `update` from the same cached status that `GET /_emdash/api/admin/core-update` serves, with the site's `minimumReleaseAge`. When no update is available, the host refuses both calls before the plugin runs, so a plugin never receives an action without a newer reported release. The plugin can trust `update.latest` as the version to install.

### Response

Both calls answer with the same shape:

```ts
interface UpdateActionResponse {
	/** Default "enabled". "hidden" removes the button for this user. */
	button?: "enabled" | "disabled" | "hidden";
	status?: {
		/** Plain text, at most 280 characters. */
		text: string;
		tone: "info" | "success" | "warning" | "error";
		link?: LinkTarget;
	};
	/** Seconds until the banner asks for the status again; 10 to 3600. */
	refreshAfter?: number;
	toast?: { message: string; type: "success" | "error" | "info" };
}
```

EmDash validates the response on the server, as it does for editor actions: unknown keys, text over the limit, a `refreshAfter` out of range and an unsafe link are refused. `link` uses the existing `LinkTarget` and its rules, so an external link must use `https:`. The admin renders the text as text. The plugin writes the status in the admin locale it receives in `routeCtx.ui.locale`.

### Banner

The banner keeps its title, Release notes and Dismiss, and stays dismissible per version. For each enabled plugin that declares an update action, it adds a row:

- **Loading:** the status call is running. The button shows a spinner.
- **Status:** the plugin's status line with its tone and link, and the button as the response says.
- **No answer:** the call failed, timed out after 10 seconds or returned an invalid response. The row says "The update plugin didn't respond." without a button. The server logs the plugin ID and the error, never the response body.

When at least one row has a visible button, the banner drops the sentence "Update the emdash package in your project and redeploy", so the banner doesn't contradict the button. Rows follow the order of the plugins in the configuration. After an action, the banner applies the response, shows its toast and refetches the core update status.

Every string the admin adds goes through Lingui, the confirmation uses `ConfirmDialog`, and the layout uses logical classes.

### Turning it off

`updateCheck: false` already hides the banner, because the status route reports no newer version. With this RFC the host also refuses both calls while the check is off, so the action can't be called around the banner. Removing or disabling the plugin removes its row.

## Compatibility and migration

Every change is additive:

- `admin.updateAction` is a new optional key. An older EmDash ignores it, because the admin config schema strips unknown keys, so a plugin that declares it still loads there without the button.
- `core-update-banner` is a new value of `PluginUiContext["surface"]`. A plugin that switches over the surface without a default case needs one more case.
- No new route, permission, token scope, option or migration.

## Security and privacy

- **Who can act:** the banner and both calls need `updates:read`, which is Admin today, plus the route's own permission. Plugin routes already require the CSRF header for session requests.
- **What is updated:** the host passes the version from the update check. A request can't name another version.
- **What the plugin can show:** plain text, a tone and a validated link. No markup and no free-form URL schemes.
- **Credentials:** core holds none. Where a plugin keeps its credentials and what it can do with them is the plugin's trust question, the same as for any plugin that talks to a repository today. A sandboxed plugin needs `network:request` and its allowed hosts to reach a Git host.

## Performance

Logged-out routes are unchanged. For an admin on the dashboard while an update is available, the admin makes one route call per plugin that declares the action, plus one every `refreshAfter` seconds while the plugin asks for it. With no update available, there are no calls.

## Failure handling

- **The plugin route fails or answers with an invalid response:** the row shows that the plugin didn't respond, other rows are unaffected, and the server log has the details.
- **The action fails in the plugin:** the plugin answers with an `error` status and, if it wants, an enabled button to try again.
- **A newer release appears while an update is in progress:** the next status call carries the new `latest`. The plugin decides whether its running update still counts.
- **The site restarts with the new version:** the update check no longer reports an update and the banner disappears.

## Verification

- Manifest schema tests in core, plugin-types and plugin-cli: a missing `confirm`, a second action, a bad route name and an overlong label are refused.
- Dispatch tests: the host attaches `core-update-banner` with the cached versions, refuses both calls with no update available and with `updateCheck: false`, and refuses a user without `updates:read`.
- Response validation tests: unknown keys, long text, `refreshAfter` out of range and an `http:` link are refused.
- Admin component tests for each row state, the dropped sentence, `refreshAfter` and two plugins at once, plus a manual check in Arabic.
- The query-count snapshot shows no change on logged-out routes.
- A sandboxed sample plugin and a native plugin with `admin.entry` both show and run the action on a local site.

## Rollout and implementation

One implementation PR:

1. The type, the three manifest schemas and `definePlugin()`.
2. The `core-update-banner` surface and the version check in the route dispatch.
3. Response validation in `@emdash-cms/blocks`.
4. The banner rows.
5. A section in the plugin documentation next to the saved-entry actions, and a note in [Update EmDash](https://docs.emdashcms.com/deployment/updating/) that a plugin can add an update button.

No feature flag is needed. The banner changes only when a plugin declares the action.

## Related proposals

[The fleet RFC (#4793)](https://github.com/emdash-cms/emdash/pull/4793) covers the operator's side: one tool updates many sites from a terminal or CI. This RFC covers the site admin's side. Neither depends on the other. A plugin on this hook that asks a fleet for an update needs something that receives the request, which the fleet RFC doesn't propose.

The banner offers a release only after `updateCheck.minimumReleaseAge`, while `upgrade-emdash` installs whatever `latest` is when it runs. A plugin that installs `update.latest` exactly needs the exact-version option planned for `upgrade-emdash`, which goes to its own feature plan with the release-age and summary options, referring to this RFC and #4793.

## Alternatives

### Core sends the update request

The previous revision of this RFC had core send a request to a GitHub workflow or a webhook, with a token in the deployment's secrets, a stored request record, an approval flow for MCP, a CLI command and a shipped workflow file. Review found that this rebuilt a delivery system around a single dispatch, while the hard parts (credentials, deploy status, rollback) stay with the host. A plugin can do the same dispatch, and the workflow can be a plugin's or the site's own.

### A dashboard widget

A plugin can already add a dashboard widget with an update button. The banner still tells the admin to update the package and redeploy, and the admin sees the release in one place and the button in another. The gain of this RFC is small but concrete: one place, and no contradicting text.

### A React slot in the banner

A native plugin could render its own component in the banner. A sandboxed plugin can't ship React, and a host-rendered row keeps the banner's look, validation and localization the same for every plugin.

### Extending `editorActions`

Editor actions belong to a saved entry. Their context, permissions and refresh effects are about content, and native plugins with a React admin can't declare them today. A separate surface with its own small response is clearer.

## Drawbacks

- Another plugin surface to keep stable.
- The status is only as accurate as the plugin's report. Core doesn't check that a deploy happened until the new version runs.
- An Administrator on a client's site sees the banner even when the developer handles updates.

## Open questions

- **Updates for some admins only:** a developer may want the banner and the button for themselves while the client's Administrators see nothing. `button: "hidden"` hides the button for a user, not the banner, and `updateCheck: false` applies to every user. Custom roles ([#4156](https://github.com/emdash-cms/emdash/pull/4156)) could remove `updates:read` from a role. Is that enough, or does the banner need its own setting?
- **Status without an available update:** after a failed deploy, the site still runs the old version and the banner still shows, so the plugin can report the failure. Should a plugin also be able to show a row when no update is available, such as "Last update rolled back"?
