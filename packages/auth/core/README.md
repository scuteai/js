# `@scute/js-core`

An isomorphic JavaScript client library for the Scute Auth API and Scute Management API.

## Quick start

Install

```bash
npm install --save @scute/js-core
```

## Passing the end user's IP address

When your server signs someone in with the secret key (creating a user, looking one up for sign-in, starting a challenge), Scute sees your server's address, not the person's. Pass the person's address so the sign-in is checked against your workspace's IP rules. Without it, a sign-in your server starts is not checked against IP rules, and Scute records that it was skipped.

```ts
import { ScuteAdminApi } from "@scute/js-core";

const admin = new ScuteAdminApi({ appId, secretKey: process.env.SCUTE_SECRET });

// per request
await admin.withClientIp(personIp).createUser(email);
```

A client made per request can take it once: `new ScuteClient({ appId, secretKey, clientIp: personIp })` sends it on every `client.admin` call.

The address is sent as the `X-Scute-Client-IP` header, only on calls made with the secret key. It must be one IPv4 or IPv6 address: a list (such as a raw `X-Forwarded-For` value) or a range throws, since Scute would refuse it. `null` or `undefined` sends none.

Where the address comes from is up to your server. Use the address of the connection, or, behind a proxy or load balancer you run or trust, the address that proxy reports (for example from your framework's trusted proxy setting). Never take the leftmost `X-Forwarded-For` entry as is: the browser can set it.

## Terms acceptance at sign-in

App settings (`getAppData()`): `terms_url`, `privacy_url`, `legal_version`, `terms_acceptance_required` and `consent_purposes` (`{ key, label, description? }[]`).

With `terms_acceptance_required` on, a sign-in by someone who has not accepted the current `legal_version` answers a step instead of a session, before the contact and MFA steps. Every sign-in method returns it the same way as the other steps (`data.termsAcceptanceRequired`), emits `TERMS_ACCEPTANCE_REQUIRED`, and keeps the raw answer in `client.pendingTermsAcceptance`:

```ts
const { data } = await client.verifyMagicLinkToken(token);
if (data && "termsAcceptanceRequired" in data) {
  // data: { setupToken, setupExpiresAt, termsUrl, privacyUrl, legalVersion, purposes: [{ key, label, description?, granted }] }
  const next = await client.acceptTerms({
    setupToken: data.setupToken, // default: the pending step's
    purposes: { marketing_email: true }, // optional
  });
  // next.data: null (signed in, SIGNED_IN) or the next step (contactVerificationRequired, mfaRequired)
}
```

`acceptTerms` calls `POST /v1/auth/:app_id/sign_in/terms` with the setup token in `X-Scute-Setup-Token`. Errors: 401 `setup_expired` (sign in again), 422 `terms_not_accepted`.

## Consents and data rights

The signed-in person (browser, user access token):

| Method | Route | Answer |
| --- | --- | --- |
| `getMyConsents()` | `GET /v1/auth/:app_id/current_user/consents` | `ScuteConsentState` (`terms`, `purposes`, `history`) |
| `updateMyConsents({ acceptTerms?, purposes? })` | `PUT /v1/auth/:app_id/current_user/consents` | `ScuteConsentState`. A receipt is recorded for each change only. |
| `exportMyData()` | `GET /v1/auth/:app_id/current_user/export` | `ScuteDataExport` |
| `eraseMyAccount({ challenge? })` | `POST /v1/auth/:app_id/current_user/erase` | `{ certificate: ScuteDataErasure }` |

`eraseMyAccount` sends `confirm: "ERASE"`. It needs a recent sign-in (the app's `mfa_reverify_minutes`) or a completed step-up or MFA challenge token in `challenge`; otherwise it fails with 403 `verification_required`. On success the server has ended the person's sessions, so the client removes its stored session and emits `SIGNED_OUT`.

Server side, with the secret key (`ScuteAdminApi`):

| Method | Route | Answer |
| --- | --- | --- |
| `getUserConsents(userId)` | `GET /v1/:app_id/users/:id/consents` | `ScuteConsentState` |
| `recordUserConsents(userId, { acceptTerms?, version?, purposes?, source? })` | `POST /v1/:app_id/users/:id/consents` | `ScuteConsentState`. `source` is `"api"` (default) or `"dashboard"`. |
| `exportUser(userId)` | `GET /v1/:app_id/users/:id/export` | `ScuteDataExport` |
| `eraseUser(userId)` | `POST /v1/:app_id/users/:id/erase` | `{ certificate: ScuteDataErasure }` |
| `listErasures({ page? })` | `GET /v1/:app_id/erasures` | `{ erasures: ScuteDataErasure[], pagination }`, newest first, 50 per page |
| `getErasure(id)` | `GET /v1/:app_id/erasures/:id` | `ScuteDataErasure` |

Every method answers `{ data, error }`. Consent receipts are append-only and are kept after an erase, as is the audit log; the certificate's `retained` lists them. Sessions your backend mints with a workspace key are not gated by the terms step: check `getUserConsents(userId)` before minting one.
