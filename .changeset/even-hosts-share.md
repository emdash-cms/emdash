---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/auth-atproto": patch
"@emdash-cms/plugin-forms": patch
"@emdash-cms/plugin-ai-search": patch
---

Updates server-side outbound HTTP requests so they all follow one set of address, redirect and size rules. This covers plugin HTTP access, imports, the plugin registry and marketplace, update checks, Turnstile verification, custom-domain checks, remote images, atproto sign-in, and the Cloudflare Images, Stream, D1 and Access integrations.

- **Addresses.** Requests to URLs that come from content, plugins or other sites are refused when the host is a loopback, private, link-local or otherwise non-public address, as imports already did. The host name list now also refuses `localhost.localdomain`, `ip6-localhost`, `ip6-loopback`, and names ending in `.localhost`, `.local` or `.internal`. URLs you configure yourself, such as a marketplace, registry aggregator or preview source, keep working on private and local addresses.
- **Redirects.** Every redirect target gets the same checks as the first URL. A redirect away from a configured origin is refused. `Authorization`, `Cookie` and `Proxy-Authorization` headers are dropped when a redirect changes origin. A 303 response, or a 301 or 302 after a POST, continues as a GET without the body.
- **Node.js connections.** On Node.js, a request connects only to the addresses that passed the checks, so the address can't change between the check and the connection. On Cloudflare Workers the platform resolves names itself, so the checks apply to the DNS answer and to every redirect.

Requests that already had limits keep them. Requests that had none now get these defaults:

| Limit                 | Default    |
| --------------------- | ---------- |
| Redirects followed    | 20         |
| Response body size    | 1 GiB      |
| Total time, with body | 15 minutes |

Imports still follow at most 5 redirects. Cloudflare Stream uploads have a 1-hour limit. Marketplace requests have no time limit.

Plain `http://` URLs keep working wherever they worked before. No new configuration is needed.
