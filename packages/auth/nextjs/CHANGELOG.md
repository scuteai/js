# @scute/nextjs-handlers

## 0.9.0-next.9

### Patch Changes

- c50139b: `signOut()`, and a session that ends (expired, refused, or a session as a user that runs out), now remove the support person's own session kept aside by `beginImpersonation` (`sct_impersonator__<appId>`) and end it on the server; before, its refresh token stayed in storage (SEC-97). After signing out while signed in as a user, `stopImpersonating()` has nothing to bring back.

  A session token whose `aid` claim names another app than the client's `appId` is no longer taken as a session: a stored one reads as signed out, `setSession`/refresh answers with one leave no session, and `getUser(token)` returns `InvalidAuthTokenError` without calling the API (SEC-123). Compared only when `appId` is a public app id (`app_…`); clients configured with an internal app id, and tokens without `aid`, behave as before. The API refuses such tokens too (401 `token_app_mismatch`).

  `@scute/nextjs-handlers`: `cookie` 0.5 → 0.7.2 (GHSA-pxg6-pf52-xh8x).

- Updated dependencies [c50139b]
  - @scute/js-core@0.10.0-next.8
  - @scute/react-hooks@0.9.0-next.8

## 0.9.0-next.8

### Patch Changes

- Updated dependencies [86c8baf]
  - @scute/js-core@0.10.0-next.7
  - @scute/react-hooks@0.9.0-next.7

## 0.9.0-next.7

### Minor Changes

- 60de266: Auth handler and cookie adapter fixes.

  - `/auth/refresh` with no refresh cookie only exchanges an access cookie issued in the last 30 seconds (the sign-in rule); otherwise, and with no session at all, it answers 401 (was 200 `{"access":null}`).
  - A 5xx or unreachable upstream on `/auth/refresh` keeps the cookies and answers 502/503; only a rejected refresh token signs out.
  - Sign-in validates the presented token before clearing the existing session.
  - Unknown handler paths answer 400 without any upstream call.
  - The Pages server and middleware cookie adapters read the last Set-Cookie write, so a deleted cookie is never read back; a missing middleware cookie reads as null.

### Patch Changes

- 0545e2a: Set up and manage authorization from your backend with the secret key (an owner or admin key), and read what Scute decided:

  - Policy: `admin.authzResources()`, `authzCreateResource`, `authzUpdateResource`, `authzDeleteResource` (a resource's actions are its permissions, like `project:edit`); `authzPermissions()`, `authzCreatePermission`, `authzUpdatePermission` (turn on a step-up with `requires_verification`, or `requires_approval`), `authzDeletePermission`; `authzRoles()`, `authzCreateRole` (a grant can carry a condition), `authzUpdateRole`, `authzDeleteRole` (`reassignTo` moves the people who hold it); `authzUserRoles`, `authzAssignRole` (optionally until `expiresAt`), `authzRevokeRole`; and `authzSettings()` / `authzUpdateSettings`.
  - `admin.authzVerifyStepUp(token, code)` checks the code a user typed against a step-up challenge (the token `authzStartStepUp` returned). A wrong code is an error whose `json.remaining_attempts` says how many tries are left.
  - `admin.authzDecisions({ userId, decision, permission, resource, reason, agentId, taskId, since, until, limit, before })` lists the decision log, newest first; pass `next` from the answer as `before` for the older page.
  - The types are exported (`AuthzPolicyRole`, `AuthzPolicyPermission`, `AuthzPolicyResource`, `AuthzSettings`, `AuthzLoggedDecision`, ...), and `@scute/nextjs-handlers` re-exports them.

- ed6b3e9: The internal handler's 401 for a rejected refresh no longer declares `Content-Type: application/json` with an empty body.
- c6c0ea0: Sign-in and MFA owner decisions (D2, D11, D13, D14, D15, D16, D17, D18, D20):

  - D18: a sign-in where MFA is required and no factor of the person's counts (`mfaEnrollmentRequired` with a `setupToken`) can set one up without a session: `enrollMfaWithSetupToken(setupToken, method, secretData?)` and `verifyMfaEnrollmentWithSetupToken(setupToken, enrollmentId, code)` (header `X-Scute-Setup-Token`, `SCUTE_SETUP_TOKEN_HEADER`). Verifying the factor finishes the sign-in. `MFA_ENROLLMENT_REQUIRED` is unchanged; the setup token is on its return value and on `pendingMfaChallenge`.
  - D17: optional MFA where the app no longer accepts the person's factors signs in and suggests another one: `pendingMfaEnrollmentSuggestion.mfa_factor_not_allowed` (no grace days then), with `MFA_ENROLLMENT_SUGGESTED` as before. ScuteSignIn says "This app no longer accepts your second step" and can set one up right there with the new session.
  - An email or phone to confirm first: every sign-in path answers `{ contactVerificationRequired, field, challenge, setupToken }` with the new `contact_verification_required` event (`pendingContactVerification`). `addSignInContact`, `verifyContactVerification` and `resendContactVerification` finish it; the answer is a session or the next step, through the same handler (also after `verifyMfaChallenge`).
  - `signInWithMagicLinkStatus` takes the waiting device's own steps (MFA, a factor to set up, a contact to confirm).
  - A step-up or custom challenge link that signs nobody in: `verifyMagicLinkToken` answers `{ challengeCompleted: true, signedIn: false, intent, intentFields }`.
  - A refresh refused with 403 `ip_blocked` or `country_blocked` keeps the session. A 401 `session_idle` ends it as before, and `sessionEndReason` says "session_idle". The Next.js refresh handler keeps the cookies on those 403s, and the App Router handler sends `request.ip` as the person's address where Next.js provides it.
  - ScuteSignIn: sets up an authenticator app, text or email code when the sign-in needs one (instead of "contact support"), asks to confirm an email or phone, says "Finish on the other device" while the link's device finishes, shows "Verified" for a challenge link, explains `sign_in_method_disabled` and an idle sign-out, and says "link" or "code" as the app sends.

- Updated dependencies [5c475f5]
- Updated dependencies [0545e2a]
- Updated dependencies [91100a2]
- Updated dependencies [ed6b3e9]
- Updated dependencies [7f2e463]
- Updated dependencies [c6c0ea0]
- Updated dependencies [60de266]
- Updated dependencies [60de266]
- Updated dependencies [91100a2]
  - @scute/js-core@0.10.0-next.6
  - @scute/react-hooks@0.9.0-next.6

## 0.9.0-next.6

### Patch Changes

- 778875a: Signing in again after signing out works in the same browser. A route handler that also writes cookies through `cookies()` has its response cookies rewritten by Next.js, which dropped `Max-Age=0` from the CSRF cookie's deletion and left an empty CSRF cookie behind. `/auth/csrf` then answered with an empty token, so the next sign-in (and refresh) through the handlers failed: after a second step (MFA) the sign-in reported a wrong code. The deletion now also sets a past `Expires`, and `/auth/csrf` mints a new token when the cookie is empty.

## 0.9.0-next.5

### Patch Changes

- Updated dependencies [f405658]
  - @scute/js-core@0.10.0-next.5
  - @scute/react-hooks@0.9.0-next.5

## 0.9.0-next.4

### Minor Changes

- 9f79ec8: Pass the signing-in person's IP address on calls made with the secret key, so sign-ins your server starts are checked against the workspace's IP rules (sent as `X-Scute-Client-IP`):

  - `clientIp` in the `ScuteClient` and `ScuteAdminApi` config, and `admin.withClientIp(ip)` for one request. One IPv4 or IPv6 address; a list or a range throws.
  - `isClientIp`, `normalizeClientIp` and `SCUTE_CLIENT_IP_HEADER` are exported.
  - Next.js: `createPagesServerClient` sends the address that connected to the server, and `createMiddlewareClient` and `createPagesEdgeRuntimeClient` send `request.ip` where Next.js provides it. Proxy headers are never read; pass `clientIp` to any helper to set it yourself.

### Patch Changes

- Updated dependencies [9f79ec8]
- Updated dependencies [b1039f4]
  - @scute/js-core@0.10.0-next.4
  - @scute/react-hooks@0.9.0-next.4

## 0.9.0-next.3

### Patch Changes

- Updated dependencies [c469716]
  - @scute/js-core@0.10.0-next.3
  - @scute/react-hooks@0.9.0-next.3

## 0.9.0-next.2

### Patch Changes

- Updated dependencies [a795b88]
- Updated dependencies [0b6ed39]
- Updated dependencies [27c388c]
  - @scute/js-core@0.10.0-next.2
  - @scute/react-hooks@0.9.0-next.2

## 0.9.0-next.1

### Patch Changes

- Updated dependencies [13ce759]
  - @scute/js-core@0.10.0-next.1
  - @scute/react-hooks@0.9.0-next.1

## 0.9.0-next.0

### Minor Changes

- ffc5e79: Reliability and security fixes across the SDK.

  js-core

  - DELETE calls (signOut, revokeSession, removing MFA methods, devices, phones, admin deletes) now wait for the server and return its errors. `signOut()` still signs out locally first, and returns `false` if the server revocation failed.
  - Concurrent `getUser()` calls with different tokens each get their own user.
  - The default in-memory storage is per client (it was shared by every client in the process).
  - A transient 5xx or network error no longer signs the user out; only 401/403 ends the session. Refresh requests are no longer retried on 502/503/504.
  - `passkeys_enabled` must be `true` to offer passkeys (a missing field means off).
  - Server-supplied SSO URLs (`SsoRequiredError.ssoLoginUrl`, `discoverSSO().saml_login_url`) are only returned when they are http(s).
  - Error reports strip `sct_magic`/`sct_oauth`/`sct_sk` from the reported URL; OAuth provider names and path ids are URL-encoded; `WebAuthnError` keeps its message; blocked `localStorage` falls back to memory.

  nextjs-handlers

  - `/auth/sign-in` only accepts an access token issued within the last 30 seconds, and always exchanges the presented token (existing session cookies for the app are cleared first). Call sign-in right after verification, not later.
  - Middleware no longer puts cookie values in a `cookie` response header; refreshed cookies reach server components through Next's request override headers.
  - `export default ScuteHandler` now works on the Pages Node runtime, and the Pages Edge runtime now sets session cookies.
  - CSRF: constant-time comparison, `nosniff`/`no-store` on the token endpoint, `fetchWithCsrf` refuses to send without a token. All server-side Scute API requests are `no-store`.

  react-hooks

  - `useAuth()` only changes on events that carry session state, and `isAuthenticated` requires a user.
  - `useMfaVerify` picks up challenges raised after mount and reports switch/resend/cancel failures; MFA secrets and backup codes are cleared on sign-out.

  auth-ui-react

  - Sign-out or session expiry returns the flow to login and closes `ScuteAuthGate`.
  - The verified token is exchanged for a session before the passkey offer, so Skip and Register work however long the user waits; required MFA enrollment can't be skipped.
  - Magic-link polling stops after 10 minutes and never overlaps; double submits send one request; `onAuthenticated` runs once per sign-in from an effect.

### Patch Changes

- Updated dependencies [8d3a4ea]
- Updated dependencies [6976ce6]
- Updated dependencies [c47ba9d]
- Updated dependencies [dfef078]
- Updated dependencies [d0c74ab]
- Updated dependencies [b991723]
- Updated dependencies [ffc5e79]
- Updated dependencies [1d92e56]
  - @scute/js-core@0.10.0-next.0
  - @scute/react-hooks@0.9.0-next.0

## 0.8.1

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.9.0
  - @scute/react-hooks@0.8.1

## 0.8.0

### Minor Changes

- Clear the session on a rejected refresh so a dead refresh token (stale post-0.7 migration cookie, revoked or cleaned-up session, or flushed token store) drops the user to a clean login instead of looping refresh/401 forever.

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.8.0
  - @scute/react-hooks@0.8.0

## 0.7.0

### Minor Changes

- MFA management methods, per-app CSRF cookie namespacing, per-app instance tracking and session management improvements, alternate phone management functions and hooks

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.7.0
  - @scute/react-hooks@0.7.0

## 0.6.1

### Patch Changes

- Add MFA enrollment suggestion flow and verifications API.

  - `@scute/js-core`: new `ScuteVerifyApi` exposed as `client.verifications`, with exported types `Verification`, `VerificationStatus`, `VerificationMethod`, `VerificationListParams`, `VerificationRisk`, `VerificationResult`. Adds sandbox detection and environment handling in `ScuteBaseHttp`. Emits `MFA_ENROLLMENT_SUGGESTED` when the server signals grace-period enrollment in a token payload.
  - `@scute/nextjs-handlers`: `createClientComponentClient` patches `signInWithTokenPayload` to surface `mfa_enrollment_suggested` from the server response so the suggestion event fires before `SIGNED_IN`.
  - `@scute/auth-ui-react`: `useScuteAuthFlow` routes users into `mfa_enroll_suggest` view after passkey registration when the client has a pending MFA enrollment suggestion, and fixes `skipPasskey` to not double-dispatch `authenticated`.

- Updated dependencies
  - @scute/js-core@0.6.1
  - @scute/react-hooks@0.6.1

## 0.6.0

### Minor Changes

- Intent verification support, verification modes, and tenant app verify-only mode.

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.6.0
  - @scute/react-hooks@0.6.0

## 0.5.1

### Patch Changes

- Add MFA support and challenge-based authentication flow
- Updated dependencies
  - @scute/js-core@0.4.1
  - @scute/react-hooks@0.4.1

## 0.4.0

### Minor Changes

- minor changes

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.4.0
  - @scute/react-hooks@0.4.0

## 0.3.0

### Minor Changes

- fingerprinting & maintenance

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.3.0
  - @scute/react-hooks@0.3.0

## 0.2.5

### Patch Changes

- fixes the oauth token handling
- Updated dependencies
  - @scute/js-core@0.2.5
  - @scute/react-hooks@0.2.5

## 0.2.4

### Patch Changes

- adds support for react native
- Updated dependencies
  - @scute/js-core@0.2.4
  - @scute/react-hooks@0.2.4

## 0.2.3

### Patch Changes

- Strip down ui and keep the core logic with react hooks and next handlers
- Updated dependencies
  - @scute/js-core@0.2.3
  - @scute/react-hooks@0.2.3

## 0.2.2

### Patch Changes

- fixes the register form check
- Updated dependencies
  - @scute/js-core@0.2.2
  - @scute/react@0.2.2

## 0.2.1

### Patch Changes

- hotfix: register form
- Updated dependencies
  - @scute/js-core@0.2.1
  - @scute/react@0.2.1

## 0.2.0

### Minor Changes

- adds phone otp

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.2.0
  - @scute/react@0.2.0

## 0.1.2

### Patch Changes

- Adds UserButton component
- Updated dependencies
  - @scute/js-core@0.1.2
  - @scute/react@0.1.2

## 0.1.1

### Patch Changes

- Fixes a minor issue where back to login pops up during oauth flow
- Updated dependencies
  - @scute/js-core@0.1.1
  - @scute/react@0.1.1

## 0.1.0

### Minor Changes

- oAuth provider login

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.1.0
  - @scute/react@0.1.0

## 0.0.11

### Patch Changes

- Fine tuning the design, fonts and spacings
- Updated dependencies
  - @scute/js-core@0.0.11
  - @scute/react@0.0.11

## 0.0.10

### Patch Changes

- Mobile UI for new designs
- Updated dependencies
  - @scute/js-core@0.0.10
  - @scute/react@0.0.10

## 0.0.9

### Patch Changes

- Hotfxes for themeing
- Updated dependencies
  - @scute/js-core@0.0.9
  - @scute/react@0.0.9

## 0.0.8

### Patch Changes

- Profile styling and theme fixes
- Updated dependencies
  - @scute/js-core@0.0.8
  - @scute/react@0.0.8

## 0.0.7

### Patch Changes

- New design themes
- Updated dependencies
  - @scute/js-core@0.0.7
  - @scute/react@0.0.7

## 0.0.6

### Patch Changes

- New design
- Updated dependencies
  - @scute/js-core@0.0.6
  - @scute/react@0.0.6

## 0.0.5

### Patch Changes

- Fixes translations for profile and cross login issues
- Updated dependencies
  - @scute/js-core@0.0.5
  - @scute/react@0.0.5

## 0.0.4

### Patch Changes

- Fix errors and update tsup for better TS compatibility
- Updated dependencies
  - @scute/js-core@0.0.4
  - @scute/react@0.0.4

## 0.0.3

### Patch Changes

- Added language translations and an error reporting service
- Updated dependencies
  - @scute/js-core@0.0.3
  - @scute/react@0.0.3

## 0.0.2

### Patch Changes

- General improvements and bugfixes
- Updated dependencies
  - @scute/js-core@0.0.2
  - @scute/react@0.0.2

## 0.0.0

### Major Changes

- initial packages major bump

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.0.0
  - @scute/react@0.0.0
