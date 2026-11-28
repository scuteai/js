---
"@scute/auth-ui-react": minor
"@scute/js-core": minor
---

2FA setup prompt. `ScuteSignIn` shows "Secure your account with 2FA" after sign-in when the app asks people without a second factor to set one up (app setting `mfa_setup_prompt`, MFA optional): avatar or initials, a button for the first allowed factor that sets it up inline (authenticator app: QR code, code, recovery codes when the app allows backup codes), "Use another method" and "Skip setup". Grace period and D17 nudges are unchanged. New `ScuteSecureAccountPrompt` component (built on `useSecureAccount`) and `useMfaSetupPrompt()` hook (`shouldPrompt`, `dismiss` per browser session) for pages with their own sign-in. `useScuteAuthFlow` returns `mfaSetupPrompt`, `mfaBackupCodes`, `mfaBackupCodesAllowed`, `appName` and `finishMfaSetup`; `startMfaSetup` works straight from the nudge. `useSecureAccount` returns `appName`, and `submitCode` resolves to whether the code was accepted. Core: `ScuteMfaEnrollmentSuggestion.mfa_setup_prompt`, `ScuteMfaStatus` (with `setup_prompt`) as the type of `getMfaStatus()`, and `mfa_policy`, `mfa_methods_allowed`, `mfa_setup_prompt` on `ScuteAppData`.
