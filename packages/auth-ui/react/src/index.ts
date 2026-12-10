// Headless hooks — bring your own UI

// Auth flow (login / signup / passkey / MFA)
export { useScuteAuthFlow, RESEND_COOLDOWN_SECONDS, APP_SETTINGS_UNAVAILABLE } from "./useScuteAuthFlow";
export type { AuthFlowView, MfaEntraPushState, SignInRefusalCode, TermsAcceptanceState, AppLegalSettings } from "./useScuteAuthFlow";

// Profile / account management
export { useUserProfile } from "./useUserProfile";
export type { UseUserProfileResult, UpdateMetaResult } from "./useUserProfile";

// Active sessions (list / revoke / current-device detection)
export { useSessions } from "./useSessions";
export type {
  UseSessionsResult,
  SessionsResult,
  SessionsErrorCode,
  RevokeResult as RevokeSessionResult,
} from "./useSessions";

// Alternate phone numbers (verified destinations for SMS)
export { useAlternatePhones } from "./useAlternatePhones";
export type {
  AlternatePhone,
  AlternatePhoneErrorCode,
  AlternatePhonesResult,
  AddResult,
  VerifyResult,
  RemoveResult,
  UseAlternatePhonesResult,
} from "./useAlternatePhones";

// Secure-your-account headless screen — list MFA methods + drive enrollment
export { useSecureAccount } from "./useSecureAccount";
export type {
  SecureMethodKey,
  SecureMethod,
  EnrollPhase,
  SecureAccountError,
  UseSecureAccountResult,
} from "./useSecureAccount";

// "Secure your account with 2FA": whether to show the prompt (mfa status +
// per-session dismissal), and the prompt as a component.
export { useMfaSetupPrompt } from "./useMfaSetupPrompt";
export type { UseMfaSetupPromptResult } from "./useMfaSetupPrompt";
export { ScuteSecureAccountPrompt } from "./ScuteSecureAccountPrompt";
export type { ScuteSecureAccountPromptProps, ScuteSecureAccountPromptAppearance } from "./ScuteSecureAccountPrompt";

// Embeddable admin screens (element token): user roles, access requests, decision log
export { useElementUserRoles, useElementAccessRequests, useElementDecisionLog } from "./useAuthzElements";
export type {
  ElementsSource,
  ElementActionResult,
  UseElementUserRolesResult,
  UseElementAccessRequestsResult,
  UseElementDecisionLogResult,
} from "./useAuthzElements";

// The sign-in, ready to drop in and themeable
export { ScuteSignIn } from "./signin/ScuteSignIn";
export type { ScuteAuthFlow } from "./signin/ScuteSignIn";
export { useScuteSignInStep } from "./signin/parts";
// "Last used": the way this browser last signed in (localStorage). markLastUsedMethod("sso") before a sign-in your page starts itself.
export { getLastUsedMethod, markLastUsedMethod } from "./signin/lastUsed";
export type { LastUsedMethod } from "./signin/lastUsed";
export type { StepInfo as ScuteSignInStep } from "./signin/parts";
export type {
  ScuteSignInProps,
  ScuteSignInAppearance,
  ScuteSignInCopy,
  ScuteSignInTermsCopy,
  ScuteSignInLegal,
  ScuteSignInMethods,
  ScuteSignInMood,
  ScuteSignInPreview,
} from "./signin/types";

// Pre-built gate component — drop-in auth
export { ScuteAuthGate } from "./ScuteAuthGate";
export type { ScuteAuthGateProps } from "./ScuteAuthGate";
