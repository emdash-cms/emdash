---
title: Instagram and Facebook post blocks in the embeds plugin
type: feature-plan
status: proposed
authors:
  - Noah Eisenbruch (@eisenbruch)
discussion: null
initiative: null
created: 2026-12-09
---

# Instagram and Facebook post blocks in the embeds plugin

## Problem and user case

The embeds plugin has blocks for X, Bluesky and Mastodon posts, but none for Instagram or Facebook. Many people post a
clip or a photo only on one of those two. An editor who wants it in an article today has two options. One is a plain
link, which sends the reader off the page. The other is pasting the platform's embed code into an HTML block, which
most sites sanitize away (Facebook's code depends on `data-href`, and Instagram's on its `blockquote` and script). I hit
this on a publishing site where the editors asked for exactly that: paste the post's address, the way they would share
it, and have the post appear.

## Proposed behavior

Two new block types in `@emdash-cms/plugin-embeds`, offered in the editor's block menu beside the existing ones:

| Block       | Label          | Accepts                                                                     |
| ----------- | -------------- | --------------------------------------------------------------------------- |
| `instagram` | Instagram Post | a post, carousel or reel address (`instagram.com/p/…`, `/reel/…`, `/tv/…`)  |
| `facebook`  | Facebook Post  | a post, photo, video, reel or share address on `facebook.com` or `fb.watch` |

The editor pastes the address and nothing else. The block is stored like the others:

```json
{ "_type": "instagram", "_key": "a1", "id": "https://www.instagram.com/reel/DgunQN4snPi/" }
```

On the page each block renders the platform's own documented embed, with the plugin loading the platform's script:

- **Instagram**: the `blockquote.instagram-media` markup with `data-instgrm-permalink`, and `https://www.instagram.com/embed.js`.
  The script replaces the quote with Instagram's frame and sizes it.
- **Facebook**: a `div.fb-post` with `data-href`, a `#fb-root`, and Facebook's JavaScript SDK
  (`https://connect.facebook.net/en_US/sdk.js#xfbml=1`). `fb-post` takes every kind of post, video and reel included,
  so one block covers them all. The SDK is the only route that sizes the frame: the bare `plugins/post.php` and
  `plugins/video.php` frames send no height to the page, so a fixed box either crops an upright video or leaves space.

Each script is added once per page, and only on a page that has the block. Before the script runs, and if it is
blocked, the reader sees a link to the post. Both blocks follow the existing ones in width: Instagram up to 540px,
Facebook between 350 and 552px (the SDK's own range), centered.

## Goals

- An editor embeds any public Instagram or Facebook post by pasting its address.
- The post renders at its natural height, video and reels included, without cropping.
- No third-party script loads on a page without one of these blocks.
- A blocked script leaves a working link, not an empty gap.

## Non-goals

- Server-side fetching. Meta's oEmbed endpoints need no token since June 15, 2026, but the client embed does not need
  them, so the block makes no request from the server.
- Threads, TikTok and other networks. Each is a separate block if wanted.
- Converting pasted embed code into these blocks.
- Private posts and Facebook videos whose owner has turned embedding off. Facebook shows its own notice for the latter.

## Interfaces and compatibility

Additive. Two new entries in `EMBED_BLOCK_TYPES`, `embedBlockSchema`, the editor's block metadata and the Astro
component map, with `instagramBlockSchema` and `facebookBlockSchema` exported beside the existing schemas. The stored
shape is the same `{ _type, _key, id }` as `tweet`, `bluesky` and `mastodon`. No stored data, configuration or existing
block changes.

A site whose Content Security Policy restricts scripts and frames needs `www.instagram.com`, `connect.facebook.net`
and `www.facebook.com` allowed for these blocks to render; without them the reader gets the link.

## Errors and edge cases

- **Address validation.** The schema accepts an `http(s)` URL, like the existing blocks. The component renders only
  an address on the platform's own hosts (`instagram.com`, `facebook.com`, `m.facebook.com`, `fb.watch`) and nothing
  for any other, as `Gist.astro` does for non-gist URLs. No address reaches the page unescaped.
- **Deleted, private or embedding-disabled posts.** The platform's script shows its own notice. The block does not
  try to detect this.
- **Narrow columns.** Facebook's SDK will not draw a post narrower than 350px. The component sets `data-width` to the
  column width clamped to 350 to 552, and scales the frame down in a column narrower than 350.
- **Several blocks on one page.** One script load serves all of them.

## Verification

- Unit tests: block metadata and schemas include both types; the URL check accepts each listed address form and
  rejects other hosts; the rendered markup escapes the address.
- Manual: a page holding one of each kind (Instagram photo, carousel and reel; Facebook text post, photo, video, reel
  and a `/share/` address) renders each at its natural size on desktop and at phone width, with a link when the
  script is blocked.

I've run this design on a production EmDash site since December 9, 2026 (through its own renderer, with the
editor-side schema and metadata carried as a local patch to `plugin-embeds` 0.1.62), with a test page covering each
kind above.

## Open questions

- Should a site be able to turn off either block, for example for privacy reasons, or is leaving it out of the block
  menu by not using it enough?
