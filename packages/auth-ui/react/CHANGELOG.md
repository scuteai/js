# @scute/auth-ui-react

## 0.4.0-next.8

### Patch Changes

- Updated dependencies [c50139b]
  - @scute/js-core@0.10.0-next.8
  - @scute/react-hooks@0.9.0-next.8

## 0.4.0-next.7

### Minor Changes

- 86c8baf: Consent records and data rights.

  Core: the sign-in step `terms_acceptance_required` is recognised wherever the contact and MFA steps are (`data.termsAcceptanceRequired` with `setupToken`, `termsUrl`, `privacyUrl`, `legalVersion`, `purposes`; event `TERMS_ACCEPTANCE_REQUIRED`; `client.pendingTermsAcceptance`). `acceptTerms({ setupToken?, purposes? })` calls `POST /v1/auth/:app_id/sign_in/terms` with `X-Scute-Setup-Token` and answers like any step: signed in, or the contact or MFA step. Self-service: `getMyConsents()`, `updateMyConsents({ acceptTerms?, purposes? })`, `exportMyData()`, `eraseMyAccount({ challenge? })` (sends `confirm: "ERASE"`, removes the local session on success). Admin: `getUserConsents`, `recordUserConsents`, `exportUser`, `eraseUser`, `listErasures`, `getErasure`. Types: `terms_url`, `privacy_url`, `legal_version`, `terms_acceptance_required`, `consent_purposes` on `ScuteAppData`; `ScuteConsentState`, `ScuteConsentReceipt`, `ScuteDataExport`, `ScuteDataErasure`.

  React hooks: `useConsents()` (`consents`, `termsUpToDate`, `update`, `refresh`).

  Auth UI: `ScuteSignIn` shows a terms step (view `terms_accept`): terms and privacy links, a required "I agree" checkbox, one checkbox per purpose, Continue. Copy overridable with `copy.terms`. `useScuteAuthFlow` returns `termsAcceptance`, `appLegal` and `acceptTerms`. The `legal` footer links the app's own `terms_url` / `privacy_url` when the app requires acceptance.

### Patch Changes

- Updated dependencies [86c8baf]
  - @scute/js-core@0.10.0-next.7
  - @scute/react-hooks@0.9.0-next.7

## 0.4.0-next.6

### Minor Changes

- 5c475f5: 2FA setup prompt. `ScuteSignIn` shows "Secure your account with 2FA" after sign-in when the app asks people without a second factor to set one up (app setting `mfa_setup_prompt`, MFA optional): avatar or initials, a button for the first allowed factor that sets it up inline (authenticator app: QR code, code, recovery codes when the app allows backup codes), "Use another method" and "Skip setup". Grace period and D17 nudges are unchanged. New `ScuteSecureAccountPrompt` component (built on `useSecureAccount`) and `useMfaSetupPrompt()` hook (`shouldPrompt`, `dismiss` per browser session) for pages with their own sign-in. `useScuteAuthFlow` returns `mfaSetupPrompt`, `mfaBackupCodes`, `mfaBackupCodesAllowed`, `appName` and `finishMfaSetup`; `startMfaSetup` works straight from the nudge. `useSecureAccount` returns `appName`, and `submitCode` resolves to whether the code was accepted. Core: `ScuteMfaEnrollmentSuggestion.mfa_setup_prompt`, `ScuteMfaStatus` (with `setup_prompt`) as the type of `getMfaStatus()`, and `mfa_policy`, `mfa_methods_allowed`, `mfa_setup_prompt` on `ScuteAppData`.

  Microsoft Authenticator on the MFA step (method `entra_push`, the dashboard's linked Authenticator). Core: `startMfaEntraPush(token)` sends a number-match push in place of the step's challenge, `pollMfaEntraPush(token, { trustDevice })` answers `{ status, number }` while pending and signs in like `verifyMfaChallenge` once approved (errors `entra_push_denied`, `entra_push_expired`, `entra_push_failed`); the MFA step's `entraPush` offer and `ScuteChallengeResponse.sent_to`. `useScuteAuthFlow` polls the push every 2s (`mfaEntraPush`: status, number, sentTo; `mfaEntraPushOffer`), `retryMfaEntraPush` after denied or expired, and `switchMfaMethod("entra_push")` switches to it. `ScuteSignIn` shows the number to enter, "Send a new request", and the other methods.

- d921a80: `ScuteSignIn` (and `ScuteAuthGate`) tag the way this browser last signed in "Last used": the Continue button after an email, phone, passkey or SSO sign-in, "Continue with Google" after Google. Shown only when the first step offers more than one way; `showLastUsed={false}` turns it off. Kept in localStorage, nothing is sent. `useScuteAuthFlow` returns `lastUsedMethod`; `markLastUsedMethod("sso")` notes a sign-in your page starts itself, `getLastUsedMethod()` reads it. `preview` takes `lastUsed`.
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

- 91100a2: "Trust this device". `ScuteSignIn` shows a "Trust this device for N days" checkbox on the MFA step when the app lets people trust devices (the app config's `device_trust_enabled` and `device_trust_days`). It is off until ticked and sent with the code. `useScuteAuthFlow` exposes `deviceTrustOffered`, `deviceTrustDays`, `trustDevice` and `setTrustDevice`, and the `preview` prop takes `deviceTrustDays`.

  In `@scute/js-core`: `verifyMfaChallenge(token, code, { trustDevice })` asks to trust the device on the MFA step and answers `deviceTrusted`; without the option it sends and answers what it did before. New `listTrustedDevices()`, `trustThisDevice()` and `untrustDevice(id)` for the signed-in person's devices.

### Patch Changes

- 18330c0: `useScuteAuthFlow`: a refused final token exchange now shows the error view instead of stalling; the authenticator secret is cleared from state after enrolling through the setup pass; the auth listener subscribes once instead of on every view change; a `SIGNED_IN` that lands before initialization finishes is no longer replaced by the login view; the code path keeps the MFA grace-period fields. `useSecureAccount`: returned `{ error }` results from `getAppData`/`listMfaMethods` are reported in `error`, and passkey enrollment reads the current user's `webauthn_enabled`. `useSessions().revoke()` on this device's own session signs out locally.
- 888d73f: `useScuteAuthFlow` (and so `ScuteSignIn`) shows the passkey offer and the MFA grace-period nudge, which both say "You're signed in", only after the token exchange has stored the session (and a Next.js handler has set its cookies). Before, they showed while the exchange was still running, so leaving the page then lost the sign-in. A refused exchange now shows the error view instead of the passkey offer.
- a2df918: ScuteSignIn: during an MFA grace period the nudge offers "Set one up now" (the allowed methods: authenticator app, text message, email) next to "Not now", instead of only pointing to account settings. Setting up an authenticator app inside the sign-in shows a QR code of the otpauth link (new dependency `uqr`), with the link and key kept for phones and typing.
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

## 0.4.0-next.5

### Patch Changes

- f405658: Fixes from the browser tests of every sign-in and MFA setting against the API:

  - `ScuteSignIn`: after a wrong code under React StrictMode (development, and Next.js by default), the code boxes stayed on "Checking" for good. They now empty and say the code didn't work.
  - The grace period nudge ("Set up two-step verification", `mfa_enroll_suggest`) is shown: the sign-in that brings it no longer skips straight to signed in, and skipping the passkey offer shows it too. `pendingMfaEnrollmentSuggestion` now belongs to the sign-in that brought it.
  - Backup codes are sent as shown (`XXXX-XXXX`), so the 8 boxes work with every API version.
  - Refusals show the API's reason (sign-up closed, rate limits, a missing app config) instead of nothing: the HTTP status text the message came from is empty over HTTP/2.
  - The waiting page of a sign-in link stops with a message when the API wants MFA finished on the device that opened the link (`mfa_required`) or when the link was opened too long ago for it, instead of waiting for good, and asks for MFA itself when the API hands it an MFA step. New `signInWithMagicLinkStatus` in `@scute/js-core` (and `signInWithMagicLinkId` now answers `data`), new `MagicLinkWindowClosedError`.
  - `ScuteSignIn` asks for what the app takes (`allowed_identifiers`): an email, a phone number, or either. `useScuteAuthFlow` exposes it as `identifierTypes`.
  - Requests that change something wait (2 seconds at most) for the device fingerprint while it loads, so the first one, such as a sign-in link opened as the page loads, carries `X-Fingerprint` too.

- Updated dependencies [f405658]
  - @scute/js-core@0.10.0-next.5
  - @scute/react-hooks@0.9.0-next.5

## 0.4.0-next.4

### Minor Changes

- e3441b8: `ScuteSignIn` takes `defaultEmail` (also on `ScuteAuthGate`): the email the field starts with, until the visitor edits it. New `preview` prop: draws one step with sample data (`"login"`, or `{ view, email, error, errorCode, mfaMethod, mfaMethods, ... }`) with no Scute client, no requests and no focus taken, for settings previews, docs and screenshots. New `"fill"` layout: the full-page look sized to its container instead of the window. When the app's settings don't load, the sign-in shows an error step with "Try again" instead of the email field (`useScuteAuthFlow` sets `errorCode` to `"app_settings_unavailable"`, exported as `APP_SETTINGS_UNAVAILABLE`, and `retry` loads them again).
- b1039f4: New `ScuteSignIn` component: the complete sign-in (email, passkey, magic link or code, MFA, passkey offer) as one themeable component with its own scoped stylesheet, so it needs no CSS import or Tailwind. Theme it with `appearance` (logo, accent color, light, dark or auto, radius, font, illustration, page or card layout), and set `copy`, `legal` links and `methods` (Google). `ScuteAuthGate` now renders it when signed out and accepts the same `copy`, `legal` and `methods`; its `appearance`, `renderView` and `onAuthenticated` keep working.

  `useScuteAuthFlow` closes its gaps against the API: `resend` for the login link or code (30 second cooldown, `resendIn`), attack protection's code step on a magic link (`verification_required` view, `submitVerificationCode`), no passkey offer where the browser can't make one (`passkeysSupported`), `errorCode` for sign-in refusals (`user_banned`, `user_suspended`, `ip_blocked`, `country_blocked`), MFA `resendMfaCode` and `switchMfaMethod`, the grace period read on `mfa_enrollment_suggested`, a fallback to a link or a code when the passkey prompt is cancelled, and `signInWithOAuth`. `submitOtp`, `submitMfaCode` and `submitVerificationCode` resolve to whether the code was accepted. The bundle now starts with `"use client"`.

### Patch Changes

- Updated dependencies [9f79ec8]
- Updated dependencies [b1039f4]
  - @scute/js-core@0.10.0-next.4
  - @scute/react-hooks@0.9.0-next.4

## 0.4.0-next.3

### Patch Changes

- Updated dependencies [c469716]
  - @scute/js-core@0.10.0-next.3
  - @scute/react-hooks@0.9.0-next.3

## 0.4.0-next.2

### Patch Changes

- Updated dependencies [a795b88]
- Updated dependencies [0b6ed39]
- Updated dependencies [27c388c]
  - @scute/js-core@0.10.0-next.2
  - @scute/react-hooks@0.9.0-next.2

## 0.4.0-next.1

### Patch Changes

- Updated dependencies [13ce759]
  - @scute/js-core@0.10.0-next.1
  - @scute/react-hooks@0.9.0-next.1

## 0.4.0-next.0

### Minor Changes

- 7fb7b0e: `@scute/auth-ui-react` now ships a built, typed package (`dist/`, CJS + ESM + `.d.ts`) instead of raw, unchecked TypeScript source. `// @ts-nocheck` is gone and the package typechecks against the SDK it wraps. `submitMfaCode` no longer tries a second sign-in after `verifyMfaChallenge` (which already signs in).
- 6976ce6: Authorization for your app's users.

  - `scute.authz.can(action, resource?, context?)`, `canMany(checks)` and `permissions(resource?)`: the signed-in user asks about their own permissions (the app must allow client checks). A permission that needs a fresh verification answers `allow_with_step_up`.
  - Server helpers on `ScuteAdminApi` (secret key): `authzCheck` (pass `challenge` to satisfy a step-up), `authzCheckBatch`, `authzUserPermissions`, `authzAuthorizedUsers`, `authzFilter` and `authzStartStepUp` (starts a verification bound to the permission).
  - Data filters for lists: `toPrismaWhere(filter)` and `toSqlWhere(filter, { columns })` turn the API's filter into a query that selects exactly the rows the user may see; `matchesFilter` and `evaluateCondition` evaluate in memory. Missing values follow SQL's three-valued logic.
  - Access requests: users call `scute.authz.requestAccess`, `myRequests`, `cancelRequest`, and reviewers `reviews`, `approveRequest`, `denyRequest`; the backend has `authzRequests`, `authzCreateRequest`, `authzDecideRequest`, and passes `approval` on `authzCheck` for permissions that need one.
  - React: `useCan(action, resource?)` (`allowed`, `needsStepUp`, `needsApproval`, `decision`) and `usePermissions()` (`has(permission)`).
  - `allowed` is true only for a plain `allow`: a step-up or approval answer is not allowed yet.
  - Embeddable admin screens: `ScuteElementsApi` (browser, with a short-lived element token your backend mints, never the app secret) and headless hooks in `@scute/auth-ui-react`: `useElementUserRoles`, `useElementAccessRequests` (`kind: "operation"` for approvals) and `useElementDecisionLog`. The token decides which users are visible and which roles may be granted.
  - Local decisions: `ScuteLocalAuthz` (server side) decides from the app's signed policy snapshot, caching users' roles and refreshing in the background, and asks the API for what a snapshot can't answer (roles on one object, attributes you didn't pass). `decideLocally`, `verifySnapshotToken` (WebCrypto, against the app's JWKS) and `decodeSnapshotToken` are exported for edge functions. Conformance vectors from the API's engine run in the test suite.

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

- c47ba9d: Authorization fixes from a bug sweep:

  - Local decisions: an `exists` on an attribute you didn't pass (the user's, or a known object's) asks the server instead of answering locally, unless `strict`. Lookups read own keys of plain objects only (no array `length`, nothing from the prototype), equality is structural for lists and objects, and resource types are lowercased like the engine does. Null is missing on both sides; new conformance vectors cover it.
  - `toSqlWhere`: an empty list compiles to `(col IS NULL AND NULL)` for a column, so a NOT around it can't select rows with no value.
  - `useCan` / `usePermissions` never report the previous inputs' answer while a new check is in flight.
  - `useElementDecisionLog.loadMore` loads each page once and drops pages answered for older filters.

- b991723: Security: the sign-in URL scrub now also removes `sct_oauth` and `sct_sk`, not only `sct_magic`. SAML SSO and social OAuth land with `sct_oauth`, so that token could stay in browser history if verification failed. New `scrubAuthTokensFromUrl(href)` helper in `@scute/js-core` does it in one place.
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

## 0.3.1

### Patch Changes

- Scrub the magic link token from the URL before verification starts, so
  the one-time token never survives into browser history or referrers.
- Updated dependencies
  - @scute/js-core@0.9.0
  - @scute/react-hooks@0.8.1

## 0.3.0

### Minor Changes

- Clear the session on a rejected refresh so a dead refresh token (stale post-0.7 migration cookie, revoked or cleaned-up session, or flushed token store) drops the user to a clean login instead of looping refresh/401 forever.

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.8.0
  - @scute/react-hooks@0.8.0

## 0.2.0

### Minor Changes

- MFA management methods, per-app CSRF cookie namespacing, per-app instance tracking and session management improvements, alternate phone management functions and hooks

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.7.0
  - @scute/react-hooks@0.7.0

## 0.1.3

### Patch Changes

- Add MFA enrollment suggestion flow and verifications API.

  - `@scute/js-core`: new `ScuteVerifyApi` exposed as `client.verifications`, with exported types `Verification`, `VerificationStatus`, `VerificationMethod`, `VerificationListParams`, `VerificationRisk`, `VerificationResult`. Adds sandbox detection and environment handling in `ScuteBaseHttp`. Emits `MFA_ENROLLMENT_SUGGESTED` when the server signals grace-period enrollment in a token payload.
  - `@scute/nextjs-handlers`: `createClientComponentClient` patches `signInWithTokenPayload` to surface `mfa_enrollment_suggested` from the server response so the suggestion event fires before `SIGNED_IN`.
  - `@scute/auth-ui-react`: `useScuteAuthFlow` routes users into `mfa_enroll_suggest` view after passkey registration when the client has a pending MFA enrollment suggestion, and fixes `skipPasskey` to not double-dispatch `authenticated`.

- Updated dependencies
  - @scute/js-core@0.6.1
  - @scute/react-hooks@0.6.1

## 0.1.1

### Patch Changes

- Updated dependencies
  - @scute/js-core@0.6.0
  - @scute/react-hooks@0.6.0
