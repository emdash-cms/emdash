# @emdash-cms/internal-utils

## 0.1.0

### Minor Changes

- [#5399](https://github.com/emdash-cms/emdash/pull/5399) [`b23c4a7`](https://github.com/emdash-cms/emdash/commit/b23c4a7b4bbb38b07a7d17f84765ab5983709ead) Thanks [@swissky](https://github.com/swissky)! - Adds `@emdash-cms/internal-utils`, a new internal dependency of `emdash` and `@emdash-cms/admin` that holds the slug, HTML block, table, video block, editorial anchor and co-editing helpers both packages share. It installs automatically, and existing imports from `@emdash-cms/admin/slugify`, `@emdash-cms/admin/html-block`, `@emdash-cms/admin/portable-text-table` and `@emdash-cms/admin/internal/*` keep working. `@emdash-cms/internal-utils` is not a public API: do not import it directly, because its exports may change without notice.

- [#5418](https://github.com/emdash-cms/emdash/pull/5418) [`cb2fd26`](https://github.com/emdash-cms/emdash/commit/cb2fd269ec40de608a6e843239f310d245e98059) Thanks [@swissky](https://github.com/swissky)! - Removes the `emdash` server dependency on `@emdash-cms/admin/api-path` by moving the shared URL path encoding helpers into `@emdash-cms/internal-utils/api-path`, reducing cross-package coupling during server and Cloudflare Workers bundling. Existing imports from `@emdash-cms/admin/api-path` and `emdash/internal/api-path` continue to work unchanged.
