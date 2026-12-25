---
"@scute/js-core": patch
"@scute/nextjs-handlers": patch
---

`signOut()`, and a session that ends (expired, refused, or a session as a user that runs out), now remove the support person's own session kept aside by `beginImpersonation` (`sct_impersonator__<appId>`) and end it on the server; before, its refresh token stayed in storage (SEC-97). After signing out while signed in as a user, `stopImpersonating()` has nothing to bring back.

A session token whose `aid` claim names another app than the client's `appId` is no longer taken as a session: a stored one reads as signed out, `setSession`/refresh answers with one leave no session, and `getUser(token)` returns `InvalidAuthTokenError` without calling the API (SEC-123). Compared only when `appId` is a public app id (`app_…`); clients configured with an internal app id, and tokens without `aid`, behave as before. The API refuses such tokens too (401 `token_app_mismatch`).

`@scute/nextjs-handlers`: `cookie` 0.5 → 0.7.2 (GHSA-pxg6-pf52-xh8x).
