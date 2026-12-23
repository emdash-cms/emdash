---
title: Single-term taxonomies
type: rfc
status: proposed
authors:
  - Baran Özdemir (@baranozdemir1)
champion: Baran Özdemir (@baranozdemir1)
sponsor: null
discussions:
  - https://github.com/emdash-cms/emdash/discussions/5361
created: 2026-12-08
---

# Single-term taxonomies

## Problem and user case

Our inventory editor can assign two makes to one boat. Make is a taxonomy because editors manage the terms and visitors filter listings by them. Each listing has at most one make. A separate list of options would require editors to maintain the same makes twice.

## Example

An administrator can choose single or multiple term selection in a taxonomy’s settings. With single selection, choosing Scout replaces Regulator on the current entry. The editor can also clear the make. The closed field uses the singular taxonomy label and displays one value. The searchable picker closes after selection and offers a clear action. Multiple selection keeps the existing picker. Each taxonomy has its own setting, shared across its locales and attached collections.

## Goals

- Keep the existing terms, entry assignments, filters and taxonomy query API.
- Enforce the limit for programmatic writes as well as editor actions.
- Let an administrator change the mode without losing an existing assignment.

## Non-goals

Required terms and limits greater than one are outside this proposal. Public archive filters may continue to search across several terms.

## Detailed design and compatibility

Add an optional `selectionMode` to taxonomy definitions. Accepted values are `single` and `multiple`. Existing definitions default to `multiple`. Entry APIs continue to use arrays. An empty array clears a single-term assignment. A one-element array replaces the assignment.

## Errors and edge cases

Refuse to switch to single selection while an entry has two or more terms in that taxonomy. Keep the mode and existing assignments intact. An additive operation, including bulk tagging, must preserve a different term already assigned to the entry and report the conflict. Concurrent assignments must obey the same limit.

## Permissions and performance

Changing the mode requires the existing taxonomy management permission. Each entry write still requires the usual content editing permission. Enforce the limit on the server for editor, plugin and bulk writes. Read-only listing requests should incur no additional database queries. Before release, measure concurrent writes to a popular taxonomy and test mode changes on a large assignment table.

## Rollout and alternatives

Initialize existing definitions to multiple selection. Apply storage support before enabling the editor control. A site can return a taxonomy to multiple selection without rewriting its terms. Preserve the setting in seeds and site transfers. A UI-only radio control would still allow imports and API clients to assign a second term. A select field would require maintaining another list of makes.

The proposed [taxonomy definition editor](https://github.com/emdash-cms/emdash/pull/4082) is the natural home for this setting if accepted. Its existing-field editing scope can proceed independently.

## Verification

Exercise creation, editing, search, keyboard selection, replacement and clearing. Reload the editor after each write. Verify the API rejects a second term, that translations share the limit, and that existing multiple-term taxonomies continue to accept multiple terms. Round-trip the definition through seed and site export.

In a local inventory editor running EmDash 1.7.1, selecting a different make replaced the previous one. Reloading retained the new make. Clearing it stayed cleared after reload, and a multiple-term taxonomy on the same entry kept its checkboxes. SQLite and PostgreSQL tests covered selection-mode changes and site transfer.

## Open questions

A Maintainer sponsor is pending. Before acceptance, agree on the portable enforcement strategy under concurrent writes, including D1, and the error contract for conflicting assignments.

## Assistance disclosure

Prepared with OpenAI Codex (GPT-6, with GPT-6 Luna assistance on the prototype) for human review before submission.
