---
"emdash": minor
---

Adds a `notFoundLog` option that stops EmDash from recording requests that end in a 404 response. Sites that track 404s elsewhere, or must not store visitors' referrer and user-agent strings, can turn the log off:

```js
emdash({
	notFoundLog: false,
});
```

With `notFoundLog: false`, a 404 response no longer writes a row to the 404 log, so it no longer causes a database write. Redirect and gone rules still match, and redirect hit counts still update. Paths logged earlier stay in the **404 Errors** tab on the **Redirects** page. Sites that leave the option out keep logging as before.
