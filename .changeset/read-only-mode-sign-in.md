---
"@emdash-cms/auth": minor
"@emdash-cms/auth-atproto": patch
---

Updates OAuth and AT Protocol sign-in for read-only mode. While an administrator has made the site read-only, a provider callback signs in only users whose provider account is already linked. It doesn't complete an invite, create a user through self-sign-up, or link the provider account to an existing user with the same email address. Instead, it returns to the sign-in page with a `site_read_only` error.

Update `@emdash-cms/auth` and `@emdash-cms/auth-atproto` together with `emdash`. With an older `@emdash-cms/auth-atproto`, AT Protocol sign-in still creates and links accounts while the site is read-only.

`@emdash-cms/auth` adds an optional `isReadOnly` callback to `OAuthConsumerConfig`, which `findOrCreateOAuthUser()` and `acceptInviteViaOAuth()` also accept. Sign-in is unchanged on sites that never turn read-only mode on. A callback reads the read-only state only when it would otherwise complete an invite, create a user, or link an account.
