---
"@scute/js-core": minor
"@scute/react-hooks": minor
"@scute/auth-ui-react": minor
---

Consent records and data rights.

Core: the sign-in step `terms_acceptance_required` is recognised wherever the contact and MFA steps are (`data.termsAcceptanceRequired` with `setupToken`, `termsUrl`, `privacyUrl`, `legalVersion`, `purposes`; event `TERMS_ACCEPTANCE_REQUIRED`; `client.pendingTermsAcceptance`). `acceptTerms({ setupToken?, purposes? })` calls `POST /v1/auth/:app_id/sign_in/terms` with `X-Scute-Setup-Token` and answers like any step: signed in, or the contact or MFA step. Self-service: `getMyConsents()`, `updateMyConsents({ acceptTerms?, purposes? })`, `exportMyData()`, `eraseMyAccount({ challenge? })` (sends `confirm: "ERASE"`, removes the local session on success). Admin: `getUserConsents`, `recordUserConsents`, `exportUser`, `eraseUser`, `listErasures`, `getErasure`. Types: `terms_url`, `privacy_url`, `legal_version`, `terms_acceptance_required`, `consent_purposes` on `ScuteAppData`; `ScuteConsentState`, `ScuteConsentReceipt`, `ScuteDataExport`, `ScuteDataErasure`.

React hooks: `useConsents()` (`consents`, `termsUpToDate`, `update`, `refresh`).

Auth UI: `ScuteSignIn` shows a terms step (view `terms_accept`): terms and privacy links, a required "I agree" checkbox, one checkbox per purpose, Continue. Copy overridable with `copy.terms`. `useScuteAuthFlow` returns `termsAcceptance`, `appLegal` and `acceptTerms`. The `legal` footer links the app's own `terms_url` / `privacy_url` when the app requires acceptance.
