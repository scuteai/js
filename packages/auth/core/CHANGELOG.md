# @scute/js-core

## 0.10.0-next.8

### Patch Changes

- c50139b: `signOut()`, and a session that ends (expired, refused, or a session as a user that runs out), now remove the support person's own session kept aside by `beginImpersonation` (`sct_impersonator__<appId>`) and end it on the server; before, its refresh token stayed in storage (SEC-97). After signing out while signed in as a user, `stopImpersonating()` has nothing to bring back.

  A session token whose `aid` claim names another app than the client's `appId` is no longer taken as a session: a stored one reads as signed out, `setSession`/refresh answers with one leave no session, and `getUser(token)` returns `InvalidAuthTokenError` without calling the API (SEC-123). Compared only when `appId` is a public app id (`app_…`); clients configured with an internal app id, and tokens without `aid`, behave as before. The API refuses such tokens too (401 `token_app_mismatch`).

  `@scute/nextjs-handlers`: `cookie` 0.5 → 0.7.2 (GHSA-pxg6-pf52-xh8x).

## 0.10.0-next.7

### Minor Changes

- 86c8baf: Consent records and data rights.

  Core: the sign-in step `terms_acceptance_required` is recognised wherever the contact and MFA steps are (`data.termsAcceptanceRequired` with `setupToken`, `termsUrl`, `privacyUrl`, `legalVersion`, `purposes`; event `TERMS_ACCEPTANCE_REQUIRED`; `client.pendingTermsAcceptance`). `acceptTerms({ setupToken?, purposes? })` calls `POST /v1/auth/:app_id/sign_in/terms` with `X-Scute-Setup-Token` and answers like any step: signed in, or the contact or MFA step. Self-service: `getMyConsents()`, `updateMyConsents({ acceptTerms?, purposes? })`, `exportMyData()`, `eraseMyAccount({ challenge? })` (sends `confirm: "ERASE"`, removes the local session on success). Admin: `getUserConsents`, `recordUserConsents`, `exportUser`, `eraseUser`, `listErasures`, `getErasure`. Types: `terms_url`, `privacy_url`, `legal_version`, `terms_acceptance_required`, `consent_purposes` on `ScuteAppData`; `ScuteConsentState`, `ScuteConsentReceipt`, `ScuteDataExport`, `ScuteDataErasure`.

  React hooks: `useConsents()` (`consents`, `termsUpToDate`, `update`, `refresh`).

  Auth UI: `ScuteSignIn` shows a terms step (view `terms_accept`): terms and privacy links, a required "I agree" checkbox, one checkbox per purpose, Continue. Copy overridable with `copy.terms`. `useScuteAuthFlow` returns `termsAcceptance`, `appLegal` and `acceptTerms`. The `legal` footer links the app's own `terms_url` / `privacy_url` when the app requires acceptance.

## 0.10.0-next.6

### Minor Changes

- 5c475f5: 2FA setup prompt. `ScuteSignIn` shows "Secure your account with 2FA" after sign-in when the app asks people without a second factor to set one up (app setting `mfa_setup_prompt`, MFA optional): avatar or initials, a button for the first allowed factor that sets it up inline (authenticator app: QR code, code, recovery codes when the app allows backup codes), "Use another method" and "Skip setup". Grace period and D17 nudges are unchanged. New `ScuteSecureAccountPrompt` component (built on `useSecureAccount`) and `useMfaSetupPrompt()` hook (`shouldPrompt`, `dismiss` per browser session) for pages with their own sign-in. `useScuteAuthFlow` returns `mfaSetupPrompt`, `mfaBackupCodes`, `mfaBackupCodesAllowed`, `appName` and `finishMfaSetup`; `startMfaSetup` works straight from the nudge. `useSecureAccount` returns `appName`, and `submitCode` resolves to whether the code was accepted. Core: `ScuteMfaEnrollmentSuggestion.mfa_setup_prompt`, `ScuteMfaStatus` (with `setup_prompt`) as the type of `getMfaStatus()`, and `mfa_policy`, `mfa_methods_allowed`, `mfa_setup_prompt` on `ScuteAppData`.

  Microsoft Authenticator on the MFA step (method `entra_push`, the dashboard's linked Authenticator). Core: `startMfaEntraPush(token)` sends a number-match push in place of the step's challenge, `pollMfaEntraPush(token, { trustDevice })` answers `{ status, number }` while pending and signs in like `verifyMfaChallenge` once approved (errors `entra_push_denied`, `entra_push_expired`, `entra_push_failed`); the MFA step's `entraPush` offer and `ScuteChallengeResponse.sent_to`. `useScuteAuthFlow` polls the push every 2s (`mfaEntraPush`: status, number, sentTo; `mfaEntraPushOffer`), `retryMfaEntraPush` after denied or expired, and `switchMfaMethod("entra_push")` switches to it. `ScuteSignIn` shows the number to enter, "Send a new request", and the other methods.

- 0545e2a: Set up and manage authorization from your backend with the secret key (an owner or admin key), and read what Scute decided:

  - Policy: `admin.authzResources()`, `authzCreateResource`, `authzUpdateResource`, `authzDeleteResource` (a resource's actions are its permissions, like `project:edit`); `authzPermissions()`, `authzCreatePermission`, `authzUpdatePermission` (turn on a step-up with `requires_verification`, or `requires_approval`), `authzDeletePermission`; `authzRoles()`, `authzCreateRole` (a grant can carry a condition), `authzUpdateRole`, `authzDeleteRole` (`reassignTo` moves the people who hold it); `authzUserRoles`, `authzAssignRole` (optionally until `expiresAt`), `authzRevokeRole`; and `authzSettings()` / `authzUpdateSettings`.
  - `admin.authzVerifyStepUp(token, code)` checks the code a user typed against a step-up challenge (the token `authzStartStepUp` returned). A wrong code is an error whose `json.remaining_attempts` says how many tries are left.
  - `admin.authzDecisions({ userId, decision, permission, resource, reason, agentId, taskId, since, until, limit, before })` lists the decision log, newest first; pass `next` from the answer as `before` for the older page.
  - The types are exported (`AuthzPolicyRole`, `AuthzPolicyPermission`, `AuthzPolicyResource`, `AuthzSettings`, `AuthzLoggedDecision`, ...), and `@scute/nextjs-handlers` re-exports them.

- 91100a2: "Sign in as this user" hands the session to your app through a one-time link instead of a token. The link opens your sign-in page with `?sct_imp=<code>`, a short-lived code that works once. `AuthContextProvider` takes it on its own: it removes the code from the address bar, swaps it for the session as the user and switches to it like `beginImpersonation`, so `useImpersonation` shows your banner. Turn this off with `acceptImpersonationHandoff={false}`.

  In `@scute/js-core`: `signInWithImpersonationHandoff(code?)`, `getImpersonationHandoffCode(url?)`, `admin.createImpersonationHandoff(userId, params)` (answers the link instead of the token), the `SCUTE_IMPERSONATION_HANDOFF_PARAM` constant, and `scrubAuthTokensFromUrl` also removes `sct_imp`.

- 7f2e463: Attack protection on the device that asked for a magic link (R2): its status can answer 202 with a code to verify, or 403 `security_block`.

  - `signInWithMagicLinkStatus(payload, magicLinkId?)` and `signInWithMagicLinkId` answer the 202 as `{ verificationRequired: true, verification, reason, threats }` with the `verification_required` event, instead of `MagicLinkWindowClosedError`. `verifySignInVerification(code)` then verifies the code and asks the link's status again: signed in, this device's own step (MFA, a factor to set up, a contact to confirm), or the closed window. It also takes `{ challengeToken, magicLinkId }`. New type: `ScuteSignInVerificationRequired`.
  - useScuteAuthFlow stops polling on the 202 and shows `verification_required`; the code signs in through the link's status (or moves to this device's MFA step, or back to waiting while the other device finishes). A 403 `security_block`, `ip_blocked`, `country_blocked`, `user_banned` or `user_suspended` while waiting stops polling and shows `error` with `errorCode`. `SignInRefusalCode` includes `security_block`.

- c6c0ea0: Sign-in and MFA owner decisions (D2, D11, D13, D14, D15, D16, D17, D18, D20):

  - D18: a sign-in where MFA is required and no factor of the person's counts (`mfaEnrollmentRequired` with a `setupToken`) can set one up without a session: `enrollMfaWithSetupToken(setupToken, method, secretData?)` and `verifyMfaEnrollmentWithSetupToken(setupToken, enrollmentId, code)` (header `X-Scute-Setup-Token`, `SCUTE_SETUP_TOKEN_HEADER`). Verifying the factor finishes the sign-in. `MFA_ENROLLMENT_REQUIRED` is unchanged; the setup token is on its return value and on `pendingMfaChallenge`.
  - D17: optional MFA where the app no longer accepts the person's factors signs in and suggests another one: `pendingMfaEnrollmentSuggestion.mfa_factor_not_allowed` (no grace days then), with `MFA_ENROLLMENT_SUGGESTED` as before. ScuteSignIn says "This app no longer accepts your second step" and can set one up right there with the new session.
  - An email or phone to confirm first: every sign-in path answers `{ contactVerificationRequired, field, challenge, setupToken }` with the new `contact_verification_required` event (`pendingContactVerification`). `addSignInContact`, `verifyContactVerification` and `resendContactVerification` finish it; the answer is a session or the next step, through the same handler (also after `verifyMfaChallenge`).
  - `signInWithMagicLinkStatus` takes the waiting device's own steps (MFA, a factor to set up, a contact to confirm).
  - A step-up or custom challenge link that signs nobody in: `verifyMagicLinkToken` answers `{ challengeCompleted: true, signedIn: false, intent, intentFields }`.
  - A refresh refused with 403 `ip_blocked` or `country_blocked` keeps the session. A 401 `session_idle` ends it as before, and `sessionEndReason` says "session_idle". The Next.js refresh handler keeps the cookies on those 403s, and the App Router handler sends `request.ip` as the person's address where Next.js provides it.
  - ScuteSignIn: sets up an authenticator app, text or email code when the sign-in needs one (instead of "contact support"), asks to confirm an email or phone, says "Finish on the other device" while the link's device finishes, shows "Verified" for a challenge link, explains `sign_in_method_disabled` and an idle sign-out, and says "link" or "code" as the app sends.

- 60de266: Security and session fixes from the test-suite sweep.

  - `ScuteLocalAuthz` verifies the policy snapshot's RS256 signature against the app's JWKS (audience, type, expiry) before deciding from it, and asks the API when there is no verified snapshot, it is past `exp`, or it is older than `maxStaleMs` (new option; default 5 × `refreshMs`, at least 60s). New `ScuteAdminApi.authzJwks()` and `verifiedAuthzSnapshot()`.
  - Only idempotent requests (GET, HEAD, DELETE) are retried; POST/PUT/PATCH are sent once. A 204/205 answer is a success with `data: null`.
  - `verifyMagicLinkToken(token, url?)` and the sct_sk path: the sign-in result is checked (its error is returned), `signInWithMagicLinkToken` signs in once, sct_sk/sct_oauth are read from the given url, and nothing throws outside a browser (`getMagicLinkToken()` returns null there).
  - `beginImpersonation` keeps the support person's tokens HttpOnly on the server and restores the own session when the session as the user is refused.
  - Auth events and the cross-tab channel never carry the refresh token; an inbound cross-tab event's session and user are read again, not trusted.
  - Session cookies are Secure by default (an adapter's own `secure` wins; plain-http localhost pages go without).
  - A legacy unsuffixed session token is migrated, or deleted on sign-out, only when its claims name this app (`aud`, `app_id` or `appId`).
  - `autoRefreshToken: false` is no longer overridden by the app's `auto_refresh`; with auto refresh off an expired session is not reported or sent upstream; an expiring browser session with nothing to refresh with emits `SIGNED_OUT`; a failed app-data load at construction is retried on the next call; `TOKEN_REFRESHED` is emitted after the new tokens are saved, with the session; `getAuthToken()` refreshes first and never returns an expired token.
  - `signOut()` revokes with the stored token when the pre-signout refresh fails transiently, and returns false when the server could not be told.
  - `cancelChallenge` clears the pending sign-in MFA challenge it cancels.
  - Tokens with a non-numeric `exp` are refused; `isMaybePhoneNumber` needs a digit; `addDevice` returns an error (not a rejection) when registration options are missing; `getMeaningfulError` falls back to the generic message.
  - New export `SESSION_EVENTS`.

- 91100a2: "Trust this device". `ScuteSignIn` shows a "Trust this device for N days" checkbox on the MFA step when the app lets people trust devices (the app config's `device_trust_enabled` and `device_trust_days`). It is off until ticked and sent with the code. `useScuteAuthFlow` exposes `deviceTrustOffered`, `deviceTrustDays`, `trustDevice` and `setTrustDevice`, and the `preview` prop takes `deviceTrustDays`.

  In `@scute/js-core`: `verifyMfaChallenge(token, code, { trustDevice })` asks to trust the device on the MFA step and answers `deviceTrusted`; without the option it sends and answers what it did before. New `listTrustedDevices()`, `trustThisDevice()` and `untrustDevice(id)` for the signed-in person's devices.

### Patch Changes

- ed6b3e9: A secret key passed to a browser client is now ignored (with the existing warning) instead of being sent on admin requests, where anyone loading the page could read it.

## 0.10.0-next.5

### Patch Changes

- f405658: Fixes from the browser tests of every sign-in and MFA setting against the API:

  - `ScuteSignIn`: after a wrong code under React StrictMode (development, and Next.js by default), the code boxes stayed on "Checking" for good. They now empty and say the code didn't work.
  - The grace period nudge ("Set up two-step verification", `mfa_enroll_suggest`) is shown: the sign-in that brings it no longer skips straight to signed in, and skipping the passkey offer shows it too. `pendingMfaEnrollmentSuggestion` now belongs to the sign-in that brought it.
  - Backup codes are sent as shown (`XXXX-XXXX`), so the 8 boxes work with every API version.
  - Refusals show the API's reason (sign-up closed, rate limits, a missing app config) instead of nothing: the HTTP status text the message came from is empty over HTTP/2.
  - The waiting page of a sign-in link stops with a message when the API wants MFA finished on the device that opened the link (`mfa_required`) or when the link was opened too long ago for it, instead of waiting for good, and asks for MFA itself when the API hands it an MFA step. New `signInWithMagicLinkStatus` in `@scute/js-core` (and `signInWithMagicLinkId` now answers `data`), new `MagicLinkWindowClosedError`.
  - `ScuteSignIn` asks for what the app takes (`allowed_identifiers`): an email, a phone number, or either. `useScuteAuthFlow` exposes it as `identifierTypes`.
  - Requests that change something wait (2 seconds at most) for the device fingerprint while it loads, so the first one, such as a sign-in link opened as the page loads, carries `X-Fingerprint` too.

## 0.10.0-next.4

### Minor Changes

- 9f79ec8: Pass the signing-in person's IP address on calls made with the secret key, so sign-ins your server starts are checked against the workspace's IP rules (sent as `X-Scute-Client-IP`):

  - `clientIp` in the `ScuteClient` and `ScuteAdminApi` config, and `admin.withClientIp(ip)` for one request. One IPv4 or IPv6 address; a list or a range throws.
  - `isClientIp`, `normalizeClientIp` and `SCUTE_CLIENT_IP_HEADER` are exported.
  - Next.js: `createPagesServerClient` sends the address that connected to the server, and `createMiddlewareClient` and `createPagesEdgeRuntimeClient` send `request.ip` where Next.js provides it. Proxy headers are never read; pass `clientIp` to any helper to set it yourself.

- b1039f4: Attack protection's "verification required" answer to a magic link (202) no longer looks like a sign-in: `verifyMagicLinkToken` returns `{ verificationRequired: true, verification }`, emits the new `verification_required` event and signs nobody in. `verifySignInVerification(code)` verifies the code with the challenge token alone, then checks the same link again, which signs in (or asks for MFA). `pendingSignInVerification` holds the pending challenge.

  Passkey registration on a page that can't use passkeys (an insecure context or a browser without WebAuthn) now fails with `PasskeysUnavailableError` (`ERROR_PASSKEYS_UNAVAILABLE`) instead of the misleading "User ID was not between 1 and 64 characters", and `identifyRegistrationError` measures a base64url user id in bytes. New helper: `passkeysAvailable()`.

## 0.10.0-next.3

### Minor Changes

- c469716: `admin.authzSuggestions(days)` lists proposed policy changes from the decision log (unused grants, repeated refusals, approvals that are always granted). `admin.authzBacktest(change, { days })` shows what a change would have done to recent decisions. Nothing is ever applied.

## 0.10.0-next.2

### Minor Changes

- a795b88: Agent monitoring from your backend:

  - `admin.agentMonitor({ status, kind, agent })` lists what agents' safety rails caught (first use of a permission, a loop, a pause over budget).
  - `admin.reviewAgentMonitorItem(id, { status, note })` acknowledges or flags an item.
  - `admin.agentReport(slug, { from, to })` is the evidence report for a period.
  - `admin.verifyDecisionLog({ from, to })` checks that the decision log hasn't been changed, cut or reordered.
  - `admin.suspendAllAgents(reason)` stops every agent of the app at once.

- 0b6ed39: - `admin.previousAccounts(userId)` lists a person's earlier, deleted accounts: someone deleted who signs in again now gets a fresh account.
  - `admin.mergeUser(userId, fromId)` merges a deleted account into the live one. Roles, passkeys, MFA factors and data move over; history stays on the old account.
  - `admin.getUserByUserId` reads the user with the secret key (it called a route that only takes an identifier and always failed). It's deprecated in favour of `admin.getUser`.
  - `ScuteSessionType` lists every session type the API returns (otp, workspace, m2m, mfa, challenge, impersonation).

### Patch Changes

- 27c388c: - `signIn` waits for the app's settings before choosing how to sign in (like `signInOrUp`). Called right after the client was created, it used to throw a TypeError when the settings answered late.
  - `signIn` and `signInOrUp` return the error when the app's settings can't load, instead of throwing or guessing the sign-in method.
  - `admin.listUserSessions` and `admin.revokeUserSession` work with the app's secret key alone (the API change is on the v2 API).

## 0.10.0-next.1

### Minor Changes

- 13ce759: Server side, for voice and chat agents that verify people through the Scute auth MCP:

  - `admin.createAgentKey(agentSlug, name?)` makes an agent key (`scak_...`) to connect a platform like ElevenLabs to the auth MCP. The key is in the answer once.
  - `admin.agentConversation(agentSlug, conversationId)` says who got verified in a conversation, by the platform's own conversation id.
  - `admin.agentConversationCheck(agentSlug, conversationId, { action, resource })` asks whether the agent may do something for that person. The answer has a `say` line for the agent.

## 0.10.0-next.0

### Minor Changes

- 6976ce6: Authorization for your app's users.

  - `scute.authz.can(action, resource?, context?)`, `canMany(checks)` and `permissions(resource?)`: the signed-in user asks about their own permissions (the app must allow client checks). A permission that needs a fresh verification answers `allow_with_step_up`.
  - Server helpers on `ScuteAdminApi` (secret key): `authzCheck` (pass `challenge` to satisfy a step-up), `authzCheckBatch`, `authzUserPermissions`, `authzAuthorizedUsers`, `authzFilter` and `authzStartStepUp` (starts a verification bound to the permission).
  - Data filters for lists: `toPrismaWhere(filter)` and `toSqlWhere(filter, { columns })` turn the API's filter into a query that selects exactly the rows the user may see; `matchesFilter` and `evaluateCondition` evaluate in memory. Missing values follow SQL's three-valued logic.
  - Access requests: users call `scute.authz.requestAccess`, `myRequests`, `cancelRequest`, and reviewers `reviews`, `approveRequest`, `denyRequest`; the backend has `authzRequests`, `authzCreateRequest`, `authzDecideRequest`, and passes `approval` on `authzCheck` for permissions that need one.
  - React: `useCan(action, resource?)` (`allowed`, `needsStepUp`, `needsApproval`, `decision`) and `usePermissions()` (`has(permission)`).
  - `allowed` is true only for a plain `allow`: a step-up or approval answer is not allowed yet.
  - Embeddable admin screens: `ScuteElementsApi` (browser, with a short-lived element token your backend mints, never the app secret) and headless hooks in `@scute/auth-ui-react`: `useElementUserRoles`, `useElementAccessRequests` (`kind: "operation"` for approvals) and `useElementDecisionLog`. The token decides which users are visible and which roles may be granted.
  - Local decisions: `ScuteLocalAuthz` (server side) decides from the app's signed policy snapshot, caching users' roles and refreshing in the background, and asks the API for what a snapshot can't answer (roles on one object, attributes you didn't pass). `decideLocally`, `verifySnapshotToken` (WebCrypto, against the app's JWKS) and `decodeSnapshotToken` are exported for edge functions. Conformance vectors from the API's engine run in the test suite.

- dfef078: Sign in as a user (support access). Needs the app setting `impersonation` on.

  - Server: `scute.admin.impersonateUser(userId, { reason, minutes, actorUserId | actor })` returns an access token as the user (never a refresh token). Also `listImpersonations(userId)` and `stopImpersonating(userId, sessionId?)`.
  - Browser (or a Next.js route handler client): `scute.beginImpersonation(tokens)` switches to the session as the user and keeps the current session aside; `scute.stopImpersonating()` ends it and brings the kept session back. `scute.getImpersonation()` returns who is really acting and until when.
  - React: `useImpersonation()` returns `{ impersonating, actor, expiresAt, stop, stopping }` for a banner.
  - Server-side checks: pass `context: impersonationContext(verifiedClaims)` so permissions marked "not while impersonating" are refused. `decodeImpersonation(token)` reads the `act` claim for display.
  - Local decisions (`decideLocally`, `ScuteLocalAuthz`) refuse a permission marked `blocked_while_impersonating` when `context.impersonated` is set, matching the API (conformance vectors synced).

- d0c74ab: MFA changes that need the user to verify again. The API now authenticates the MFA self-service endpoints (they used to answer 401 to every session) and asks for a fresh check before risky changes: removing a method, new backup codes, or adding another method when one is set up. These work within the app's `mfa_reverify_minutes` (default 10) of signing in; otherwise pass a completed step-up or MFA challenge's token.

  - `removeMfaMethod(id, { challenge })`, `generateBackupCodes({ challenge })`, `enrollMfa({ ..., challenge })`
  - `needsReverification(error)` tells you to ask the user to sign in again (or verify)
  - React: `useFactorList().remove(id, { challenge })`, `useBackupCodes().generate({ challenge })`

- b991723: Security: the sign-in URL scrub now also removes `sct_oauth` and `sct_sk`, not only `sct_magic`. SAML SSO and social OAuth land with `sct_oauth`, so that token could stay in browser history if verification failed. New `scrubAuthTokensFromUrl(href)` helper in `@scute/js-core` does it in one place.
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

- 1d92e56: Add `SsoRequiredError` (and `isSsoRequiredError`). When a workspace enforces SAML SSO for the user's email domain, sign-in now rejects with this typed error instead of a generic HTTP error; it carries `ssoLoginUrl` and `domain` so you can redirect straight to SSO. It still extends `BaseHttpError`, so existing handling keeps working. `getSamlLoginUrl`'s `relayState` argument is documented as ignored by the API (the user always lands on the app's configured login URL).

### Patch Changes

- 8d3a4ea: `admin.listUserSessions(userId)` called a route that doesn't exist (`/v1/apps/:app_id/users/:id/sessions`) and always failed with a 404. It now calls `/v1/:app_id/users/:id/sessions`, the same route family `revokeUserSession` uses.
- c47ba9d: Authorization fixes from a bug sweep:

  - Local decisions: an `exists` on an attribute you didn't pass (the user's, or a known object's) asks the server instead of answering locally, unless `strict`. Lookups read own keys of plain objects only (no array `length`, nothing from the prototype), equality is structural for lists and objects, and resource types are lowercased like the engine does. Null is missing on both sides; new conformance vectors cover it.
  - `toSqlWhere`: an empty list compiles to `(col IS NULL AND NULL)` for a column, so a NOT around it can't select rows with no value.
  - `useCan` / `usePermissions` never report the previous inputs' answer while a new check is in flight.
  - `useElementDecisionLog.loadMore` loads each page once and drops pages answered for older filters.

## 0.9.0

### Minor Changes

- SAML SSO sign-in with home-realm discovery, and Microsoft Authenticator
  (entra_push) sign-in: `startMsAuthenticatorLogin` fires the number-match
  push, `claimMsAuthenticatorSession` exchanges the completed challenge
  for a session.

## 0.8.0

### Minor Changes

- Clear the session on a rejected refresh so a dead refresh token (stale post-0.7 migration cookie, revoked or cleaned-up session, or flushed token store) drops the user to a clean login instead of looping refresh/401 forever.

## 0.7.0

### Minor Changes

- MFA management methods, per-app CSRF cookie namespacing, per-app instance tracking and session management improvements, alternate phone management functions and hooks

## 0.6.1

### Patch Changes

- Add MFA enrollment suggestion flow and verifications API.

  - `@scute/js-core`: new `ScuteVerifyApi` exposed as `client.verifications`, with exported types `Verification`, `VerificationStatus`, `VerificationMethod`, `VerificationListParams`, `VerificationRisk`, `VerificationResult`. Adds sandbox detection and environment handling in `ScuteBaseHttp`. Emits `MFA_ENROLLMENT_SUGGESTED` when the server signals grace-period enrollment in a token payload.
  - `@scute/nextjs-handlers`: `createClientComponentClient` patches `signInWithTokenPayload` to surface `mfa_enrollment_suggested` from the server response so the suggestion event fires before `SIGNED_IN`.
  - `@scute/auth-ui-react`: `useScuteAuthFlow` routes users into `mfa_enroll_suggest` view after passkey registration when the client has a pending MFA enrollment suggestion, and fixes `skipPasskey` to not double-dispatch `authenticated`.

## 0.6.0

### Minor Changes

- Intent verification support, verification modes, and tenant app verify-only mode.

## 0.5.1

### Patch Changes

- Add MFA support and challenge-based authentication flow

## 0.4.0

### Minor Changes

- minor changes

## 0.3.0

### Minor Changes

- fingerprinting & maintenance

## 0.2.5

### Patch Changes

- fixes the oauth token handling

## 0.2.4

### Patch Changes

- adds support for react native

## 0.2.3

### Patch Changes

- Strip down ui and keep the core logic with react hooks and next handlers

## 0.2.2

### Patch Changes

- fixes the register form check

## 0.2.1

### Patch Changes

- hotfix: register form

## 0.2.0

### Minor Changes

- adds phone otp

## 0.1.2

### Patch Changes

- Adds UserButton component

## 0.1.1

### Patch Changes

- Fixes a minor issue where back to login pops up during oauth flow

## 0.1.0

### Minor Changes

- oAuth provider login

## 0.0.11

### Patch Changes

- Fine tuning the design, fonts and spacings

## 0.0.10

### Patch Changes

- Mobile UI for new designs

## 0.0.9

### Patch Changes

- Hotfxes for themeing

## 0.0.8

### Patch Changes

- Profile styling and theme fixes

## 0.0.7

### Patch Changes

- New design themes

## 0.0.6

### Patch Changes

- New design

## 0.0.5

### Patch Changes

- Fixes translations for profile and cross login issues

## 0.0.4

### Patch Changes

- Fix errors and update tsup for better TS compatibility

## 0.0.3

### Patch Changes

- Added language translations and an error reporting service

## 0.0.2

### Patch Changes

- General improvements and bugfixes

## 0.0.0

### Major Changes

- initial packages major bump
