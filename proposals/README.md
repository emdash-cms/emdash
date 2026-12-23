# Feature plans and RFCs

Design a feature before opening its implementation pull request. Use a short feature plan for bounded, additive functionality within the existing architecture. Use a request for comments (RFC) for broader or harder-to-reverse decisions.

Both proposal types live in this directory, use descriptive filenames, and are reviewed in design pull requests. The design pull request number identifies the review and acceptance event; filenames do not use manually allocated numbers.

## Choose a process

### Direct implementation pull request

Open an implementation pull request directly for changes that do not introduce a feature:

- bug fixes with regression evidence;
- translations;
- documentation and tests;
- chores and dependency automation; and
- behavior-preserving refactors and performance improvements.

A refactor or performance change that alters observable behavior uses a feature plan or RFC.

### Feature plan

Use a feature plan for bounded, additive functionality that fits the current architecture. A feature plan normally assumes that its author intends to implement the work.

Copy [`feature-plan-template.md`](./feature-plan-template.md) to a descriptive filename and open a design pull request. A separate Discussion is optional. Link an issue, Discussion, or roadmap initiative when one exists.

A feature plan can merge after one human Maintainer other than the author approves it. There is no fixed minimum review period.

### RFC

Use an RFC when the change affects a public API, stored data, plugin surface, security boundary, default, backwards compatibility, several packages or runtimes, critical-path performance, a privileged supply-chain system, a breaking change, or another decision that would be expensive to reverse. A design that deprecates existing behavior or an API almost always needs an RFC. When it merges, the Maintainer who merges it adds each deprecated item to the [deprecations tracking issue](https://github.com/emdash-cms/emdash/issues/3917).

Start with an [Ideas Discussion](https://github.com/emdash-cms/emdash/discussions/categories/ideas) to establish the problem, demand, and broad scope. Then copy [`rfc-template.md`](./rfc-template.md) to a descriptive filename and open a design pull request.

An RFC requires:

- a named champion;
- a Maintainer sponsor, who can be the author;
- support from one Maintainer other than the author and the Project Lead; a sponsor who is not the author counts as this supporter; and
- acceptance by the Project Lead after a public review period, normally at least seven days.

The Project Lead can extend the review period when the decision needs more evidence or participants have not had a reasonable opportunity to respond.

A Maintainer sponsors or supports an RFC, and the Project Lead accepts it, by approving the current revision of its design pull request. The sponsor and the Project Lead can also do so by opening the design pull request. The informational `Human Maintainer approval` check applies these rules to RFC design pull requests.

## Open a design pull request

Use the [design pull request template](../.github/PULL_REQUEST_TEMPLATE/design.md), prefix the title with `design:`, and keep the pull request limited to files under `proposals/`. A design pull request contains no implementation code. Link the proposal file on your branch in the template's `Proposal:` line so reviewers can open the rendered proposal.

Draft design pull requests are encouraged. A draft can contain unresolved questions or lack a sponsor when it states what remains open.

Prototyping is encouraged during design. Test feasibility, interfaces, performance, or interactions locally or in a fork, then link the findings from the design pull request. Do not open prototype implementation pull requests against EmDash before the design is accepted.

Set the proposal status to `accepted` in the revision that the Maintainers approve. Merging the design pull request accepts the design and permits implementation. Close the design pull request after rejection or withdrawal; do not keep it open during implementation.

## Implement an accepted design

Every implementation pull request marked as a Feature links a merged design pull request in the EmDash repository. This applies to Maintainers, the Project Lead, Cloudflare employees, and external contributors. There is no routine exemption for small features.

Implementation review verifies correctness, security, compatibility, tests, and conformance with the accepted design. If implementation exposes a design flaw, open a design pull request that amends the accepted proposal before changing the behavior.

The automated reviewer loads the linked accepted proposal and reports omissions, divergences, unplanned scope, and missing tests. Its report is evidence for the human Maintainer who approves the implementation.

The implementation pull request that completes the proposal sets its status to `implemented` and records itself in the proposal index.

## Linked Ideas Discussions

Link the proposal's Ideas Discussions in its front matter (`discussion` in a feature plan, `discussions` in an RFC). Automation keeps each linked Ideas Discussion in step with the proposal:

- When the design pull request opens, it comments on the Discussion with a link to the pull request.
- When the design pull request merges with the status `accepted`, it comments with a link to the accepted proposal.
- When an implementation pull request sets the status to `implemented`, it comments with a link to that pull request and closes the Discussion as resolved.

Continue the conversation on the design pull request once it opens.

## Linked roadmap initiatives

When a proposal belongs to a roadmap initiative, set `initiative` in its front matter to the initiative's tracking issue URL, for example `initiative: https://github.com/emdash-cms/emdash/issues/1234`. Leave it `null` for contributor-led work. See [ROADMAP.md](../ROADMAP.md#from-idea-to-shipped) for how the initiative's stage follows the proposal.

## Change an accepted proposal

A design pull request can amend, supersede, or withdraw an accepted proposal. Resolve conflicts between accepted or pending proposals before merging a conflicting design. The later proposal must update the affected existing proposal in the same design pull request so readers have one consistent plan of record.

Small corrections that do not change the design can use a normal documentation pull request.

## Transition for existing feature pull requests

Feature pull requests opened before 3 October 2026, or opened with the pull request template from before this process, are not failed automatically for lacking a design PR. A settled design can be recorded retrospectively in a feature plan. When product or architecture decisions remain unresolved, move those decisions into a proposal before continuing implementation review.

Ideas Discussions labelled `Approved for PR` under the previous process now carry the `Design PR welcome` label. They proceed with a feature plan like any other welcomed Idea, and an approved Discussion counts as the Ideas Discussion an RFC requires.

## Proposal index

Add a row for each accepted proposal in its design pull request, keeping the rows sorted by proposal filename. The implementation pull request that completes a proposal adds itself under "Implemented in". A proposal's status stays in its front matter.

| Proposal                                                                                         | Type         | Design PR                                               | Implemented in                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------ | ------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Breadcrumbs on nested admin pages](admin-breadcrumbs.md)                                        | Feature plan | [#4916](https://github.com/emdash-cms/emdash/pull/4916) | [#4940](https://github.com/emdash-cms/emdash/pull/4940), [#4939](https://github.com/emdash-cms/emdash/pull/4939)                                                                                                                                                                                                                                     |
| [Let Editors pick an entry's author](assignable-authors.md)                                      | Feature plan | [#4175](https://github.com/emdash-cms/emdash/pull/4175) |                                                                                                                                                                                                                                                                                                                                                      |
| [Create and edit block types in the admin](block-type-editor.md)                                 | Feature plan | [#4826](https://github.com/emdash-cms/emdash/pull/4826) |                                                                                                                                                                                                                                                                                                                                                      |
| [Blocks field redesign](blocks-field-redesign.md)                                                | Feature plan | [#4168](https://github.com/emdash-cms/emdash/pull/4168) | [#4572](https://github.com/emdash-cms/emdash/pull/4572), [#4573](https://github.com/emdash-cms/emdash/pull/4573)                                                                                                                                                                                                                                     |
| [Validate emdash() options](config-validation.md)                                                | Feature plan | [#4328](https://github.com/emdash-cms/emdash/pull/4328) | [#4641](https://github.com/emdash-cms/emdash/pull/4641)                                                                                                                                                                                                                                                                                              |
| [Filter the content list by taxonomy term](content-list-term-filters.md)                         | Feature plan | [#4087](https://github.com/emdash-cms/emdash/pull/4087) |                                                                                                                                                                                                                                                                                                                                                      |
| [Custom roles and collection-scoped permissions](custom-roles.md)                                | RFC          | [#4156](https://github.com/emdash-cms/emdash/pull/4156) |                                                                                                                                                                                                                                                                                                                                                      |
| [Customizable admin sidebars](customizable-admin-sidebars.md)                                    | Feature plan | [#4513](https://github.com/emdash-cms/emdash/pull/4513) | [#4628](https://github.com/emdash-cms/emdash/pull/4628)                                                                                                                                                                                                                                                                                              |
| [Editor layout](editor-layout.md)                                                                | RFC          | [#5173](https://github.com/emdash-cms/emdash/pull/5173) | [#5617](https://github.com/emdash-cms/emdash/pull/5617), [#5624](https://github.com/emdash-cms/emdash/pull/5624), [#5667](https://github.com/emdash-cms/emdash/pull/5667), [#5673](https://github.com/emdash-cms/emdash/pull/5673), [#5674](https://github.com/emdash-cms/emdash/pull/5674), [#5668](https://github.com/emdash-cms/emdash/pull/5668) |
| [Run many sites from one place with emdash fleet](fleet-tooling.md)                              | RFC          | [#4793](https://github.com/emdash-cms/emdash/pull/4793) |                                                                                                                                                                                                                                                                                                                                                      |
| [Add a meta generator tag to EmDashHead](generator-meta-tag.md)                                  | Feature plan | [#4990](https://github.com/emdash-cms/emdash/pull/4990) | [#5240](https://github.com/emdash-cms/emdash/pull/5240)                                                                                                                                                                                                                                                                                              |
| [Invalidate cached pages from the admin, the CLI and the REST API](manual-cache-invalidation.md) | Feature plan | [#4587](https://github.com/emdash-cms/emdash/pull/4587) | [#5473](https://github.com/emdash-cms/emdash/pull/5473)                                                                                                                                                                                                                                                                                              |
| [Cache media files in the route cache](media-route-cache.md)                                     | Feature plan | [#4735](https://github.com/emdash-cms/emdash/pull/4735) | [#4911](https://github.com/emdash-cms/emdash/pull/4911)                                                                                                                                                                                                                                                                                              |
| [A simpler menu editor and Menus list](menu-editor-redesign.md)                                  | Feature plan | [#5154](https://github.com/emdash-cms/emdash/pull/5154) | [#5159](https://github.com/emdash-cms/emdash/pull/5159)                                                                                                                                                                                                                                                                                              |
| [Unpublish a plugin from the registry](plugin-unpublish.md)                                      | Feature plan | [#4231](https://github.com/emdash-cms/emdash/pull/4231) |                                                                                                                                                                                                                                                                                                                                                      |
| [Read-only mode](read-only-mode.md)                                                              | RFC          | [#5079](https://github.com/emdash-cms/emdash/pull/5079) |                                                                                                                                                                                                                                                                                                                                                      |
| [Readable revision history](readable-revision-history.md)                                        | Feature plan | [#4127](https://github.com/emdash-cms/emdash/pull/4127) | [#4136](https://github.com/emdash-cms/emdash/pull/4136)                                                                                                                                                                                                                                                                                              |
| [Draft access for trusted editor panels](trusted-editor-panel-drafts.md)                         | RFC          | [#4502](https://github.com/emdash-cms/emdash/pull/4502) | [#4626](https://github.com/emdash-cms/emdash/pull/4626)                                                                                                                                                                                                                                                                                              |

The numbered RFCs under [`rfcs/`](../rfcs/) predate this process and keep their existing paths as historical records.
